import { getEffectiveQualityLevel, normalizePersistedQualityLevel } from "@/utils/quality";
import type { ResolvedQualityMeta, Track, TrackSource } from "@shared/types/player";
import type { Platform } from "@shared/types/platform";
import type { YTMPlaybackFormat } from "@shared/types/platform/ytmusic";
import { toPluginQuality, type QualityLevel } from "@/utils/quality";
import { streamingSourceForTrack } from "@shared/utils/streamingSource";
import { buildSongCacheKey } from "@shared/utils/songCacheKey";
import { useSettingsStore } from "@/stores/settings";
import { usePluginsStore } from "@/stores/plugins";
import { useUserStore } from "@/stores/user";
import { resolveNeteaseUrl } from "@/apis/song/netease";
import { resolveQQMusicUrl } from "@/apis/song/qqmusic";
import { resolveKugouUrl } from "@/apis/song/kugou";
import { resolveYTMusicUrl } from "@/apis/song/ytmusic";
import { ytmusic } from "@/apis/ytmusic";
import { ErrorCode } from "@shared/types/errors";
import { handleError } from "@/utils/errors";

/** 在线平台 source → 插件 source key */
const PLATFORM_TO_PLUGIN_SOURCE: Partial<Record<Platform, string>> = {
  netease: "wy",
  qqmusic: "tx",
  kugou: "kg",
};

/** 缓存键 → 实际提交缓存的在线档位与文件大小（有界持久缓存，避免重启后丢失高阶档位或误标降级） */
const CACHE_META_STORAGE_KEY = "splayer:song-cache-meta";
const MAX_CACHE_META_ENTRIES = 500;
type CacheMetaEntry = Pick<ResolvedQualityMeta, "qualityLevel" | "fileSize">;

let cacheMetaHydrated = false;
const resolvedCacheMeta = new Map<string, CacheMetaEntry>();

/** 从 localStorage 恢复已持久化的缓存元数据 */
const hydrateCacheMeta = (): void => {
  if (cacheMetaHydrated) return;
  cacheMetaHydrated = true;
  try {
    const raw = globalThis.localStorage?.getItem(CACHE_META_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return;
    for (const entry of parsed) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
      const meta = entry[1] as CacheMetaEntry | undefined;
      if (meta && (meta.qualityLevel || (typeof meta.fileSize === "number" && meta.fileSize > 0))) {
        resolvedCacheMeta.set(entry[0], meta);
      }
    }
  } catch {
    // 忽略损坏或不可用的存储
  }
};

/** 将有界缓存元数据同步写入 localStorage */
const persistCacheMeta = (): void => {
  try {
    globalThis.localStorage?.setItem(
      CACHE_META_STORAGE_KEY,
      JSON.stringify(Array.from(resolvedCacheMeta.entries())),
    );
  } catch {
    // 存储配额不足或无存储环境时静默忽略
  }
};

/**
 * 在缓存文件真正提交后原子更新或清理该缓存键的元数据
 * @param key - 歌曲缓存键
 * @param meta - 本次提交缓存的音质档位与文件大小；均未知时清除旧记录避免错配
 */
const syncCacheMetaOnCommit = (key: string, meta?: CacheMetaEntry): void => {
  hydrateCacheMeta();
  const hasLevel = !!meta?.qualityLevel;
  const hasSize = typeof meta?.fileSize === "number" && meta.fileSize > 0;
  if (!hasLevel && !hasSize) {
    if (resolvedCacheMeta.delete(key)) persistCacheMeta();
    return;
  }
  const normalized: CacheMetaEntry = {
    ...(hasLevel ? { qualityLevel: meta!.qualityLevel } : {}),
    ...(hasSize ? { fileSize: meta!.fileSize } : {}),
  };
  if (resolvedCacheMeta.has(key)) resolvedCacheMeta.delete(key);
  resolvedCacheMeta.set(key, normalized);
  if (resolvedCacheMeta.size > MAX_CACHE_META_ENTRIES) {
    const oldest = resolvedCacheMeta.keys().next().value;
    if (oldest !== undefined) resolvedCacheMeta.delete(oldest);
  }
  persistCacheMeta();
};

/**
 * 读取指定缓存键已提交的元数据
 * @param key - 歌曲缓存键
 * @returns 已记录的音质档位与文件大小，无记录返回 undefined
 */
const readCacheMeta = (key: string): CacheMetaEntry | undefined => {
  hydrateCacheMeta();
  return resolvedCacheMeta.get(key);
};

/** 重置内存缓存元数据（仅供单测模拟进程重启或淘汰） */
export const resetResolvedCacheMetaForTest = (clearStorage = false): void => {
  resolvedCacheMeta.clear();
  cacheMetaHydrated = false;
  if (clearStorage) {
    try {
      globalThis.localStorage?.removeItem(CACHE_META_STORAGE_KEY);
    } catch {
      // 忽略无存储环境
    }
  }
};

/** 解析选项 */
export interface ResolveTrackSourceOptions {
  /** 当前磁盘缓存已读失败，恢复时直接选择其他源 */
  skipCache?: boolean;
  /** 已下载文件加载失败时跳过，继续解析缓存或在线音源 */
  skipDownloaded?: boolean;
  /** 将解析失败原因交给播放流程，供提示和跳曲决策使用 */
  onError?: (error: string) => void;
  /** 要跳过的插件 ID 列表 */
  skipPluginIds?: readonly string[];
  /** 本曲原生音频加载失败后尝试的下一个网易云音质档位，不写入用户设置 */
  qualityOverride?: QualityLevel;
  /** 显式选档只接受有证据的同档完整音源 */
  exactQuality?: boolean;
  /** 是否跳过官方在线接口，直接进入插件兜底 */
  skipOfficialOnline?: boolean;
  /** 是否静默解析 */
  silent?: boolean;
  /** 竞态取消校验，返回 false 时提前终止串行降级请求 */
  shouldContinue?: () => boolean;
}

/**
 * 检查给定 source 是否为在线平台
 * @param source - 要检查的 source
 */
const isOnlinePlatform = (source: TrackSource): source is Platform =>
  source === "netease" || source === "qqmusic" || source === "kugou" || source === "ytmusic";

/** 在线 URL 解析结果 */
export type OnlineResolveResult =
  | {
      ok: true;
      url: string;
      isTrial: boolean;
      refreshAt?: number;
      provider: "official" | "plugin" | "trial";
      pluginId?: string;
      resolvedMeta?: ResolvedQualityMeta;
      playbackFormat?: YTMPlaybackFormat;
    }
  | { ok: false; errorCode: ErrorCode; cancelled?: false }
  | { ok: false; cancelled: true };

/**
 * 通过插件解析曲目音频地址，独立来源直接调用所属插件
 * @param track - 待播放曲目
 * @param quality - 请求的音质档位，默认 hq
 * @param skipPluginIds - 本轮音源恢复中已失败的插件标识
 * @returns 音频地址或解析失败原因
 */
export const resolveByPlugin = async (
  track: Track,
  quality: QualityLevel = "hq",
  skipPluginIds: readonly string[] = [],
): Promise<OnlineResolveResult> => {
  const fail = (errorCode: ErrorCode): OnlineResolveResult => ({ ok: false, errorCode });
  const pluginQuality = toPluginQuality(quality);
  const plugins = usePluginsStore();
  if (track.source === "plugin") {
    const origin = track.plugin;
    if (!origin || skipPluginIds.includes(origin.pluginId)) {
      return fail(ErrorCode.NO_PLUGIN_AVAILABLE);
    }
    const plugin = plugins.list.find((info) => info.manifest.id === origin.pluginId);
    if (
      !plugin?.enabled ||
      plugin.status.state !== "ready" ||
      !plugin.status.sources[origin.source]?.actions.includes("musicUrl")
    ) {
      return fail(ErrorCode.NO_PLUGIN_AVAILABLE);
    }
    try {
      const res = await window.api.plugins.resolveUrl({
        pluginId: origin.pluginId,
        source: origin.source,
        quality: pluginQuality,
        musicInfo: { ...origin.musicInfo, songmid: origin.musicInfo.id },
      });
      const current = plugins.list.find((info) => info.manifest.id === origin.pluginId);
      if (
        !current?.enabled ||
        current.status.state !== "ready" ||
        !current.status.sources[origin.source]?.actions.includes("musicUrl")
      ) {
        return fail(ErrorCode.NO_PLUGIN_AVAILABLE);
      }
      return res?.url
        ? { ok: true, url: res.url, isTrial: false, provider: "plugin", pluginId: origin.pluginId }
        : fail(ErrorCode.URL_RESOLVE_FAILED);
    } catch (err) {
      console.warn("[plugin] resolveUrl failed", origin.pluginId, err);
      return fail(ErrorCode.URL_RESOLVE_FAILED);
    }
  }
  if (!isOnlinePlatform(track.source)) return fail(ErrorCode.URL_RESOLVE_FAILED);
  const pluginSource = PLATFORM_TO_PLUGIN_SOURCE[track.source];
  if (!pluginSource) return fail(ErrorCode.URL_RESOLVE_FAILED);
  const skip = new Set(skipPluginIds);
  const candidates = plugins.list.filter(
    (info) =>
      !skip.has(info.manifest.id) &&
      info.enabled &&
      info.status.state === "ready" &&
      info.status.sources[pluginSource]?.actions.includes("musicUrl"),
  );
  if (candidates.length === 0) return fail(ErrorCode.NO_PLUGIN_AVAILABLE);
  // 补齐 id / songmid / songId / hash / albumId 等字段
  const totalSec = track.duration > 0 ? Math.round(track.duration / 1000) : 0;
  const interval =
    totalSec > 0
      ? `${Math.floor(totalSec / 60)
          .toString()
          .padStart(2, "0")}:${(totalSec % 60).toString().padStart(2, "0")}`
      : null;
  const singer = track.artists.map((artist) => artist.name).join("/");
  const songId = track.id;
  const isHash =
    typeof songId === "string" && songId.length === 32 && /^[0-9a-fA-F]{32}$/.test(songId);
  const hash = isHash || track.source === "kugou" ? songId : undefined;
  const musicInfo = {
    id: songId,
    songmid: songId,
    songId,
    name: track.title,
    singer,
    source: pluginSource,
    interval,
    img: track.cover ?? null,
    ...(hash ? { hash } : {}),
    albumId: track.album?.id ?? "",
    albumName: track.album?.name ?? "",
    meta: {
      songId,
      albumName: track.album?.name ?? "",
      albumId: track.album?.id ?? "",
      picUrl: track.cover ?? null,
      ...(hash ? { hash } : {}),
    },
  };
  for (const plugin of candidates) {
    try {
      const res = await window.api.plugins.resolveUrl({
        pluginId: plugin.manifest.id,
        source: pluginSource,
        quality: pluginQuality,
        musicInfo,
      });
      if (res?.url) {
        return {
          ok: true,
          url: res.url,
          isTrial: false,
          provider: "plugin",
          pluginId: plugin.manifest.id,
        };
      }
    } catch (err) {
      console.warn("[plugin] resolveUrl failed", plugin.manifest.id, err);
    }
  }
  return fail(ErrorCode.URL_RESOLVE_FAILED);
};

/**
 * 解析在线音频源 URL
 * @param track - 要解析的 track
 * @param songLevel - 在线歌曲音质档位（仅内置官方接口生效）
 */
const resolveOnlineUrl = async (
  track: Track,
  songLevel: QualityLevel,
  options: ResolveTrackSourceOptions = {},
): Promise<OnlineResolveResult> => {
  const settings = useSettingsStore();
  let trial: {
    url: string;
    refreshAt?: number;
    fallbackErrorCode?: ErrorCode;
    resolvedMeta?: ResolvedQualityMeta;
  } | null = null;
  let officialErrorCode: ErrorCode | null = null;
  if (track.source === "netease" && !options.skipOfficialOnline) {
    const user = useUserStore();
    try {
      const resolved = await resolveNeteaseUrl(
        track,
        songLevel,
        {
          authenticated: user.isLoggedIn,
          validate: () => user.fetchStatus(),
        },
        options.shouldContinue,
        options.exactQuality,
      );
      if (options.shouldContinue && !options.shouldContinue()) {
        return { ok: false, cancelled: true };
      }
      if (!resolved.available) {
        if (resolved.cancelled) return { ok: false, cancelled: true };
        officialErrorCode = resolved.errorCode;
      } else if (!resolved.isTrial) {
        const resolvedMeta: ResolvedQualityMeta = {
          ...(resolved.level ? { qualityLevel: resolved.level } : {}),
          ...(resolved.size ? { fileSize: resolved.size } : {}),
          bindFileSize: true,
        };
        return {
          ok: true,
          url: resolved.url,
          refreshAt: resolved.refreshAt,
          isTrial: false,
          provider: "official",
          resolvedMeta,
        };
      } else {
        trial = {
          url: resolved.url,
          refreshAt: resolved.refreshAt,
          fallbackErrorCode: resolved.fallbackErrorCode,
          resolvedMeta: {
            ...(resolved.level ? { qualityLevel: resolved.level } : {}),
            ...(resolved.size ? { fileSize: resolved.size } : {}),
            bindFileSize: true,
          },
        };
      }
    } catch (err) {
      if (options.shouldContinue && !options.shouldContinue()) {
        return { ok: false, cancelled: true };
      }
      console.warn("[audio-source] official URL resolve failed:", err);
      officialErrorCode = ErrorCode.NETWORK_ERROR;
    }
  }
  if (track.source === "qqmusic" && !options.skipOfficialOnline) {
    try {
      const resolved = await resolveQQMusicUrl(track, songLevel);
      if (resolved.available) {
        return {
          ok: true,
          url: resolved.url,
          isTrial: false,
          provider: "official",
          resolvedMeta: { qualityLevel: resolved.level, bindFileSize: true },
        };
      }
      officialErrorCode = resolved.errorCode;
    } catch (err) {
      console.warn("[audio-source] official QM URL resolve failed:", err);
      officialErrorCode = ErrorCode.NETWORK_ERROR;
    }
  }
  if (track.source === "kugou" && !options.skipOfficialOnline) {
    try {
      const resolved = await resolveKugouUrl(track, songLevel);
      if (!resolved.available) {
        officialErrorCode = resolved.errorCode;
      } else if (!resolved.isTrial) {
        return {
          ok: true,
          url: resolved.url,
          isTrial: false,
          provider: "official",
          resolvedMeta: { qualityLevel: resolved.level, bindFileSize: true },
        };
      } else {
        trial = {
          url: resolved.url,
          resolvedMeta: { qualityLevel: resolved.level, bindFileSize: true },
        };
      }
    } catch (err) {
      console.warn("[audio-source] official KG URL resolve failed:", err);
      officialErrorCode = ErrorCode.NETWORK_ERROR;
    }
  }
  if (track.source === "ytmusic" && !options.skipOfficialOnline) {
    try {
      const resolved = await resolveYTMusicUrl(track, songLevel);
      if (resolved.available) {
        const format = await ytmusic
          .song_url({ id: track.id, playbackUrl: resolved.url })
          .catch(() => null);
        if (options.shouldContinue && !options.shouldContinue()) {
          return { ok: false, cancelled: true };
        }
        const expiresAt = resolved.expiresAt;
        const refreshAt = expiresAt
          ? expiresAt - Math.min(60_000, Math.max(0, (expiresAt - Date.now()) / 2))
          : undefined;
        const resolvedMeta: ResolvedQualityMeta = {
          ...(resolved.size && resolved.size > 0 ? { fileSize: resolved.size } : {}),
          bindFileSize: true,
        };
        return {
          ok: true,
          url: resolved.url,
          isTrial: false,
          provider: "official",
          resolvedMeta,
          playbackFormat: format?.playbackFormat,
          refreshAt,
        };
      }
      if (resolved.errorCode === ErrorCode.YTMUSIC_STREAM_LIMIT) {
        return { ok: false, errorCode: resolved.errorCode };
      }
      officialErrorCode = resolved.errorCode;
    } catch (err) {
      console.warn("[audio-source] official YTMusic URL resolve failed:", err);
      officialErrorCode = ErrorCode.NETWORK_ERROR;
    }
  }
  if (options.shouldContinue && !options.shouldContinue()) {
    return { ok: false, cancelled: true };
  }
  if (options.exactQuality && track.source !== "ytmusic") {
    const errorCode =
      officialErrorCode === ErrorCode.URL_RESOLVE_FAILED ||
      officialErrorCode === ErrorCode.NETEASE_UNAVAILABLE ||
      !officialErrorCode
        ? (trial?.fallbackErrorCode ?? ErrorCode.QUALITY_UNAVAILABLE)
        : officialErrorCode;
    return { ok: false, errorCode };
  }
  const pluginResolved = await resolveByPlugin(track, songLevel, options.skipPluginIds ?? []);
  if (options.shouldContinue && !options.shouldContinue()) {
    return { ok: false, cancelled: true };
  }
  if (pluginResolved.ok) return pluginResolved;
  if (trial && settings.player.allowTrialPlay) {
    return {
      ok: true,
      url: trial.url,
      refreshAt: trial.refreshAt,
      isTrial: true,
      provider: "trial",
      ...(trial.resolvedMeta ? { resolvedMeta: trial.resolvedMeta } : {}),
    };
  }
  if (trial) {
    return { ok: false, errorCode: trial.fallbackErrorCode ?? ErrorCode.NETEASE_TRIAL_DISABLED };
  }
  if (officialErrorCode) return { ok: false, errorCode: officialErrorCode };
  return pluginResolved;
};

/**
 * 解析结果
 * - fromCache 为 true 时表示音源直接命中本地缓存
 * - cacheRequest 存在时表示尚未缓存，调用方应在合适时机（如播放达到阈值后）触发它
 */
export interface ResolvedTrackSource {
  source: string;
  /** 下次打开网络音源前应当重新取址的时间戳，单位为毫秒 */
  refreshAt?: number;
  fromCache: boolean;
  provider: "local" | "download" | "cache" | "streaming" | "official" | "plugin" | "trial";
  pluginId?: string;
  /** 音源解析得到的音质档位与体积元数据 */
  resolvedMeta?: ResolvedQualityMeta;
  /** 当前签名链接对应的实际音频表示 */
  playbackFormat?: YTMPlaybackFormat;
  /** 本次在线选流使用的偏好，独立于返回档位 */
  requestedQualityLevel?: QualityLevel;
  /**
   * 下载音源并返回可供原生预载使用的缓存路径
   * @param preloadId - 可选的预载消费者标识，用于缓存租约和独立取消
   * @param signal - 在解析下载地址期间取消任务的信号
   * @returns 缓存路径，未完成下载或已取消时返回 null
   */
  cacheRequest?: (preloadId?: string, signal?: AbortSignal) => Promise<string | null>;
}

/**
 * 记录解析错误，支持静默模式抑制
 * @param err - 错误信息或错误码
 * @param options - 提示方式和错误接收回调
 */
const reportLoadError = (err: ErrorCode | string, options: ResolveTrackSourceOptions): void => {
  options.onError?.(err);
  if (!options.silent) handleError(err);
};

/**
 * 解析歌曲的可播放音源及缓存下载入口
 * @param track - 要解析的歌曲
 * @param options - 错误提示、流媒体会话及在线来源重试选项
 * @returns 本地路径或远端地址及缓存入口，无法解析时返回 null
 */
export const resolveTrackSource = async (
  track: Track,
  options: ResolveTrackSourceOptions = {},
): Promise<ResolvedTrackSource | null> => {
  // 本地文件
  if (track.source === "local") {
    const localPath = track.cueAudioPath ?? track.path;
    if (!localPath) reportLoadError(ErrorCode.FILE_NOT_FOUND, options);
    return localPath ? { source: localPath, fromCache: false, provider: "local" } : null;
  }
  const settings = useSettingsStore();
  const requestedLevel = normalizePersistedQualityLevel(
    options.qualityOverride ?? settings.player.songLevel,
  );
  const songLevel = getEffectiveQualityLevel(requestedLevel, track.source);
  const exact = options.exactQuality === true && track.source !== "ytmusic";
  if (track.source === "plugin") {
    const resolved = await resolveByPlugin(track, songLevel, options.skipPluginIds);
    if (!resolved.ok) {
      if (!resolved.cancelled) reportLoadError(resolved.errorCode, options);
      return null;
    }
    return {
      source: resolved.url,
      fromCache: false,
      provider: "plugin",
      pluginId: resolved.pluginId,
    };
  }
  if (!options.skipDownloaded && !(options.exactQuality && track.source === "ytmusic")) {
    try {
      const downloaded = await window.api.download.lookup({
        source: track.source,
        id: track.id,
        ...(exact ? { qualityLevel: songLevel } : {}),
        ...(track.source === "streaming"
          ? {
              serverId: track.serverId,
              originalId: track.originalId,
              serverRevision: track.serverRevision,
            }
          : {}),
      });
      if (downloaded && (!exact || downloaded.resolvedQualityLevel === songLevel)) {
        return {
          source: downloaded.filePath,
          fromCache: false,
          provider: "download",
          requestedQualityLevel: songLevel,
          resolvedMeta: {
            qualityLevel: downloaded.resolvedQualityLevel,
            fileSize: downloaded.fileSize,
            bindFileSize: true,
          },
        };
      }
    } catch (err) {
      console.warn("[audio-source] download lookup failed:", err);
    }
  }
  if (options.shouldContinue && !options.shouldContinue()) return null;
  const cacheKey = buildSongCacheKey(track, songLevel);
  const cacheEnabled = settings.system.cache?.songCache?.enabled === true && cacheKey !== null;
  if (cacheEnabled && !options.skipCache) {
    const verifiedKey =
      isOnlinePlatform(track.source) && track.source !== "ytmusic"
        ? buildSongCacheKey(track, songLevel, true)
        : null;
    if (verifiedKey) {
      const cached = await window.api.cache.song.lookup(verifiedKey).catch(() => null);
      if (cached)
        return {
          source: cached,
          fromCache: true,
          provider: "cache",
          requestedQualityLevel: songLevel,
          resolvedMeta: {
            ...readCacheMeta(verifiedKey),
            qualityLevel: songLevel,
            bindFileSize: true,
          },
        };
    }
    if (!exact) {
      const cached = await window.api.cache.song.lookup(cacheKey).catch(() => null);
      if (cached)
        return {
          source: cached,
          fromCache: true,
          provider: "cache",
          requestedQualityLevel: songLevel,
          ...(track.source === "ytmusic"
            ? { resolvedMeta: { fileSize: readCacheMeta(cacheKey)?.fileSize, bindFileSize: true } }
            : {}),
        };
    }
  }
  if (options.shouldContinue && !options.shouldContinue()) return null;
  // 流媒体
  if (track.source === "streaming") {
    try {
      const source = streamingSourceForTrack(track);
      const result: ResolvedTrackSource = {
        source,
        fromCache: false,
        provider: "streaming",
      };
      if (cacheEnabled && settings.system.cache.songCache.cacheStreaming) {
        // 缓存下载用独立 PlaySessionId
        result.cacheRequest = async (preloadId, signal) => {
          try {
            if (signal?.aborted) return null;
            return await window.api.cache.song.fetch(cacheKey, "streaming", source, preloadId);
          } catch (err) {
            console.warn("[cache] 流媒体缓存失败", err);
            return null;
          }
        };
      }
      return result;
    } catch (err) {
      reportLoadError(err instanceof Error ? err.message : String(err), options);
      return null;
    }
  }
  // 在线源（netease / qqmusic / kugou）
  if (isOnlinePlatform(track.source)) {
    try {
      const resolved = await resolveOnlineUrl(track, songLevel, options);
      if (!resolved.ok) {
        if (!resolved.cancelled) reportLoadError(resolved.errorCode, options);
        return null;
      }
      const actualLevel = resolved.resolvedMeta?.qualityLevel;
      if (exact && (resolved.isTrial || actualLevel !== songLevel)) {
        reportLoadError(ErrorCode.QUALITY_UNAVAILABLE, options);
        return null;
      }
      const url = resolved.url;
      const result: ResolvedTrackSource = {
        source: url,
        refreshAt: resolved.refreshAt,
        fromCache: false,
        provider: resolved.provider,
        pluginId: resolved.pluginId,
        requestedQualityLevel: songLevel,
        ...(resolved.resolvedMeta ? { resolvedMeta: resolved.resolvedMeta } : {}),
        ...(resolved.playbackFormat ? { playbackFormat: resolved.playbackFormat } : {}),
      };
      const writeKey = actualLevel
        ? buildSongCacheKey(track, actualLevel, true)
        : track.source === "ytmusic"
          ? cacheKey
          : null;
      if (cacheEnabled && writeKey && !resolved.isTrial) {
        result.cacheRequest = async (preloadId, signal) => {
          if (signal?.aborted) return null;
          if (resolved.refreshAt != null && resolved.refreshAt <= Date.now()) return null;
          const cachedPath = await window.api.cache.song.fetch(
            writeKey,
            track.source,
            url,
            preloadId,
          );
          if (cachedPath) {
            syncCacheMetaOnCommit(writeKey, resolved.resolvedMeta);
          }
          return cachedPath;
        };
      }
      return result;
    } catch (err) {
      reportLoadError(err instanceof Error ? err.message : String(err), options);
      return null;
    }
  }
  return null;
};
