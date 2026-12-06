/**
 * 下载管理服务
 *
 * 渲染层构建好请求后交给本服务：整批入队、串行下载，轮到某任务且
 * 缺少 URL 时经 download:resolve 向渲染层即时索取
 */

import fs from "node:fs";
import fsp, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { app } from "electron";
import { store } from "@main/store";
import { getDownloadDir, getCoverCacheDir, getAppCacheDir } from "@main/utils/config";
import { broadcast } from "@main/utils/broadcast";
import { downloadLog } from "@main/utils/logger";
import { getEngine } from "@main/services/engine";
import { fetchBytes } from "@main/utils/fetchBytes";
import { acquireYTMusicTransfer } from "@main/apis/ytmusic/core/transfer";
import { fetchYTMusicDownloadStream } from "@main/apis/ytmusic/core/streamProxy";
import { callYTMusic } from "@main/apis/ytmusic";
import type { YTMSongUrlData, YTMSongUrlResponse } from "@shared/types/platform/ytmusic";
import { fetchStreamingDownload } from "@main/services/streaming/mediaSource";
import { StreamingRequestError } from "@main/services/streaming/errors";
import * as songCache from "@main/services/songCache";
import {
  renderDownloadPath,
  dedupePath,
  resolveExtension,
  extensionFromDisposition,
} from "@main/utils/filename";
import * as db from "@main/database/downloads";
import { normalizeYTMusicQuality } from "@shared/utils/ytmusicTrack";
import { buildSongCacheKey } from "@shared/utils/songCacheKey";
import { ErrorCode } from "@shared/types/errors";
import type { JsTagWriteRequest } from "@splayer/audio-engine";
import type {
  DownloadRequest,
  DownloadResolvePayload,
  DownloadResolution,
  DownloadTask,
  DownloadTrackIdentity,
  DownloadedAudio,
  EnqueueResult,
} from "@shared/types/download";

/** 进度推送节流间隔 */
const PROGRESS_INTERVAL_MS = 250;
/** 批量下载防设备冲突基础间隔（毫秒） */
const ANTI_CONFLICT_BASE_DELAY_MS = 1200;
/** 批量下载防设备冲突随机抖动上限（毫秒） */
const ANTI_CONFLICT_JITTER_MS = 600;
/** 拒绝的响应 Content-Type 前缀（命中即非音频） */
const REJECTED_MIME_PREFIXES = ["text/html", "application/json", "application/xml", "text/xml"];

/** 是否拒绝的 MIME 类型 */
const isRejectedMime = (mime: string | null): boolean =>
  !!mime && REJECTED_MIME_PREFIXES.some((prefix) => mime.toLowerCase().startsWith(prefix));

/** 首字节是否像音频 */
const looksLikeAudio = async (filePath: string): Promise<boolean> => {
  let fd: FileHandle | null = null;
  try {
    fd = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(4);
    const { bytesRead } = await fd.read(buf, 0, 4, 0);
    if (bytesRead === 0) return false;
    return buf[0] !== 0x3c && buf[0] !== 0x7b && buf[0] !== 0x5b;
  } catch {
    return false;
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
};

/**
 * 通过文件头魔数识别常见音频容器扩展名，用于复用无后缀播放缓存文件
 * @param filePath - 本地音频文件路径
 * @returns 含点扩展名；无法识别时返回 undefined
 */
const detectAudioExtension = async (filePath: string): Promise<string | undefined> => {
  let fd: FileHandle | null = null;
  try {
    fd = await fsp.open(filePath, "r");
    const buf = Buffer.alloc(12);
    const { bytesRead } = await fd.read(buf, 0, 12, 0);
    if (bytesRead < 4) return undefined;
    const head4 = buf.subarray(0, 4).toString("ascii");
    if (head4 === "fLaC") return ".flac";
    if (buf.readUInt32BE(0) === 0x1a45dfa3) return ".webm";
    if (head4 === "OggS") return ".ogg";
    if (head4 === "MAC ") return ".ape";
    if (head4 === "wvpk") return ".wv";
    if (bytesRead >= 12 && head4 === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") {
      return ".wav";
    }
    if (bytesRead >= 12 && head4 === "FORM" && buf.subarray(8, 12).toString("ascii") === "AIFF") {
      return ".aiff";
    }
    if (bytesRead >= 8 && buf.subarray(4, 8).toString("ascii") === "ftyp") return ".m4a";
    if (buf.subarray(0, 3).toString("ascii") === "ID3") return ".mp3";
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) {
      return (buf[1] & 0x06) === 0 ? ".aac" : ".mp3";
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
};

interface Pending {
  req: DownloadRequest;
  task: DownloadTask;
  controller: AbortController;
  dedupeKey: string;
  /** 已被删除：收尾的状态广播应被丢弃，避免删行后又被写回 */
  removed?: boolean;
}

/** 全部未结束任务（排队中 + 进行中），按 taskId */
const tasks = new Map<string, Pending>();
/** 等待下载的 taskId，FIFO */
const queue: string[] = [];
/** 当前正在下载的 taskId；null 表示空闲 */
let active: string | null = null;
/** 上一次实际发起网络下载结束的时间戳，用于连续批量任务防设备冲突节流 */
let lastNetworkFinishedAt = 0;

/** 渲染层解析结果的等待门 */
interface ResolutionGate {
  resolve: (res: DownloadResolution) => void;
  reject: (err: Error) => void;
}

/** 轮到下载但缺 URL 的任务，按 taskId 等待渲染层回传解析 */
const resolutionGates = new Map<string, ResolutionGate>();

/** 临时分片目录（与用户下载目录隔离） */
const tmpDir = (): string => path.join(getAppCacheDir(), "downloads-tmp");

/**
 * 生成下载去重键，流媒体账号变化后允许重新下载
 * @param req - 下载请求
 * @returns 歌曲、音质与媒体身份对应的任务键
 */
const dedupeKeyOf = (req: DownloadRequest): string =>
  `${req.track.source}:${req.track.id}:${req.qualityLevel}:${req.track.source === "streaming" ? (req.track.serverRevision ?? 0) : ""}`;

/** 合并艺术家名 */
const artistString = (req: DownloadRequest): string =>
  req.track.artists.map((artist) => artist.name).join("/");

/** 广播任务状态 */
const broadcastState = (task: DownloadTask): void => {
  // 已删除的任务：收尾态（如中断产生的 canceled）不再写回 DB / 推送，否则会在删行后复活
  if (tasks.get(task.taskId)?.removed) return;
  db.upsert(task);
  broadcast("download:state", task);
};

/** 跨盘安全移动 */
const moveFile = async (src: string, dest: string): Promise<void> => {
  try {
    await fsp.rename(src, dest);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EXDEV") {
      await fsp.copyFile(src, dest);
      await fsp.unlink(src);
    } else {
      throw err;
    }
  }
};

/**
 * 把流写到临时文件并按节流推进度
 * @returns 已接收字节数
 */
const streamToFile = async (
  body: ReadableStream<Uint8Array>,
  partPath: string,
  taskId: string,
  total: number,
  signal: AbortSignal,
): Promise<number> => {
  const reader = body.getReader();
  let received = 0;
  let lastTs = 0;
  // 交给 pipeline 管理写入流
  const source = (async function* read() {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        received += value.length;
        const now = Date.now();
        if (now - lastTs >= PROGRESS_INTERVAL_MS) {
          lastTs = now;
          broadcast("download:progress", { taskId, received, total }, true);
        }
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  })();
  await pipeline(source, fs.createWriteStream(partPath), { signal });
  return received;
};

/**
 * 校验正整数标签值
 * @param value - 待校验的数值
 * @returns 若为正整数则返回该值，否则返回 undefined
 */
const positiveInt = (value: number | undefined): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

/** 写入标签（封面/元信息/歌词）；失败返回 false 但不影响音频文件 */
const applyTags = async (req: DownloadRequest, filePath: string): Promise<boolean> => {
  const { tagOptions, track } = req;
  const writeRequest: JsTagWriteRequest = { path: filePath };
  let hasWrite = false;
  if (tagOptions.embedMeta) {
    if (track.title) {
      writeRequest.title = track.title;
      hasWrite = true;
    }
    const artist = artistString(req);
    if (artist) {
      writeRequest.artist = artist;
      hasWrite = true;
    }
    const albumName = track.album?.name?.trim();
    if (albumName) {
      writeRequest.album = albumName;
      hasWrite = true;
    }
    const albumArtist = track.album?.artist?.trim();
    if (albumArtist) {
      writeRequest.albumArtist = albumArtist;
      hasWrite = true;
    }
    const year = positiveInt(track.year ?? track.album?.year);
    if (year) {
      writeRequest.year = year;
      hasWrite = true;
    }
    const genre = track.genre?.trim();
    if (genre) {
      writeRequest.genre = genre;
      hasWrite = true;
    }
    const trackNumber = positiveInt(track.track);
    if (trackNumber) {
      writeRequest.trackNumber = trackNumber;
      hasWrite = true;
    }
    const discNumber = positiveInt(track.disc);
    if (discNumber) {
      writeRequest.discNumber = discNumber;
      hasWrite = true;
    }
  }
  if (tagOptions.embedLyric && req.lyricText) {
    writeRequest.lyrics = req.lyricText;
    hasWrite = true;
  }
  if (tagOptions.embedCover && req.coverUrl) {
    const cover = await fetchBytes(req.coverUrl, { requireImage: true });
    if (cover) {
      writeRequest.cover = cover;
      hasWrite = true;
    } else {
      downloadLog.warn(`封面下载失败，跳过封面: ${req.coverUrl}`);
    }
  }
  if (!hasWrite) return true;
  try {
    const results = await getEngine().writeTrackTags([writeRequest], getCoverCacheDir());
    return results[0]?.success === true;
  } catch (err) {
    downloadLog.warn(`写标签失败 ${filePath}:`, err);
    return false;
  }
};

/** 写同名歌词文件，失败仅告警不影响音频 */
const writeSidecar = async (filePath: string, text: string): Promise<void> => {
  try {
    await fsp.writeFile(filePath, text, "utf-8");
  } catch (err) {
    downloadLog.warn(`写歌词文件失败 ${filePath}:`, err);
  }
};

/** 按开关写 .lrc（所选格式）与 .ttml（完整） */
const writeLyricFiles = async (req: DownloadRequest, audioPath: string): Promise<void> => {
  const base = audioPath.slice(0, audioPath.length - path.extname(audioPath).length);
  if (req.tagOptions.writeLrc && req.lyricText) await writeSidecar(`${base}.lrc`, req.lyricText);
  if (req.tagOptions.saveTtml && req.ttmlText) await writeSidecar(`${base}.ttml`, req.ttmlText);
};

/** 等待渲染层补全解析；任务被取消/删除时经中断信号立即拒绝 */
const waitForResolution = (taskId: string, signal: AbortSignal): Promise<DownloadResolution> =>
  new Promise((resolve, reject) => {
    const onAbort = (): void => {
      resolutionGates.delete(taskId);
      reject(new Error("resolution aborted"));
    };
    const gate: ResolutionGate = {
      resolve: (res) => {
        resolutionGates.delete(taskId);
        signal.removeEventListener("abort", onAbort);
        resolve(res);
      },
      reject: (err) => {
        resolutionGates.delete(taskId);
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    };
    resolutionGates.set(taskId, gate);
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });

/** 渲染层回传解析结果 */
export const submitResolution = (taskId: string, res: DownloadResolution): void => {
  resolutionGates.get(taskId)?.resolve(res);
};

/** 渲染层解析失败，任务按失败收尾 */
export const failResolution = (taskId: string): void => {
  resolutionGates.get(taskId)?.reject(new Error("resolve failed"));
};

/**
 * 可中断延时等待，取消信号触发时立即拒绝
 * @param ms - 等待毫秒数
 * @param signal - 当前任务取消信号
 */
const waitAbortable = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("pacing aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("pacing aborted"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });

/**
 * 连续网络下载间按防设备冲突设置执行平滑间隔，避免高频请求与在线播放冲突
 * @param signal - 当前任务取消信号
 */
const waitForAntiConflictPacing = async (signal: AbortSignal): Promise<void> => {
  if (store.get("download.antiConflictMode") === false) return;
  if (lastNetworkFinishedAt === 0) return;
  const targetGap =
    ANTI_CONFLICT_BASE_DELAY_MS + Math.floor(Math.random() * (ANTI_CONFLICT_JITTER_MS + 1));
  const remaining = lastNetworkFinishedAt + targetGap - Date.now();
  if (remaining > 0) {
    await waitAbortable(remaining, signal);
  }
};

/**
 * 判断下载任务是否仍需向渲染层补齐歌词文本
 * @param req - 下载请求
 * @returns 需要补齐 .lrc 或 .ttml 时返回 true
 */
const needsLyricResolution = (req: DownloadRequest): boolean => {
  const needsLrc = (req.tagOptions.embedLyric || req.tagOptions.writeLrc) && !req.lyricText;
  const needsTtml = req.tagOptions.saveTtml && !req.ttmlText;
  return needsLrc || needsTtml;
};

/**
 * 解析当前账号有权访问的 YouTube Music 播放流
 * @param req - 正在执行的下载任务
 * @returns 主进程解析出的原始流
 */
const resolveYTMusicDownload = async (req: DownloadRequest): Promise<YTMSongUrlData> => {
  const result = await callYTMusic<YTMSongUrlResponse>("song_url", {
    id: req.track.id,
    level: req.qualityLevel,
  });
  if (result.streamLimit) throw new Error(ErrorCode.YTMUSIC_STREAM_LIMIT);
  if (result.networkError) throw new Error(ErrorCode.NETWORK_ERROR);
  if (result.code !== 200 || !result.data) throw new Error(ErrorCode.URL_RESOLVE_FAILED);
  return result.data;
};

/** 缓存复用或网络下载的暂存阶段结果 */
type StagedAudio =
  { skippedPath: string } | { ext: string; received: number; total: number; fromCache: boolean };

/**
 * 尝试复用本地播放缓存或合并同键进行中的缓存下载，命中后直接复制到暂存文件
 * @param req - 下载请求
 * @param partPath - 暂存文件路径
 * @param targetDir - 最终输出目录
 * @param finalNoExt - 不含扩展名的最终路径
 * @param policy - 重名处理策略
 * @param controller - 当前任务取消控制器
 * @returns 命中缓存时返回暂存结果，未命中或缓存失效时返回 null
 */
const tryStageFromSongCache = async (
  req: DownloadRequest,
  partPath: string,
  targetDir: string,
  finalNoExt: string,
  policy: "rename" | "overwrite" | "skip",
  controller: AbortController,
): Promise<StagedAudio | null> => {
  // 流媒体下载必须走协议原文件接口并经过下载权限校验，不复用可能转码的播放缓存
  if (req.track.source === "streaming") return null;
  if (store.get("download.reusePlaybackCache") === false) return null;
  const cacheKey = buildSongCacheKey(req.track, req.qualityLevel, req.track.source !== "ytmusic");
  if (!cacheKey) return null;

  const cached =
    (await songCache.lookupEntry(cacheKey)) ??
    (await songCache.waitForInFlight(cacheKey, controller.signal));
  if (controller.signal.aborted) throw new Error("download aborted");
  if (!cached) return null;

  if (!(await looksLikeAudio(cached.path))) {
    await songCache.invalidate(cached.path);
    return null;
  }

  const detectedExt = await detectAudioExtension(cached.path);
  const ext = resolveExtension(detectedExt ?? req.declaredFormat, cached.mime, req.url ?? "");
  if (policy === "skip" && fs.existsSync(`${finalNoExt}${ext}`)) {
    return { skippedPath: `${finalNoExt}${ext}` };
  }

  await fsp.mkdir(tmpDir(), { recursive: true });
  await fsp.mkdir(targetDir, { recursive: true });
  try {
    await fsp.copyFile(cached.path, partPath);
  } catch (err) {
    await fsp.unlink(partPath).catch(() => {});
    if (controller.signal.aborted) throw err;
    downloadLog.warn(`复制播放缓存失败，回退网络下载 ${req.track.title}:`, err);
    return null;
  }

  let size = 0;
  try {
    const stat = await fsp.stat(partPath);
    size = stat.size;
  } catch {
    size = 0;
  }
  if (size === 0 || !(await looksLikeAudio(partPath))) {
    await fsp.unlink(partPath).catch(() => {});
    await songCache.invalidate(cached.path);
    return null;
  }
  if (controller.signal.aborted) throw new Error("download aborted");

  broadcast("download:progress", { taskId: req.taskId, received: size, total: size }, true);

  if (needsLyricResolution(req)) {
    const payload: DownloadResolvePayload = {
      taskId: req.taskId,
      track: req.track,
      qualityLevel: req.qualityLevel,
      tagOptions: req.tagOptions,
      coverUrl: req.coverUrl,
      usePlaybackForDownload: req.usePlaybackForDownload,
      lyricFileFormat: req.lyricFileFormat,
      skipAudioSource: true,
    };
    try {
      const resolution = waitForResolution(req.taskId, controller.signal);
      broadcast("download:resolve", payload);
      const resolved = await resolution;
      if (resolved.lyricText) req.lyricText = resolved.lyricText;
      if (resolved.ttmlText) req.ttmlText = resolved.ttmlText;
    } catch (err) {
      if (controller.signal.aborted) throw err;
      downloadLog.warn(`复用缓存时歌词解析失败，继续保存音频 ${req.track.title}:`, err);
    }
  }

  return { ext, received: size, total: size, fromCache: true };
};

/**
 * 获取音频并落盘，优先复用同音质播放缓存，未命中再走防冲突节流与网络下载
 * @param req - 下载参数与歌曲身份
 * @param task - 任务进度和最终结果
 * @param controller - 网络和文件写入的取消控制器
 * @returns 任务执行完成
 */
const runTask = async (
  req: DownloadRequest,
  task: DownloadTask,
  controller: AbortController,
): Promise<void> => {
  const partPath = path.join(tmpDir(), `${req.taskId}.part`);
  let networkAttempted = false;
  let release: (() => void) | undefined;

  try {
    const ytmusic = req.track.source === "ytmusic";
    if (ytmusic && !req.usePlaybackForDownload)
      throw new Error(ErrorCode.YTMUSIC_DOWNLOAD_DISABLED);
    const downloadDir = getDownloadDir();
    const { relDir, baseName } = renderDownloadPath(
      store.get("download.folderScheme"),
      store.get("download.fileTemplate"),
      {
        artist: artistString(req),
        title: req.track.title,
        album: req.track.album?.name ?? "",
      },
    );
    const targetDir = path.join(downloadDir, relDir);
    const finalNoExt = path.join(targetDir, baseName);
    const policy = store.get("download.overwritePolicy");

    let staged = await tryStageFromSongCache(
      req,
      partPath,
      targetDir,
      finalNoExt,
      policy,
      controller,
    );

    if (!staged) {
      await waitForAntiConflictPacing(controller.signal);
      networkAttempted = true;

      let ytmStream: YTMSongUrlData | undefined;
      if (ytmusic) {
        release = await acquireYTMusicTransfer(req.track.id, controller.signal);
        ytmStream = await resolveYTMusicDownload(req);
        req.url = ytmStream.url;
        req.declaredFormat = ytmStream.ext;
        req.declaredSize = ytmStream.contentLength;
      }
      // 轮到才向渲染层即时解析
      if (!req.url || (ytmusic && needsLyricResolution(req))) {
        const payload: DownloadResolvePayload = {
          taskId: req.taskId,
          track: req.track,
          qualityLevel: req.qualityLevel,
          tagOptions: req.tagOptions,
          coverUrl: req.coverUrl,
          usePlaybackForDownload: req.usePlaybackForDownload,
          lyricFileFormat: req.lyricFileFormat,
          skipAudioSource: ytmusic || undefined,
        };
        const resolution = waitForResolution(req.taskId, controller.signal);
        broadcast("download:resolve", payload);
        if (ytmusic) {
          const tags = await resolution.catch(() => null);
          controller.signal.throwIfAborted();
          req.lyricText ||= tags?.lyricText;
          req.ttmlText ||= tags?.ttmlText;
        } else {
          Object.assign(req, await resolution);
        }
      }
      const streamingDownload = req.track.source === "streaming";
      if (streamingDownload && (!req.track.serverId || !req.track.originalId))
        throw new Error("流媒体歌曲缺少服务器身份");
      const audioUrl = req.url;
      if (!audioUrl) throw new Error("missing download url");

      // skip 策略：用预估扩展名提前命中已存在文件则跳过
      const guessExt = resolveExtension(req.declaredFormat, null, audioUrl);
      if (!streamingDownload && policy === "skip" && fs.existsSync(`${finalNoExt}${guessExt}`)) {
        staged = { skippedPath: `${finalNoExt}${guessExt}` };
      } else {
        await fsp.mkdir(tmpDir(), { recursive: true });
        await fsp.mkdir(targetDir, { recursive: true });

        const response = streamingDownload
          ? await fetchStreamingDownload(
              req.track.serverId!,
              req.track.originalId!,
              controller.signal,
              req.track.serverRevision,
            )
          : req.track.source === "ytmusic"
            ? await fetchYTMusicDownloadStream(audioUrl, {
                signal: controller.signal,
                refreshUrl: async () => {
                  const fresh = await resolveYTMusicDownload(req);
                  if (
                    !ytmStream ||
                    fresh.codec !== ytmStream.codec ||
                    fresh.ext !== ytmStream.ext ||
                    fresh.bitrate < ytmStream.bitrate
                  )
                    return null;
                  req.declaredSize = fresh.contentLength;
                  return fresh.url;
                },
              })
            : await fetch(audioUrl, { signal: controller.signal });
        if (!response.ok || !response.body) {
          throw new Error(`HTTP ${response.status}`);
        }
        const mime = response.headers.get("content-type");
        if (isRejectedMime(mime)) {
          await response.body.cancel();
          throw new Error(
            streamingDownload
              ? "服务器未返回可下载的音频文件，请检查下载权限"
              : `rejected mime ${mime}`,
          );
        }
        // 原文件格式以服务器文件名或 MIME 为准，不能套用界面选择的在线音质
        // 插件音源给的地址常常没有后缀（下载接口 302 到 CDN），文件名是唯一的格式信号
        const disposition = response.headers.get("content-disposition");
        const format = req.declaredFormat || extensionFromDisposition(disposition);
        const ext = resolveExtension(format, mime, audioUrl);
        if (policy === "skip" && fs.existsSync(`${finalNoExt}${ext}`)) {
          await response.body.cancel();
          staged = { skippedPath: `${finalNoExt}${ext}` };
        } else {
          const total = Number(response.headers.get("content-length")) || req.declaredSize || 0;
          const received = await streamToFile(
            response.body as ReadableStream<Uint8Array>,
            partPath,
            req.taskId,
            total,
            controller.signal,
          );
          if (received === 0 || (ytmusic && total > 0 && received !== total)) {
            throw new Error("incomplete audio body");
          }
          if (!(await looksLikeAudio(partPath))) throw new Error("not audio");
          if (ytmusic && ext !== (await detectAudioExtension(partPath))) {
            throw new Error("unexpected YouTube Music audio container");
          }
          staged = { ext, received, total: total || received, fromCache: false };
        }
      }
      release?.();
      release = undefined;
    }

    if ("skippedPath" in staged) {
      task.status = "done";
      task.filePath = staged.skippedPath;
      task.finishedAt = Date.now();
      broadcastState(task);
      return;
    }

    const finalPath =
      policy === "rename" ? dedupePath(finalNoExt, staged.ext) : `${finalNoExt}${staged.ext}`;
    if (policy === "overwrite") db.clearPathQuality(finalPath);
    await moveFile(partPath, finalPath);

    await writeLyricFiles(req, finalPath);
    const tagOk = await applyTags(req, finalPath);

    task.status = "done";
    task.resolvedQualityLevel = staged.fromCache
      ? ytmusic
        ? undefined
        : req.qualityLevel
      : req.resolvedQualityLevel;
    task.received = staged.received;
    task.total = staged.total;
    task.filePath = finalPath;
    task.tagWarning = !tagOk;
    task.finishedAt = Date.now();
    broadcastState(task);
    downloadLog.info(
      `${staged.fromCache ? "复用播放缓存完成" : "完成"} ${req.track.title} → ${finalPath}`,
    );
  } catch (err) {
    await fsp.unlink(partPath).catch(() => {});
    if (controller.signal.aborted) {
      task.status = "canceled";
    } else {
      task.status = "failed";
      const code = err instanceof Error ? err.message : undefined;
      task.errorCode =
        code === ErrorCode.YTMUSIC_STREAM_LIMIT ||
        code === ErrorCode.YTMUSIC_DOWNLOAD_DISABLED ||
        code === ErrorCode.URL_RESOLVE_FAILED ||
        code === ErrorCode.NETWORK_ERROR
          ? code
          : err instanceof StreamingRequestError && (err.status === 403 || err.code === 50)
            ? ErrorCode.PERMISSION_DENIED
            : ErrorCode.UNKNOWN;
      downloadLog.error(`失败 ${req.track.title}:`, err);
    }
    task.finishedAt = Date.now();
    broadcastState(task);
  } finally {
    release?.();
    if (networkAttempted) lastNetworkFinishedAt = Date.now();
  }
};

/** 串行处理队列：一次只下一首，下完再取下一个 */
const pump = async (): Promise<void> => {
  if (active !== null) return;
  const taskId = queue.shift();
  if (taskId === undefined) return;
  const pending = tasks.get(taskId);
  if (!pending) return void pump();
  active = taskId;
  pending.task.status = "downloading";
  broadcastState(pending.task);
  try {
    await runTask(pending.req, pending.task, pending.controller);
  } finally {
    tasks.delete(taskId);
    active = null;
    void pump();
  }
};

/**
 * 按曲目实际可用档位入队，重试时覆盖同一任务记录
 * @param request - 下载请求
 * @param completedByQuality - 批量入队时复用的完成记录
 * @returns 是否入队或重复原因
 */
const enqueueOne = (
  request: DownloadRequest,
  completedByQuality?: Map<string, DownloadTask[]>,
): EnqueueResult => {
  const req =
    request.track.source === "ytmusic"
      ? { ...request, qualityLevel: normalizeYTMusicQuality(request.qualityLevel) }
      : request;
  if (tasks.has(req.taskId)) return { ok: false, reason: "queued" };
  const dedupeKey = dedupeKeyOf(req);
  for (const pending of tasks.values()) {
    if (pending.dedupeKey === dedupeKey) return { ok: false, reason: "queued" };
  }
  // 已下载过同曲同音质且文件仍在 → 拦下
  let completed = completedByQuality?.get(req.qualityLevel);
  if (!completed) {
    completed = db.listCompletedByQuality(req.qualityLevel);
    completedByQuality?.set(req.qualityLevel, completed);
  }
  const downloaded = completed.some(
    (task) =>
      task.track.source === req.track.source &&
      task.track.id === req.track.id &&
      !!task.filePath &&
      fs.existsSync(task.filePath) &&
      (req.track.source !== "streaming" ||
        (task.track.serverId === req.track.serverId &&
          task.track.originalId === req.track.originalId &&
          (task.track.serverRevision ?? 0) === (req.track.serverRevision ?? 0))),
  );
  if (downloaded) {
    return { ok: false, reason: "downloaded" };
  }
  const task: DownloadTask = {
    taskId: req.taskId,
    status: "queued",
    track: req.track,
    qualityLevel: req.qualityLevel,
    received: 0,
    total: req.declaredSize ?? 0,
    createdAt: Date.now(),
  };
  tasks.set(req.taskId, { req, task, controller: new AbortController(), dedupeKey });
  queue.push(req.taskId);
  broadcastState(task);
  void pump();
  return { ok: true };
};

export const enqueue = (req: DownloadRequest): EnqueueResult => enqueueOne(req);

/** 批量入队：同一音质只读取一次已完成历史 */
export const enqueueMany = (reqs: DownloadRequest[]): EnqueueResult[] => {
  const completedByQuality = new Map<string, DownloadTask[]>();
  return reqs.map((req) => enqueueOne(req, completedByQuality));
};

/** 取消任务：进行中则中断，排队中则移出并置为已取消 */
export const cancel = (taskId: string): void => {
  const pending = tasks.get(taskId);
  if (!pending) return;
  if (active === taskId) {
    pending.controller.abort();
    return;
  }
  const idx = queue.indexOf(taskId);
  if (idx !== -1) queue.splice(idx, 1);
  tasks.delete(taskId);
  pending.task.status = "canceled";
  pending.task.finishedAt = Date.now();
  broadcastState(pending.task);
};

/** 下载附带的歌词文件可能的扩展名 */
const LYRIC_SIDECAR_EXTS = [".lrc", ".qrc", ".yrc", ".krc", ".ttml", ".lys"];

/**
 * 删除已下载的音频文件及同名歌词文件
 * @param filePath 音频文件路径
 */
const deleteDownloadedFile = async (filePath: string): Promise<void> => {
  await fsp.unlink(filePath).catch(() => {});
  const base = filePath.slice(0, filePath.length - path.extname(filePath).length);
  await Promise.all(LYRIC_SIDECAR_EXTS.map((ext) => fsp.unlink(`${base}${ext}`).catch(() => {})));
};

/**
 * 删除一条任务记录
 * @param taskId 任务 ID
 */
export const remove = (taskId: string): void => {
  const pending = tasks.get(taskId);
  if (pending) {
    pending.removed = true;
    if (active === taskId) {
      // 进行中：中断即可，收尾的 canceled 广播会被 removed 守卫拦掉，行随后由 db.remove 删除
      pending.controller.abort();
    } else {
      const idx = queue.indexOf(taskId);
      if (idx !== -1) queue.splice(idx, 1);
      tasks.delete(taskId);
    }
  }
  const filePath = db.findById(taskId)?.filePath;
  db.remove(taskId);
  if (filePath) void deleteDownloadedFile(filePath);
};

/** 清空已结束任务 */
export const clearFinished = (): void => db.clearFinished();

/** 列出全部任务 */
export const list = (): DownloadTask[] => db.listAll();

/**
 * 查找仍存在的已下载文件，失效记录继续尝试下一条
 * @param track - 待播放歌曲的身份
 * @returns 最近完成且仍存在的非空文件及档位，未命中返回 null
 */
export const lookupDownloadedAudio = async (
  track: DownloadTrackIdentity,
): Promise<DownloadedAudio | null> => {
  if (track.source === "local") return null;
  for (const audio of db.listCompletedAudio(track)) {
    try {
      const stat = await fsp.stat(audio.filePath);
      if (stat.isFile() && stat.size > 0) return { ...audio, fileSize: stat.size };
    } catch {
      // 下载文件可能已被用户移动或删除，保留记录供下载页查看
    }
  }
  return null;
};

/**
 * 查询下载文件路径供主进程播放入口使用
 * @param track - 歌曲身份
 * @returns 有效路径或 null
 */
export const lookupDownloadedFile = async (track: DownloadTrackIdentity): Promise<string | null> =>
  (await lookupDownloadedAudio(track))?.filePath ?? null;

/** 启动初始化 */
export const init = async (): Promise<void> => {
  lastNetworkFinishedAt = 0;
  db.markInterrupted();
  const dir = tmpDir();
  try {
    const entries = await fsp.readdir(dir);
    await Promise.all(entries.map((name) => fsp.unlink(path.join(dir, name)).catch(() => {})));
  } catch {}
  app.on("before-quit", () => {
    for (const pending of tasks.values()) pending.controller.abort();
  });
};
