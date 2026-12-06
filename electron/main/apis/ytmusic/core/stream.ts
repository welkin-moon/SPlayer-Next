import type {
  InnerTubeAdaptiveFormat,
  SelectedAudioStream,
  YTMPreferContainer,
  YTMQualityLevel,
} from "./types";

/** 不同音质档位的目标比特率上限（bps） */
const TARGET_BITRATE_CAP: Record<YTMQualityLevel, number> = {
  lq: 96_000,
  sq: 160_000,
  hq: Number.POSITIVE_INFINITY,
  lossless: Number.POSITIVE_INFINITY,
  "hi-res": Number.POSITIVE_INFINITY,
};

interface ParsedAudioFormat {
  itag?: number;
  url: string;
  mimeType: string;
  bitrate: number;
  contentLength?: number;
  audioSampleRate?: number;
  audioChannels?: number;
  codec: string;
  ext: string;
  score: number;
}

/**
 * 严格校验音频直链是否为受信任的 HTTPS YouTube 媒体 CDN 地址（仅允许默认 443 端口且无凭据）
 * @param rawUrl - 待校验的直链
 * @returns 是否通过安全校验
 */
export const isTrustedAudioStreamUrl = (rawUrl: unknown): rawUrl is string => {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    if (parsed.port !== "" || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase();
    return host === "googlevideo.com" || host.endsWith(".googlevideo.com");
  } catch {
    return false;
  }
};

/**
 * 计算签名直链和取址响应共同限定的截止时间
 * @param url - 已通过信任校验的媒体地址
 * @param expiresAt - 取址响应给出的绝对截止时间
 * @returns 签名与响应期限的较早值，无期限时为 Infinity，无效签名期限为 NaN
 */
export const getYTMusicStreamExpiry = (url: string, expiresAt = Infinity): number => {
  const expire = new URL(url).searchParams.get("expire");
  if (expire === null) return expiresAt;
  const signedAt = Number(expire) * 1000;
  return /^\d+$/.test(expire) && Number.isSafeInteger(signedAt)
    ? Math.min(expiresAt, signedAt)
    : NaN;
};

/**
 * 从 MIME 类型提取音频编码与容器扩展名
 * @param mimeType - 例如 `audio/webm; codecs="opus"` 或 `audio/mp4; codecs="mp4a.40.2"`
 * @returns codec、ext 及是否为 opus
 */
const parseAudioMime = (mimeType: string): { codec: string; ext: string; isOpus: boolean } => {
  const lower = mimeType.toLowerCase();
  const codecMatch = lower.match(/;\s*codecs\s*=\s*(?:"([^"]+)"|([^;\s]+))/);
  const codec = codecMatch?.[1] ?? codecMatch?.[2] ?? "";
  const isOpus = codec.includes("opus");
  const ext = lower.includes("webm") ? "webm" : "m4a";
  return { codec, ext, isOpus };
};

/**
 * 将单个 InnerTube 流解析为受信任的纯音频候选
 * @param fmt - 原始流对象
 * @returns 解析后的音频候选，不满足条件返回 null
 */
const parseCandidate = (fmt: InnerTubeAdaptiveFormat): ParsedAudioFormat | null => {
  if (
    fmt.drmFamilies?.length ||
    fmt.drmTrackType ||
    fmt.licenseInfos?.length ||
    !isTrustedAudioStreamUrl(fmt.url) ||
    typeof fmt.mimeType !== "string" ||
    !fmt.mimeType.toLowerCase().startsWith("audio/")
  ) {
    return null;
  }
  const rawItag = new URL(fmt.url).searchParams.get("itag");
  const signedItag = rawItag === null ? undefined : Number(rawItag);
  const itag = fmt.itag ?? signedItag;
  if (itag !== undefined && (!Number.isSafeInteger(itag) || itag <= 0)) return null;
  if (signedItag !== undefined && itag !== signedItag) return null;
  const bitrate =
    [fmt.averageBitrate, fmt.bitrate].find((rate) => rate && Number.isFinite(rate) && rate > 0) ??
    0;
  const { codec, ext, isOpus } = parseAudioMime(fmt.mimeType);
  const contentLength = fmt.contentLength ? Number(fmt.contentLength) : undefined;
  const audioSampleRate = fmt.audioSampleRate ? Number(fmt.audioSampleRate) : undefined;
  return {
    itag,
    url: fmt.url,
    mimeType: fmt.mimeType,
    bitrate,
    contentLength:
      contentLength !== undefined && Number.isSafeInteger(contentLength) && contentLength > 0
        ? contentLength
        : undefined,
    audioSampleRate:
      audioSampleRate !== undefined && Number.isFinite(audioSampleRate) && audioSampleRate > 0
        ? audioSampleRate
        : undefined,
    audioChannels: fmt.audioChannels,
    codec,
    ext,
    score: isOpus ? bitrate * 1.15 : bitrate,
  };
};

/**
 * 返回按目标音质优先级排序的全部受信任纯音频候选（单一排序路径）
 * @param formats - InnerTube 返回的流列表
 * @param level - 请求的音质档位
 * @param preferContainer - 容器偏好（下载需写标签时优先 m4a，缺省 auto）
 * @returns 排序后的纯音频流列表
 */
export const pickAudioFormats = (
  formats: readonly InnerTubeAdaptiveFormat[] | undefined,
  level: YTMQualityLevel = "hq",
  preferContainer: YTMPreferContainer = "auto",
): SelectedAudioStream[] => {
  if (!formats?.length) return [];

  const cap = TARGET_BITRATE_CAP[level] ?? Number.POSITIVE_INFINITY;
  const eligible: ParsedAudioFormat[] = [];
  const overflow: ParsedAudioFormat[] = [];

  for (const raw of formats) {
    const candidate = parseCandidate(raw);
    if (!candidate) continue;
    if (candidate.bitrate <= cap) eligible.push(candidate);
    else overflow.push(candidate);
  }

  const compareContainer = (a: ParsedAudioFormat, b: ParsedAudioFormat): number => {
    if (preferContainer !== "m4a") return 0;
    const aPreferred = a.ext === "m4a" ? 1 : 0;
    const bPreferred = b.ext === "m4a" ? 1 : 0;
    return bPreferred - aPreferred;
  };

  eligible.sort((a, b) => compareContainer(a, b) || b.score - a.score);
  overflow.sort((a, b) => compareContainer(a, b) || a.bitrate - b.bitrate || b.score - a.score);

  return [...eligible, ...overflow].map(
    ({
      itag,
      url,
      mimeType,
      bitrate,
      contentLength,
      audioSampleRate,
      audioChannels,
      codec,
      ext,
    }) => ({
      itag,
      url,
      mimeType,
      bitrate,
      contentLength,
      audioSampleRate,
      audioChannels,
      codec,
      ext,
    }),
  );
};

/**
 * 从 InnerTube adaptiveFormats 中按目标音质挑选最佳纯音频直链
 * @param formats - InnerTube 返回的流列表
 * @param level - 请求的音质档位
 * @param preferContainer - 容器偏好
 * @returns 选中的纯音频流信息，无受信任直链时返回 null
 */
export const pickBestAudioFormat = (
  formats: readonly InnerTubeAdaptiveFormat[] | undefined,
  level: YTMQualityLevel = "hq",
  preferContainer: YTMPreferContainer = "auto",
): SelectedAudioStream | null => pickAudioFormats(formats, level, preferContainer)[0] ?? null;
