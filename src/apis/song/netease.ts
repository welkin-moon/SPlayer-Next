import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";
import {
  mapNeteaseLevelToQuality,
  normalizePersistedQualityLevel,
  NETEASE_LEVEL,
  type QualityLevel,
} from "@/utils/quality";
import { netease as neteaseApi, neteaseCall } from "@/apis/netease";
import { isExplicitNeteaseAuthFailure } from "@/apis/neteaseAuth";
import { songsToTracks } from "@/utils/format/netease";

export { mapNeteaseLevelToQuality, NETEASE_LEVEL };

/** 网易云各音质档位在官方接口不可用时的自动降级链 */
const NETEASE_FALLBACK_CHAINS: Record<QualityLevel, readonly QualityLevel[]> = {
  jymaster: ["jymaster", "hi-res", "lossless", "hq"],
  vivid: ["vivid", "hi-res", "lossless", "hq"],
  sky: ["sky", "jyeffect", "hi-res", "lossless", "hq"],
  jyeffect: ["jyeffect", "hi-res", "lossless", "hq"],
  "hi-res": ["hi-res", "lossless", "hq"],
  lossless: ["lossless", "hq"],
  hq: ["hq"],
  sq: ["sq"],
  lq: ["lq"],
};

/** 原生音频加载失败时继续试标准/低码率，不能仅在高音质取址失败时降级。 */
export const getNeteasePlaybackFallbackChain = (level: QualityLevel): readonly QualityLevel[] => {
  const normalized = normalizePersistedQualityLevel(level);
  const original = getNeteaseFallbackChain(normalized);
  const lower: QualityLevel[] =
    normalized === "lq" ? [] : normalized === "sq" ? ["lq"] : ["sq", "lq"];
  return [...new Set<QualityLevel>([...original, ...lower])];
};

/**
 * 获取网易云指定音质档位的自动降级尝试序列
 * @param level - 目标音质档位
 * @returns 从目标档位向下排列的候选序列
 */
export const getNeteaseFallbackChain = (level: QualityLevel): readonly QualityLevel[] =>
  NETEASE_FALLBACK_CHAINS[normalizePersistedQualityLevel(level)];

/**
 * 按 ID 批量取歌曲详情
 * @param ids - 平台 songId 列表
 * @returns 与传入 ids 对应的 Track 列表
 */
export const songsByIds = async (ids: Array<string | number>): Promise<Track[]> => {
  const cleaned = ids.map((v) => String(v).trim()).filter(Boolean);
  if (cleaned.length === 0) return [];
  const body = await neteaseApi.song_detail({ ids: cleaned.join(",") });
  return songsToTracks(body?.songs);
};

export type NeteasePlayUrlResult =
  | {
      available: true;
      url: string;
      isTrial: boolean;
      refreshAt?: number;
      level?: QualityLevel;
      size?: number;
      /** 仅命中试听时附带更高档位遇到的分类失败原因（如 VIP 限制） */
      fallbackErrorCode?: ErrorCode;
    }
  | { available: false; errorCode: ErrorCode; cancelled?: false }
  | { available: false; cancelled: true };

export interface NeteaseSessionRecovery {
  /** 发起请求前是否处于登录状态 */
  authenticated: boolean;
  /** 实时校验登录状态 */
  validate: () => Promise<boolean>;
}

/**
 * 分类官方播放地址响应
 * @param item - song/url 返回的单曲数据
 * @param requestedAt - 取址请求开始的时间戳，单位为毫秒
 * @returns 可播放地址或明确的不可播放原因
 */
export const classifyNeteasePlayUrl = (
  item: unknown,
  requestedAt = Date.now(),
): NeteasePlayUrlResult => {
  if (!item || typeof item !== "object") {
    return { available: false, errorCode: ErrorCode.NETEASE_UNAVAILABLE };
  }
  const data = item as {
    url?: unknown;
    freeTrialInfo?: unknown;
    fee?: unknown;
    level?: unknown;
    size?: unknown;
    expi?: unknown;
  };
  if (typeof data.url === "string" && data.url) {
    const rawSize = Number(data.size);
    const ttlMs = typeof data.expi === "number" ? data.expi * 1000 : NaN;
    const refreshAt = Number.isSafeInteger(ttlMs) && ttlMs > 0 ? requestedAt + ttlMs : undefined;
    return {
      available: true,
      url: data.url,
      isTrial: data.freeTrialInfo != null,
      refreshAt,
      level: mapNeteaseLevelToQuality(data.level),
      size: Number.isFinite(rawSize) && rawSize > 0 ? rawSize : undefined,
    };
  }
  const fee = Number(data.fee);
  if (fee === 1 || fee === 4) {
    return { available: false, errorCode: ErrorCode.NETEASE_VIP_REQUIRED };
  }
  return { available: false, errorCode: ErrorCode.NETEASE_UNAVAILABLE };
};

/**
 * 比较两个不可播放错误码的优先级，优先保留明确的 VIP 权限失败
 * @param current - 当前已记录的错误码
 * @param next - 新遇到的错误码
 * @returns 优先级更高的错误码
 */
const pickHigherPriorityError = (current: ErrorCode | null, next: ErrorCode): ErrorCode => {
  if (!current) return next;
  if (current === ErrorCode.NETEASE_VIP_REQUIRED) return current;
  return next;
};

/**
 * 按降级链逐档请求官方播放地址，避免高阶音质无权益时播放失败
 * 单档网络异常时保留已命中的试听结果或更明确的分类错误，显式鉴权失败直接上抛供会话恢复
 * @param id - 歌曲 ID
 * @param songLevel - 目标音质档位
 * @param shouldContinue - 可选的取消校验，返回 false 时在请求前后立即中止
 * @param exact - 是否只请求指定档位
 * @returns 首个可用的完整播放地址、取消态，或回退试听/最高优先级错误结果
 */
const requestPlayUrlWithFallback = async (
  id: string,
  songLevel: QualityLevel,
  shouldContinue?: () => boolean,
  exact = false,
): Promise<NeteasePlayUrlResult> => {
  const candidates = exact ? [songLevel] : getNeteaseFallbackChain(songLevel);
  let trialResult: Extract<NeteasePlayUrlResult, { available: true }> | null = null;
  let bestErrorCode: ErrorCode | null = null;
  let lastThrownError: unknown = null;

  for (const candidate of candidates) {
    if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
    const requestedAt = Date.now();
    let body: { data?: unknown[] };
    try {
      body = await neteaseCall<{ data?: unknown[] }>(
        "song_url",
        { id, level: NETEASE_LEVEL[candidate] },
        { notifyAuthFailure: false },
      );
    } catch (err) {
      if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
      const failure = err as { status?: number; body?: unknown; message?: string };
      if (isExplicitNeteaseAuthFailure(failure)) throw err;
      lastThrownError = err;
      continue;
    }
    if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
    const classified = classifyNeteasePlayUrl(body?.data?.[0], requestedAt);
    if (classified.available) {
      if (!classified.isTrial) return classified;
      if (!trialResult) trialResult = classified;
      continue;
    }
    if (!classified.cancelled) {
      bestErrorCode = pickHigherPriorityError(bestErrorCode, classified.errorCode);
    }
  }

  if (trialResult) {
    return bestErrorCode ? { ...trialResult, fallbackErrorCode: bestErrorCode } : trialResult;
  }
  if (bestErrorCode) return { available: false, errorCode: bestErrorCode };
  if (lastThrownError !== null) throw lastThrownError;
  return { available: false, errorCode: ErrorCode.NETEASE_UNAVAILABLE };
};

/**
 * 解析 Track 的播放 URL
 * @param track - track.id 为云端 songId
 * @param songLevel - 音质偏好；实际可用级别取决于账号权限
 * @param recovery - 登录失效时的确认与恢复方法
 * @param shouldContinue - 可选的取消校验，切歌或重载后提前中止降级尝试
 * @param exact - 是否只请求指定档位
 * @returns 播放地址解析结果
 */
export const resolveNeteaseUrl = async (
  track: Track,
  songLevel: QualityLevel,
  recovery?: NeteaseSessionRecovery,
  shouldContinue?: () => boolean,
  exact = false,
): Promise<NeteasePlayUrlResult> => {
  const request = (): Promise<NeteasePlayUrlResult> =>
    requestPlayUrlWithFallback(track.id, songLevel, shouldContinue, exact);

  let result: NeteasePlayUrlResult | null = null;
  let authFailure = false;
  try {
    result = await request();
  } catch (err) {
    if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
    const failure = err as { status?: number; body?: unknown; message?: string };
    if (!recovery || !isExplicitNeteaseAuthFailure(failure)) throw err;
    authFailure = true;
  }

  if (result && !result.available && result.cancelled) return result;
  if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };

  const shouldValidate = authFailure || (recovery?.authenticated && !result?.available);
  if (!recovery || !shouldValidate) return result!;

  const stillAuthenticated = await recovery.validate();
  if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
  if (!authFailure && stillAuthenticated) return result!;

  try {
    result = await request();
  } catch (err) {
    if (shouldContinue && !shouldContinue()) return { available: false, cancelled: true };
    if (!stillAuthenticated && recovery.authenticated) {
      return { available: false, errorCode: ErrorCode.NETEASE_LOGIN_EXPIRED };
    }
    throw err;
  }
  if (!result.available && result.cancelled) return result;
  if (!stillAuthenticated && recovery.authenticated && !result.available) {
    return { available: false, errorCode: ErrorCode.NETEASE_LOGIN_EXPIRED };
  }
  return result;
};

/** 下载源（带格式与体积） */
export interface NeteaseDownloadSource {
  url: string;
  /** 文件格式（flac/mp3 等） */
  format?: string;
  /** 体积（字节） */
  size?: number;
  level?: QualityLevel;
}

/**
 * 官方下载接口（客户端下载，占用每日下载次数）；data 为单对象
 * @param id - 歌曲 ID
 * @param level - 网易云音质 level 参数
 * @returns 下载源信息；不可用时返回 null
 */
const fetchNeteaseDownloadSource = async (
  id: string,
  level: string,
): Promise<NeteaseDownloadSource | null> => {
  try {
    const body = await neteaseApi.song_download_url({ id, level });
    const item = body?.data;
    if (!item?.url) return null;
    return {
      url: item.url,
      format: item.type,
      size: item.size,
      level: mapNeteaseLevelToQuality("level" in item ? item.level : undefined),
    };
  } catch {
    return null;
  }
};

/**
 * 播放接口（不占用下载次数）；data 为数组、可能是试听片段
 * @param id - 歌曲 ID
 * @param level - 网易云音质 level 参数
 * @returns 下载源信息；试听或不可用时返回 null
 */
const fetchNeteasePlaySource = async (
  id: string,
  level: string,
): Promise<NeteaseDownloadSource | null> => {
  try {
    const body = await neteaseApi.song_url({ id, level });
    const item = body?.data?.[0];
    if (!item?.url || item.freeTrialInfo) return null;
    return {
      url: item.url,
      format: item.type,
      size: item.size,
      level: mapNeteaseLevelToQuality("level" in item ? item.level : undefined),
    };
  } catch {
    return null;
  }
};

/**
 * 解析 Track 的官方下载源
 * 默认走官方下载接口（客户端下载），无果时回落播放接口，并按降级链尝试更低档位；
 * 「模拟播放下载」开启时只用播放接口，避免占用每日下载次数
 * @param track - track.id 为 songId
 * @param songLevel - 下载音质
 * @param usePlayback - 模拟播放下载：跳过下载接口、直接用播放接口
 * @returns 下载源（带格式与体积）；试听 / 无版权返回 null
 */
export const resolveNeteaseDownloadUrl = async (
  track: Track,
  songLevel: QualityLevel,
  usePlayback = false,
): Promise<NeteaseDownloadSource | null> => {
  for (const candidate of getNeteaseFallbackChain(songLevel)) {
    const level = NETEASE_LEVEL[candidate];
    if (!usePlayback) {
      const downloaded = await fetchNeteaseDownloadSource(track.id, level);
      if (downloaded) return downloaded;
    }
    const played = await fetchNeteasePlaySource(track.id, level);
    if (played) return played;
  }
  return null;
};
