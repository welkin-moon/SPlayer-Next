// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadRequest, DownloadResolvePayload, DownloadTask } from "@shared/types/download";
import { ErrorCode } from "@shared/types/errors";
import { callYTMusic } from "@main/apis/ytmusic";
import { fetchYTMusicDownloadStream } from "@main/apis/ytmusic/core/streamProxy";
import type { SongCacheEntry } from "./songCache";

const state = vi.hoisted(() => ({
  downloadDir: "",
  cacheDir: "",
  config: {
    "download.folderScheme": "none",
    "download.fileTemplate": "{artist} - {title}",
    "download.overwritePolicy": "rename",
    "download.reusePlaybackCache": true,
    "download.antiConflictMode": true,
  } as Record<string, unknown>,
  dbTasks: new Map<string, DownloadTask>(),
  broadcasts: [] as Array<{ channel: string; data: unknown }>,
  writeTrackTags: vi.fn(async () => [{ success: true }]),
  lookupEntry: vi.fn<(key: string) => Promise<SongCacheEntry | null>>(async () => null),
  waitForInFlight: vi.fn<(key: string, signal?: AbortSignal) => Promise<SongCacheEntry | null>>(
    async () => null,
  ),
  invalidate: vi.fn(async () => {}),
  fetchStreamingDownload: vi.fn(),
}));

vi.mock("electron", () => ({ app: { on: vi.fn() } }));
vi.mock("@main/store", () => ({
  store: { get: (key: string) => state.config[key] },
}));
vi.mock("@main/utils/config", () => ({
  getDownloadDir: () => state.downloadDir,
  getCoverCacheDir: () => path.join(state.cacheDir, "covers"),
  getAppCacheDir: () => state.cacheDir,
}));
vi.mock("@main/utils/broadcast", () => ({
  broadcast: (channel: string, data: unknown) => {
    state.broadcasts.push({ channel, data });
  },
}));
vi.mock("@main/utils/logger", () => ({
  downloadLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("@main/services/engine", () => ({
  getEngine: () => ({ writeTrackTags: state.writeTrackTags }),
}));
vi.mock("@main/utils/fetchBytes", () => ({
  fetchBytes: vi.fn(async () => null),
}));
vi.mock("@main/services/streaming/mediaSource", () => ({
  fetchStreamingDownload: state.fetchStreamingDownload,
}));
vi.mock("@main/apis/ytmusic/core/streamProxy", () => ({
  fetchYTMusicDownloadStream: vi.fn(),
}));
vi.mock("@main/apis/ytmusic", () => ({
  callYTMusic: vi.fn(),
}));
vi.mock("@main/services/songCache", () => ({
  lookupEntry: state.lookupEntry,
  waitForInFlight: state.waitForInFlight,
  invalidate: state.invalidate,
}));
vi.mock("@main/database/downloads", () => ({
  upsert: (task: DownloadTask) => state.dbTasks.set(task.taskId, { ...task }),
  listCompletedByQuality: (quality: string) =>
    [...state.dbTasks.values()].filter(
      (task) => task.status === "done" && task.qualityLevel === quality,
    ),
  findById: (taskId: string) => state.dbTasks.get(taskId) ?? null,
  remove: (taskId: string) => state.dbTasks.delete(taskId),
  clearFinished: vi.fn(),
  listAll: () => [...state.dbTasks.values()],
  listCompletedAudio: () =>
    [...state.dbTasks.values()]
      .filter((task) => task.filePath)
      .map((task) => ({
        filePath: task.filePath,
        resolvedQualityLevel: task.resolvedQualityLevel,
      })),
  clearPathQuality: vi.fn(),
  markInterrupted: vi.fn(),
}));

/** 构造最小合法 FLAC 头音频字节 */
const flacBytes = (): Buffer => Buffer.concat([Buffer.from("fLaC", "ascii"), Buffer.alloc(60, 7)]);

/** 构造最小合法 MP3 (ID3) 音频响应 */
const mp3Response = (): Response => {
  const bytes = Buffer.concat([Buffer.from("ID3", "ascii"), Buffer.alloc(45, 3)]);
  return new Response(bytes, {
    headers: { "content-type": "audio/mpeg", "content-length": String(bytes.length) },
  });
};

/**
 * 构造基础下载请求
 * @param overrides - 需要覆盖的请求字段
 * @returns 完整下载请求对象
 */
const makeRequest = (overrides: Partial<DownloadRequest> = {}): DownloadRequest => ({
  taskId: overrides.taskId ?? "task-1",
  track: overrides.track ?? {
    source: "netease",
    id: "1001",
    title: "晴天",
    artists: [{ id: "a1", name: "周杰伦" }],
    album: { id: "al1", name: "叶惠美" },
    duration: 269000,
  },
  qualityLevel: overrides.qualityLevel ?? "lossless",
  url: overrides.url,
  declaredFormat: overrides.declaredFormat,
  declaredSize: overrides.declaredSize,
  coverUrl: overrides.coverUrl,
  lyricText: overrides.lyricText,
  ttmlText: overrides.ttmlText,
  tagOptions: overrides.tagOptions ?? {
    embedCover: false,
    embedMeta: true,
    embedLyric: true,
    writeLrc: true,
    saveTtml: true,
  },
  usePlaybackForDownload: overrides.usePlaybackForDownload ?? true,
  lyricFileFormat: overrides.lyricFileFormat ?? "lrc",
});

/** 等待任务进入终态并返回数据库快照 */
const waitTaskFinished = async (taskId: string): Promise<DownloadTask> => {
  let latest: DownloadTask | undefined;
  await vi.waitFor(() => {
    latest = state.dbTasks.get(taskId);
    expect(latest).toBeDefined();
    expect(["done", "failed", "canceled"]).toContain(latest!.status);
  });
  return latest!;
};

describe("下载管理器播放缓存复用与防设备冲突节流", () => {
  beforeEach(async () => {
    vi.resetModules();
    state.dbTasks.clear();
    state.broadcasts.length = 0;
    state.config["download.folderScheme"] = "none";
    state.config["download.fileTemplate"] = "{artist} - {title}";
    state.config["download.overwritePolicy"] = "rename";
    state.config["download.reusePlaybackCache"] = true;
    state.config["download.antiConflictMode"] = true;
    state.writeTrackTags.mockReset().mockResolvedValue([{ success: true }]);
    state.lookupEntry.mockReset().mockResolvedValue(null);
    state.waitForInFlight.mockReset().mockResolvedValue(null);
    state.invalidate.mockReset().mockResolvedValue(undefined);
    state.fetchStreamingDownload.mockReset();

    const root = await fs.mkdtemp(path.join(os.tmpdir(), "splayer-download-test-"));
    state.downloadDir = path.join(root, "downloads");
    state.cacheDir = path.join(root, "cache");
    await fs.mkdir(state.cacheDir, { recursive: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await fs.rm(path.dirname(state.downloadDir), { recursive: true, force: true });
  });

  it("历史路径已移动时跳过该条，只返回仍存在的同档文件", async () => {
    const { lookupDownloadedAudio } = await import("./downloadManager");
    const { track } = makeRequest();
    const filePath = path.join(state.cacheDir, "valid.flac");
    await fs.writeFile(filePath, flacBytes());
    const task: DownloadTask = {
      taskId: "missing",
      track,
      status: "done",
      qualityLevel: "lossless",
      resolvedQualityLevel: "lossless",
      filePath: path.join(state.cacheDir, "missing.flac"),
      createdAt: 0,
      received: 64,
      total: 64,
    };
    state.dbTasks.set(task.taskId, task);
    expect(await lookupDownloadedAudio({ ...track, qualityLevel: "lossless" })).toBeNull();
    state.dbTasks.set("valid", { ...task, taskId: "valid", filePath });
    expect(await lookupDownloadedAudio({ ...track, qualityLevel: "lossless" })).toEqual({
      filePath,
      resolvedQualityLevel: "lossless",
      fileSize: 64,
    });
  });

  it("等待同曲媒体传输后才解析和下载，保留选中的音频容器", async () => {
    const req = makeRequest({ qualityLevel: "hq" });
    req.track = { ...req.track, id: "trackYTM123", source: "ytmusic" };
    req.tagOptions = {
      embedCover: false,
      embedMeta: false,
      embedLyric: false,
      writeLrc: false,
      saveTtml: false,
    };
    const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x23, 0x45]);
    const url = "https://media.googlevideo.com/videoplayback?id=fixture";
    vi.mocked(callYTMusic).mockResolvedValue({
      code: 200,
      data: { url, ext: "webm", codec: "opus", bitrate: 145_000, contentLength: bytes.length },
    });
    vi.mocked(fetchYTMusicDownloadStream).mockResolvedValue(
      new Response(bytes, { headers: { "content-type": "audio/webm" } }),
    );
    const dm = await import("./downloadManager");
    const { acquireYTMusicTransfer } = await import("@main/apis/ytmusic/core/transfer");
    const release = await acquireYTMusicTransfer(req.track.id, new AbortController().signal);
    try {
      dm.enqueue(req);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(callYTMusic).not.toHaveBeenCalled();
    } finally {
      release();
    }
    const task = await waitTaskFinished(req.taskId);
    expect(task.status).toBe("done");
    expect(task.filePath).toMatch(/\.webm$/);
    expect(await fs.readFile(task.filePath!)).toEqual(bytes);
  });

  it("把账号上限交给下载界面并拒绝开始网络下载", async () => {
    const req = makeRequest();
    req.track = { ...req.track, id: "trackYTM123", source: "ytmusic" };
    vi.mocked(callYTMusic).mockResolvedValue({ code: 409, streamLimit: true });
    const dm = await import("./downloadManager");
    dm.enqueue(req);
    expect(await waitTaskFinished(req.taskId)).toMatchObject({
      status: "failed",
      errorCode: ErrorCode.YTMUSIC_STREAM_LIMIT,
    });
    expect(fetchYTMusicDownloadStream).not.toHaveBeenCalled();
  });

  it("命中同音质播放缓存时直接复制音频并写标签与歌词文件，不发起网络下载", async () => {
    const cachedFile = path.join(state.cacheDir, "cached.bin");
    const audio = flacBytes();
    await fs.writeFile(cachedFile, audio);
    state.lookupEntry.mockResolvedValue({ path: cachedFile, mime: null, size: audio.length });

    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const req = makeRequest({
      lyricText: "[00:00.00]故事的小黄花",
      ttmlText: "<tt><body><div><p>故事的小黄花</p></div></body></tt>",
    });

    expect(dm.enqueue(req)).toEqual({ ok: true });
    const done = await waitTaskFinished(req.taskId);

    expect(done.status).toBe("done");
    expect(done.filePath).toBe(path.join(state.downloadDir, "周杰伦 - 晴天.flac"));
    expect(done.received).toBe(audio.length);
    expect(fetcher).not.toHaveBeenCalled();
    expect(state.lookupEntry).toHaveBeenCalledWith("verified:o:netease:1001:lossless");

    const savedBytes = await fs.readFile(done.filePath!);
    expect(savedBytes.equals(audio)).toBe(true);
    expect(await fs.readFile(path.join(state.downloadDir, "周杰伦 - 晴天.lrc"), "utf-8")).toBe(
      "[00:00.00]故事的小黄花",
    );
    expect(await fs.readFile(path.join(state.downloadDir, "周杰伦 - 晴天.ttml"), "utf-8")).toBe(
      "<tt><body><div><p>故事的小黄花</p></div></body></tt>",
    );
    expect(state.writeTrackTags).toHaveBeenCalledWith(
      [
        expect.objectContaining({
          path: done.filePath,
          title: "晴天",
          artist: "周杰伦",
          album: "叶惠美",
          lyrics: "[00:00.00]故事的小黄花",
        }),
      ],
      path.join(state.cacheDir, "covers"),
    );
  });

  it("命中播放缓存但缺少歌词时，仅向渲染层请求歌词解析（skipAudioSource=true）", async () => {
    const cachedFile = path.join(state.cacheDir, "cached-no-lyric.bin");
    const audio = flacBytes();
    await fs.writeFile(cachedFile, audio);
    state.lookupEntry.mockResolvedValue({
      path: cachedFile,
      mime: "audio/flac",
      size: audio.length,
    });

    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const req = makeRequest({
      taskId: "cache-lyric",
      tagOptions: {
        embedCover: false,
        embedMeta: true,
        embedLyric: true,
        writeLrc: true,
        saveTtml: false,
      },
    });
    dm.enqueue(req);

    await vi.waitFor(() => {
      expect(state.broadcasts.some((item) => item.channel === "download:resolve")).toBe(true);
    });
    const resolvePayload = state.broadcasts.find((item) => item.channel === "download:resolve")!
      .data as DownloadResolvePayload;
    expect(resolvePayload.skipAudioSource).toBe(true);

    dm.submitResolution(req.taskId, { url: "", lyricText: "[00:01.00]从出生那年就飘着" });
    const done = await waitTaskFinished(req.taskId);
    expect(done.status).toBe("done");
    expect(fetcher).not.toHaveBeenCalled();
    expect(await fs.readFile(path.join(state.downloadDir, "周杰伦 - 晴天.lrc"), "utf-8")).toBe(
      "[00:01.00]从出生那年就飘着",
    );
  });

  it("播放缓存正在下载中时合并等待而不发起重复音频请求", async () => {
    const cachedFile = path.join(state.cacheDir, "inflight.bin");
    const audio = flacBytes();
    let resolveInFlight!: (entry: SongCacheEntry | null) => void;
    state.waitForInFlight.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveInFlight = resolve;
        }),
    );

    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const req = makeRequest({
      taskId: "join-inflight",
      tagOptions: {
        embedCover: false,
        embedMeta: false,
        embedLyric: false,
        writeLrc: false,
        saveTtml: false,
      },
    });
    dm.enqueue(req);

    await vi.waitFor(() => expect(state.waitForInFlight).toHaveBeenCalledTimes(1));
    await fs.writeFile(cachedFile, audio);
    resolveInFlight({ path: cachedFile, mime: "audio/flac", size: audio.length });

    const done = await waitTaskFinished(req.taskId);
    expect(done.status).toBe("done");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("关闭优先复用播放缓存开关时跳过缓存直接网络下载", async () => {
    state.config["download.reusePlaybackCache"] = false;
    const cachedFile = path.join(state.cacheDir, "ignored.bin");
    const audio = flacBytes();
    await fs.writeFile(cachedFile, audio);
    state.lookupEntry.mockResolvedValue({
      path: cachedFile,
      mime: "audio/flac",
      size: audio.length,
    });

    const fetcher = vi.fn(async () => mp3Response());
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const req = makeRequest({
      taskId: "bypass-cache",
      url: "https://cdn.example.com/song.mp3",
      tagOptions: {
        embedCover: false,
        embedMeta: false,
        embedLyric: false,
        writeLrc: false,
        saveTtml: false,
      },
    });
    dm.enqueue(req);

    const done = await waitTaskFinished(req.taskId);
    expect(done.status).toBe("done");
    expect(state.lookupEntry).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(done.filePath).toBe(path.join(state.downloadDir, "周杰伦 - 晴天.mp3"));
  });

  it("流媒体歌曲即使存在播放缓存也跳过缓存复用，强制走原文件下载与权限校验", async () => {
    const cachedFile = path.join(state.cacheDir, "streaming-cached.bin");
    const cachedAudio = flacBytes();
    await fs.writeFile(cachedFile, cachedAudio);
    state.lookupEntry.mockResolvedValue({
      path: cachedFile,
      mime: "audio/flac",
      size: cachedAudio.length,
    });
    state.fetchStreamingDownload.mockResolvedValue(mp3Response());

    const dm = await import("./downloadManager");
    const req = makeRequest({
      taskId: "streaming-original",
      url: "streaming://srv-1/orig-99?rev=2",
      track: {
        source: "streaming",
        id: "srv-1:orig-99",
        serverId: "srv-1",
        originalId: "orig-99",
        serverRevision: 2,
        title: "流媒体原曲",
        artists: [{ id: "a1", name: "歌手" }],
        duration: 200000,
      },
      tagOptions: {
        embedCover: false,
        embedMeta: false,
        embedLyric: false,
        writeLrc: false,
        saveTtml: false,
      },
    });
    dm.enqueue(req);

    const done = await waitTaskFinished(req.taskId);
    expect(done.status).toBe("done");
    expect(state.lookupEntry).not.toHaveBeenCalled();
    expect(state.waitForInFlight).not.toHaveBeenCalled();
    expect(state.fetchStreamingDownload).toHaveBeenCalledWith(
      "srv-1",
      "orig-99",
      expect.any(AbortSignal),
      2,
    );
    expect(done.filePath).toBe(path.join(state.downloadDir, "歌手 - 流媒体原曲.mp3"));
  });

  it("批量网络下载开启防设备冲突保护时会加入任务间隔，取消时立即响应中断", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0);

    const fetcher = vi.fn(async () => mp3Response());
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const plainTags = {
      embedCover: false,
      embedMeta: false,
      embedLyric: false,
      writeLrc: false,
      saveTtml: false,
    };
    const req1 = makeRequest({
      taskId: "batch-1",
      url: "https://cdn.example.com/1.mp3",
      track: {
        source: "qqmusic",
        id: "q1",
        title: "第一首",
        artists: [{ id: "a1", name: "歌手" }],
        duration: 180000,
      },
      tagOptions: plainTags,
    });
    const req2 = makeRequest({
      taskId: "batch-2",
      url: "https://cdn.example.com/2.mp3",
      track: {
        source: "qqmusic",
        id: "q2",
        title: "第二首",
        artists: [{ id: "a1", name: "歌手" }],
        duration: 180000,
      },
      tagOptions: plainTags,
    });
    const req3 = makeRequest({
      taskId: "batch-3",
      url: "https://cdn.example.com/3.mp3",
      track: {
        source: "qqmusic",
        id: "q3",
        title: "第三首",
        artists: [{ id: "a1", name: "歌手" }],
        duration: 180000,
      },
      tagOptions: plainTags,
    });

    dm.enqueueMany([req1, req2, req3]);

    // 第一首立即发起网络下载
    const done1 = await waitTaskFinished("batch-1");
    expect(done1.status).toBe("done");
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 第二首进入防冲突间隔等待，尚未发起网络请求
    await vi.waitFor(() => expect(state.dbTasks.get("batch-2")?.status).toBe("downloading"));
    await vi.advanceTimersByTimeAsync(500);
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 取消处于间隔等待中的第二首，应立即变为 canceled，无需等满 1200ms
    dm.cancel("batch-2");
    const canceled2 = await waitTaskFinished("batch-2");
    expect(canceled2.status).toBe("canceled");
    expect(fetcher).toHaveBeenCalledTimes(1);

    // 第三首补足剩余间隔后发起网络下载并完成
    await vi.advanceTimersByTimeAsync(800);
    const done3 = await waitTaskFinished("batch-3");
    expect(done3.status).toBe("done");
    expect(fetcher).toHaveBeenCalledTimes(2);

    randomSpy.mockRestore();
  });

  it("关闭防设备冲突保护时连续网络下载不插入额外等待", async () => {
    state.config["download.antiConflictMode"] = false;
    const fetcher = vi.fn(async () => mp3Response());
    vi.stubGlobal("fetch", fetcher);

    const dm = await import("./downloadManager");
    const plainTags = {
      embedCover: false,
      embedMeta: false,
      embedLyric: false,
      writeLrc: false,
      saveTtml: false,
    };
    dm.enqueueMany([
      makeRequest({
        taskId: "fast-1",
        url: "https://cdn.example.com/f1.mp3",
        track: {
          source: "netease",
          id: "f1",
          title: "快下1",
          artists: [{ id: "a1", name: "歌手" }],
          duration: 120000,
        },
        tagOptions: plainTags,
      }),
      makeRequest({
        taskId: "fast-2",
        url: "https://cdn.example.com/f2.mp3",
        track: {
          source: "netease",
          id: "f2",
          title: "快下2",
          artists: [{ id: "a1", name: "歌手" }],
          duration: 120000,
        },
        tagOptions: plainTags,
      }),
    ]);

    const [first, second] = await Promise.all([
      waitTaskFinished("fast-1"),
      waitTaskFinished("fast-2"),
    ]);
    expect(first.status).toBe("done");
    expect(second.status).toBe("done");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
