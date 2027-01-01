import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";
import {
  compareQualitySpecs,
  getTierReferenceSpec,
  mapNeteaseLevelToQuality,
  normalizePersistedQualityLevel,
  NETEASE_LEVEL,
  type QualityComparableSpec,
  type QualityLevel,
} from "@/utils/quality";
import { netease as neteaseApi, neteaseCall } from "@/apis/netease";
import { isExplicitNeteaseAuthFailure } from "@/apis/neteaseAuth";
import { songsToTracks } from "@/utils/format/netease";

export { mapNeteaseLevelToQuality, NETEASE_LEVEL };

/** 网易云各音质档位在官方接口不可用时的自动降级链（按 无损优先 → 位深 bit 优先 → 同位深采样率 Hz 优先） */
const NETEASE_FALLBACK_CHAINS: Record<QualityLevel, readonly QualityLevel[]> = {
  jymaster: ["jymaster", "hi-res", "sky", "jyeffect", "lossless", "hq"],
  "hi-res": ["hi-res", "sky", "jyeffect", "lossless", "hq"],
  sky: ["sky", "jyeffect", "lossless", "hq"],
  jyeffect: ["jyeffect", "lossless", "hq"],
  lossless: ["lossless", "hq"],
  vivid: ["vivid", "hq"],
  hq: ["hq"],
  sq: ["sq"],
  lq: ["lq"],
};

/** 网易云服务端 song/url/v1 自身默认降级顺位（用于判断服务端自动降级已跳过哪些档位，避免多余请求） */
const NETEASE_SERVER_ORDER: readonly QualityLevel[] = [
  "jymaster",
  "vivid",
  "sky",
  "jyeffect",
  "hi-res",
  "lossless",
  "hq",
  "sq",
  "lq",
];

/** 属于网易云 SVIP/高阶环绕且权限不低于 Hi-Res 的档位 */
const NETEASE_SURROUND_LEVELS = new Set<QualityLevel>(["sky", "jyeffect"]);

/** 构造用于音质比较的规格对象 */
const toComparableSpec = (item: {
  level?: QualityLevel;
  format?: string;
  sampleRate?: number;
  bitRate?: number;
}): QualityComparableSpec => ({
  level: item.level,
  codec: item.format,
  sampleRate: item.sampleRate,
  bitRate: item.bitRate,
});

/**
 * 当服务端对某次请求自动降级返回了较低档位时，标记网易云服务端顺序中介于两者之间的已跳过档位
 * 例如：请求 jymaster 直接返回 lossless，则服务端已按自身顺序跳过 vivid / sky / jyeffect / hi-res；
 * 但若请求 jymaster 被服务端降级为 sky/jyeffect（16-bit 环绕），hi-res（24-bit/96kHz）尚未被尝试，必须保留继续探测。
 */
const markServerSkippedLevels = (
  requested: QualityLevel,
  returned: QualityLevel | undefined,
  skipped: Set<QualityLevel>,
): void => {
  if (!returned || returned === requested) return;
  const reqIdx = NETEASE_SERVER_ORDER.indexOf(requested);
  const retIdx = NETEASE_SERVER_ORDER.indexOf(returned);
  if (reqIdx < 0 || retIdx <= reqIdx) return;
  for (let i = reqIdx + 1; i < retIdx; i++) {
    skipped.add(NETEASE_SERVER_ORDER[i]);
  }
  skipped.add(returned);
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
      format?: string;
      sampleRate?: number;
      bitRate?: number;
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
    type?: unknown;
    sr?: unknown;
    br?: unknown;
  };
  if (typeof data.url === "string" && data.url) {
    const rawSize = Number(data.size);
    const rawSr = Number(data.sr);
    const rawBr = Number(data.br);
    const rawType = typeof data.type === "string" ? data.type.trim().toLowerCase() : "";
    const ttlMs = typeof data.expi === "number" ? data.expi * 1000 : NaN;
    const refreshAt = Number.isSafeInteger(ttlMs) && ttlMs > 0 ? requestedAt + ttlMs : undefined;
    return {
      available: true,
      url: data.url,
      isTrial: data.freeTrialInfo != null,
      refreshAt,
      level: mapNeteaseLevelToQuality(data.level),
      size: Number.isFinite(rawSize) && rawSize > 0 ? rawSize : undefined,
      ...(rawType ? { format: rawType } : {}),
      ...(Number.isFinite(rawSr) && rawSr > 0 ? { sampleRate: rawSr } : {}),
      ...(Number.isFinite(rawBr) && rawBr > 0 ? { bitRate: rawBr } : {}),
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
  type AvailablePlayUrl = Extract<NeteasePlayUrlResult, { available: true }>;
  let bestFull: AvailablePlayUrl | null = null;
  let bestFullSpec: QualityComparableSpec | null = null;
  let trialResult: AvailablePlayUrl | null = null;
  let bestErrorCode: ErrorCode | null = null;
  let lastThrownError: unknown = null;
  const skippedLevels = new Set<QualityLevel>();

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!exact) {
      if (skippedLevels.has(candidate)) continue;
      if (
        bestFullSpec &&
        compareQualitySpecs(getTierReferenceSpec(candidate), bestFullSpec) <= 0
      ) {
        continue;
      }
    }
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
      if (!classified.isTrial) {
        if (exact) return classified;
        const effectiveSpec = toComparableSpec({
          ...classified,
          level: classified.level ?? candidate,
        });
        if (!bestFullSpec || compareQualitySpecs(effectiveSpec, bestFullSpec) > 0) {
          bestFull = classified;
          bestFullSpec = effectiveSpec;
        }
        // 精准命中当前请求档位且已不劣于已有候选时直接返回
        if (!classified.level || classified.level === candidate) {
          const remainingCanBeat = candidates
            .slice(i + 1)
            .some(
              (next) =>
                !skippedLevels.has(next) &&
                compareQualitySpecs(getTierReferenceSpec(next), bestFullSpec!) > 0,
            );
          if (!remainingCanBeat) return bestFull!;
        } else {
          // 服务端自动降级：标记服务端已跳过的中间档位，保留更高位深/采样率（如 hi-res）继续探测
          markServerSkippedLevels(candidate, classified.level, skippedLevels);
        }
        continue;
      }
      if (
        !trialResult ||
        compareQualitySpecs(toComparableSpec(classified), toComparableSpec(trialResult)) > 0
      ) {
        trialResult = classified;
      }
      continue;
    }
    if (!classified.cancelled) {
      bestErrorCode = pickHigherPriorityError(bestErrorCode, classified.errorCode);
      // 账号对 hi-res 明确无 VIP 权限时，跳过需要更高 SVIP 的环绕档位直接尝试无损/极高
      if (
        candidate === "hi-res" &&
        classified.errorCode === ErrorCode.NETEASE_VIP_REQUIRED
      ) {
        for (const surround of NETEASE_SURROUND_LEVELS) skippedLevels.add(surround);
      }
    }
  }

  if (bestFull) return bestFull;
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
  sampleRate?: number;
  bitRate?: number;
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
    const item = body?.data as
      | (NonNullable<typeof body.data> & { sr?: unknown; br?: unknown; level?: unknown })
      | undefined;
    if (!item?.url) return null;
    const sr = Number(item.sr);
    const br = Number(item.br);
    return {
      url: item.url,
      format: item.type,
      size: item.size,
      level: mapNeteaseLevelToQuality(item.level),
      ...(Number.isFinite(sr) && sr > 0 ? { sampleRate: sr } : {}),
      ...(Number.isFinite(br) && br > 0 ? { bitRate: br } : {}),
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
    const item = body?.data?.[0] as
      | (NonNullable<NonNullable<typeof body.data>[number]> & {
          sr?: unknown;
          br?: unknown;
          level?: unknown;
        })
      | undefined;
    if (!item?.url || item.freeTrialInfo) return null;
    const sr = Number(item.sr);
    const br = Number(item.br);
    return {
      url: item.url,
      format: item.type,
      size: item.size,
      level: mapNeteaseLevelToQuality(item.level),
      ...(Number.isFinite(sr) && sr > 0 ? { sampleRate: sr } : {}),
      ...(Number.isFinite(br) && br > 0 ? { bitRate: br } : {}),
    };
  } catch {
    return null;
  }
};

/**
 * 解析 Track 的官方下载源
 * 默认走官方下载接口（客户端下载），无果时回落播放接口，并按 位深优先 → 采样率优先 降级链挑选最优档位；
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
  const candidates = getNeteaseFallbackChain(songLevel);
  let best: NeteaseDownloadSource | null = null;
  let bestSpec: QualityComparableSpec | null = null;
  const skippedLevels = new Set<QualityLevel>();

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (skippedLevels.has(candidate)) continue;
    if (bestSpec && compareQualitySpecs(getTierReferenceSpec(candidate), bestSpec) <= 0) {
      continue;
    }
    const level = NETEASE_LEVEL[candidate];
    let hit: NeteaseDownloadSource | null = null;
    if (!usePlayback) {
      hit = await fetchNeteaseDownloadSource(track.id, level);
    }
    if (!hit) {
      hit = await fetchNeteasePlaySource(track.id, level);
    }
    if (!hit) continue;
    // 接口未返回 level 字段时按当前请求档位视为命中
    const effectiveSpec = toComparableSpec({ ...hit, level: hit.level ?? candidate });
    if (!bestSpec || compareQualitySpecs(effectiveSpec, bestSpec) > 0) {
      best = hit;
      bestSpec = effectiveSpec;
    }
    if (!hit.level || hit.level === candidate) {
      const remainingCanBeat = candidates
        .slice(i + 1)
        .some(
          (next) =>
            !skippedLevels.has(next) &&
            compareQualitySpecs(getTierReferenceSpec(next), bestSpec!) > 0,
        );
      if (!remainingCanBeat) return best;
    } else {
      markServerSkippedLevels(candidate, hit.level, skippedLevels);
    }
  }
  return best;
};
