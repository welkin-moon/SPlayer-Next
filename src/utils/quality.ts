import { normalizeYTMusicQuality } from "@shared/utils/ytmusicTrack";
import type { AudioQuality, Track, TrackSource } from "@shared/types/player";
import type { OnlineQualityLevel, PluginQuality } from "@shared/types/plugin";
import { formatFileSize } from "@/utils/format";

/** 音质等级 */
export type QualityLevel = OnlineQualityLevel;

/** 单档音质元数据定义 */
interface QualityTierDefinition {
  level: QualityLevel;
  shortLabel: string;
  fullLabel: string;
  neteaseLevel: string;
  /** 缺少解码参数时的参考属性，用于按 无损优先 → 位深(bit) → 采样率(kHz) → 声道数 排序与展示 */
  defaultLossless: boolean;
  defaultBitDepth: number;
  defaultSampleRate: number;
  defaultChannels: number;
}

/** 所有在线音质档位的单一定义源（按无损优先 → 位深 bit → 采样率 kHz → 声道数 从低到高排序） */
const QUALITY_TIER_DEFINITIONS: readonly QualityTierDefinition[] = [
  {
    level: "lq",
    shortLabel: "LQ",
    fullLabel: "Low Quality",
    neteaseLevel: "standard",
    defaultLossless: false,
    defaultBitDepth: 16,
    defaultSampleRate: 44100,
    defaultChannels: 2,
  },
  {
    level: "sq",
    shortLabel: "SQ",
    fullLabel: "Standard Quality",
    neteaseLevel: "higher",
    defaultLossless: false,
    defaultBitDepth: 16,
    defaultSampleRate: 44100,
    defaultChannels: 2,
  },
  {
    level: "hq",
    shortLabel: "HQ",
    fullLabel: "High Quality",
    neteaseLevel: "exhigh",
    defaultLossless: false,
    defaultBitDepth: 16,
    defaultSampleRate: 44100,
    defaultChannels: 2,
  },
  {
    level: "vivid",
    shortLabel: "Vivid",
    fullLabel: "Vivid",
    neteaseLevel: "vivid",
    defaultLossless: false,
    defaultBitDepth: 16,
    defaultSampleRate: 48000,
    defaultChannels: 2,
  },
  {
    level: "lossless",
    shortLabel: "Lossless",
    fullLabel: "Lossless",
    neteaseLevel: "lossless",
    defaultLossless: true,
    defaultBitDepth: 16,
    defaultSampleRate: 44100,
    defaultChannels: 2,
  },
  {
    level: "jyeffect",
    shortLabel: "Spatial",
    fullLabel: "HD Surround",
    neteaseLevel: "jyeffect",
    defaultLossless: true,
    defaultBitDepth: 16,
    defaultSampleRate: 48000,
    defaultChannels: 2,
  },
  {
    level: "sky",
    shortLabel: "Sky",
    fullLabel: "Immersive Surround",
    neteaseLevel: "sky",
    defaultLossless: true,
    defaultBitDepth: 16,
    defaultSampleRate: 48000,
    defaultChannels: 6,
  },
  {
    level: "hi-res",
    shortLabel: "Hi-Res",
    fullLabel: "Hi-Res",
    neteaseLevel: "hires",
    defaultLossless: true,
    defaultBitDepth: 24,
    defaultSampleRate: 96000,
    defaultChannels: 2,
  },
  {
    level: "jymaster",
    shortLabel: "Master",
    fullLabel: "Master",
    neteaseLevel: "jymaster",
    defaultLossless: true,
    defaultBitDepth: 24,
    defaultSampleRate: 192000,
    defaultChannels: 2,
  },
];

const QUALITY_TIER_BY_LEVEL = new Map<QualityLevel, QualityTierDefinition>(
  QUALITY_TIER_DEFINITIONS.map((item) => [item.level, item]),
);

const QUALITY_TIER_RANK_MAP = new Map<QualityLevel, number>(
  QUALITY_TIER_DEFINITIONS.map((item, index) => [item.level, index + 1]),
);

/** 在线音质档位（从低到高） */
export const ONLINE_QUALITY_LEVELS: readonly QualityLevel[] = QUALITY_TIER_DEFINITIONS.map(
  (item) => item.level,
);

/** 在线音质档位（从高到低，适用于下载等场景） */
export const QUALITY_LEVELS_DESC: readonly QualityLevel[] = [...ONLINE_QUALITY_LEVELS].reverse();

/** 插件及非网易云在线平台通用的 5 档音质（从低到高） */
export const PLUGIN_QUALITY_ORDER: readonly PluginQuality[] = [
  "lq",
  "sq",
  "hq",
  "lossless",
  "hi-res",
];

/** 通用 5 档音质（从高到低） */
const PLUGIN_QUALITY_ORDER_DESC: readonly PluginQuality[] = [...PLUGIN_QUALITY_ORDER].reverse();

/** 无损编解码器 */
const LOSSLESS_CODECS = new Set([
  "flac",
  "alac",
  "ape",
  "wav",
  "aiff",
  "wavpack",
  "wv",
  "tta",
  "tak",
  "mlp",
  "truehd",
  "dsf",
  "dff",
]);

/** 无损及高阶母带/环绕音质档位（仅在无解码器信息时兜底） */
const LOSSLESS_LEVELS = new Set<QualityLevel>([
  "lossless",
  "hi-res",
  "jyeffect",
  "sky",
  "jymaster",
]);

/** 项目音质档位 → 网易云官方 song/url v1 的 level 参数 */
export const NETEASE_LEVEL = Object.fromEntries(
  QUALITY_TIER_DEFINITIONS.map((item) => [item.level, item.neteaseLevel]),
) as Record<QualityLevel, string>;

/** 网易云官方 song/url v1 level 字段 → 项目音质档位 */
const NETEASE_LEVEL_MAP = new Map<string, QualityLevel>(
  QUALITY_TIER_DEFINITIONS.map((item) => [item.neteaseLevel, item.level]),
);

/** 将历史音质设置升级为当前枚举，保持用户选择的 Master 档位。 */
const LEGACY_LEVEL_ALIASES = new Map<string, QualityLevel>([
  ["master", "jymaster"],
  ["hires", "hi-res"],
  ["hi_res", "hi-res"],
  ["standard", "lq"],
  ["higher", "sq"],
  ["exhigh", "hq"],
]);

export const normalizePersistedQualityLevel = (raw: unknown): QualityLevel => {
  if (typeof raw !== "string") return "hq";
  const key = raw.trim().toLowerCase();
  if (ONLINE_QUALITY_LEVELS.includes(key as QualityLevel)) return key as QualityLevel;
  return LEGACY_LEVEL_ALIASES.get(key) ?? "hq";
};

/** 等级短码文案 */
export const QUALITY_LABELS = Object.fromEntries(
  QUALITY_TIER_DEFINITIONS.map((item) => [item.level, item.shortLabel]),
) as Record<QualityLevel, string>;

/** 等级完整文案 */
const QUALITY_FULL_LABELS = Object.fromEntries(
  QUALITY_TIER_DEFINITIONS.map((item) => [item.level, item.fullLabel]),
) as Record<QualityLevel, string>;

/**
 * 将网易云接口返回的 level 字符串转换为项目音质档位
 * @param rawLevel - 网易云接口返回的 level 字段
 * @returns 对应的项目音质档位，未识别时返回 undefined
 */
export const mapNeteaseLevelToQuality = (rawLevel: unknown): QualityLevel | undefined => {
  if (typeof rawLevel !== "string") return undefined;
  return NETEASE_LEVEL_MAP.get(rawLevel.toLowerCase());
};

/**
 * 歌曲标签显示目录中已知的最高档位，而不是当前选中的播放档位。
 * 仅通过 song/url 验证或者已实际播放的母带可以标为 Master；
 * 其他档位使用目录格式/体积元数据，不推测未提供的规格与账号权限。
 */
export const getHighestKnownQualityLevel = (
  track: Track | null | undefined,
): QualityLevel | undefined => {
  if (!track) return undefined;
  const played = track.quality ? getQualityLevel(track.quality) : undefined;
  if (track.source === "netease" && (track.availableMaster || played === "jymaster")) {
    return "jymaster";
  }
  return (
    getAvailableQualityLevels(track.source, "desc").find(
      (level) =>
        level !== "jymaster" &&
        (played === level ||
          (track.qualitySizes?.[level] ?? 0) > 0 ||
          track.qualitySpecs?.[level] !== undefined),
    ) ?? played
  );
};

export const getHighestKnownQualityLabel = (
  track: Track | null | undefined,
): string | undefined => {
  if (!track) return undefined;
  const level = getHighestKnownQualityLevel(track);
  if (!level) return undefined;
  const playedMatches =
    track.quality && hasKnownQualityInfo(track.quality) && getQualityLevel(track.quality) === level;
  const catalogSpec = track.qualitySpecs?.[level];
  const mergedSpec = playedMatches
    ? getLoadedAudioQuality(catalogSpec, track.quality)
    : catalogSpec;
  return formatQualitySpecTag(mergedSpec, level);
};

/**
 * 判断编解码器是否为无损格式（兼容 FFmpeg 的 pcm_* / dsd_* 编解码器名）
 * @param codec - 编解码器名称
 * @returns 是否为无损格式
 */
export const isLosslessCodec = (codec: string): boolean => {
  const normalized = codec.trim().toLowerCase();
  if (!normalized) return false;
  return (
    LOSSLESS_CODECS.has(normalized) ||
    normalized === "pcm" ||
    normalized.startsWith("pcm_") ||
    normalized === "dsd" ||
    normalized.startsWith("dsd_")
  );
};

/**
 * 判断音质档位本身是否属于无损级别
 * @param level - 音质档位
 * @returns 是否为无损档位
 */
export const isLosslessQualityLevel = (level: QualityLevel | null | undefined): boolean =>
  !!level && LOSSLESS_LEVELS.has(level);

/**
 * 判断音质对象是否具备可识别的真实档位或编码信息
 * @param quality - 音质信息
 * @returns 是否有可用于推导档位的有效信息
 */
export const hasKnownQualityInfo = (quality: AudioQuality | undefined): boolean =>
  Boolean(quality && (quality.level || (quality.codec && quality.codec !== "unknown")));

/** 获取音质档位在统一排序表中的权重（1 起，未知返回 0） */
export const getQualityTierRank = (level: QualityLevel | null | undefined): number =>
  level ? (QUALITY_TIER_RANK_MAP.get(level) ?? 0) : 0;

/** 可用于质量比较的音频规格 */
export interface QualityComparableSpec {
  level?: QualityLevel;
  codec?: string;
  bitsPerSample?: number;
  sampleRate?: number;
  channels?: number;
  bitRate?: number;
}

/** 获取档位的默认参考规格，用于回退候选比较 */
export const getTierReferenceSpec = (level: QualityLevel): QualityComparableSpec => {
  const def = QUALITY_TIER_BY_LEVEL.get(level);
  return {
    level,
    bitsPerSample: def?.defaultBitDepth ?? 16,
    sampleRate: def?.defaultSampleRate ?? 44100,
    channels: def?.defaultChannels ?? 2,
  };
};

/**
 * 格式化紧凑采样率（kHz），整数去小数位（如 192000 -> "192"，44100 -> "44.1"）
 * @param sampleRateHz - 采样率（Hz）
 */
export const formatCompactKHz = (sampleRateHz: number): string => {
  const khz = Math.round(sampleRateHz / 100) / 10;
  return Number.isInteger(khz) ? String(khz) : khz.toFixed(1);
};

/**
 * 将声道数格式化为标准声道布局（如 2 -> "2.0"，6 -> "5.1"，8 -> "7.1"）
 * @param channels - 声道数量
 */
export const formatChannelLayout = (channels: number): string => {
  switch (channels) {
    case 1:
      return "1.0";
    case 2:
      return "2.0";
    case 3:
      return "2.1";
    case 4:
      return "4.0";
    case 5:
      return "5.0";
    case 6:
      return "5.1";
    case 7:
      return "6.1";
    case 8:
      return "7.1";
    default:
      return `${channels}.0`;
  }
};

/**
 * 格式化紧凑音质标签：无损音频直接输出 `bit-kHz-声道`（如 `24-192-5.1`、`24-96-2.0`、`16-44.1-2.0`），
 * 有损音频保留清晰档位短标（多声道有损附带声道布局）
 * @param quality - 已解码或目录音频规格
 * @param level - 可选显式档位
 */
export const formatQualitySpecTag = (
  quality: PlaybackAudioQuality | undefined,
  level?: QualityLevel | null,
): string | undefined => {
  const effectiveLevel =
    level ?? (hasKnownQualityInfo(quality) ? getQualityLevel(quality) : undefined);
  const hasCodec = Boolean(quality?.codec && quality.codec !== "unknown");
  const lossless = hasCodec
    ? isLosslessCodec(quality!.codec)
    : isLosslessQualityLevel(effectiveLevel);

  if (lossless) {
    const tierDef = effectiveLevel ? QUALITY_TIER_BY_LEVEL.get(effectiveLevel) : undefined;
    const bits =
      quality?.bitsPerSample && quality.bitsPerSample > 0
        ? quality.bitsPerSample
        : (tierDef?.defaultBitDepth ?? 0);
    const sr =
      quality?.sampleRate && quality.sampleRate > 0
        ? quality.sampleRate
        : (tierDef?.defaultSampleRate ?? 0);
    const ch =
      quality?.channels && quality.channels > 0
        ? quality.channels
        : (tierDef?.defaultChannels ?? 2);
    if (bits > 0 && sr > 0 && ch > 0) {
      return `${bits}-${formatCompactKHz(sr)}-${formatChannelLayout(ch)}`;
    }
  }

  if (!effectiveLevel) return undefined;
  const label = QUALITY_LABELS[effectiveLevel];
  if (quality?.channels && quality.channels > 2) {
    return `${label}-${formatChannelLayout(quality.channels)}`;
  }
  return label;
};

/**
 * 计算用于排序的 6 元组：[无损标记, 位深(bit), 采样率(Hz), 声道数, 档位权重, 码率(bps)]
 * 严格遵循：无损优先 → 位深(bit)高优先 → 同位深采样率(kHz)高优先 → 同位深同采样率声道多优先 → 档位权重 → 码率
 */
const getQualitySortTuple = (
  spec: QualityComparableSpec | undefined,
): readonly [number, number, number, number, number, number] => {
  if (!spec) return [0, 0, 0, 0, 0, 0];
  const hasCodec = Boolean(spec.codec && spec.codec !== "unknown");
  const resolvedLevel =
    spec.level ??
    (hasCodec
      ? getQualityLevel({
          codec: spec.codec!,
          sampleRate: spec.sampleRate ?? 0,
          bitsPerSample: spec.bitsPerSample ?? 0,
          bitRate: spec.bitRate ?? 0,
          channels: spec.channels ?? 0,
        })
      : undefined);
  const tierDef = resolvedLevel ? QUALITY_TIER_BY_LEVEL.get(resolvedLevel) : undefined;
  const lossless = hasCodec
    ? isLosslessCodec(spec.codec!)
      ? 1
      : 0
    : tierDef?.defaultLossless
      ? 1
      : 0;
  const bitDepth =
    spec.bitsPerSample && spec.bitsPerSample > 0
      ? spec.bitsPerSample
      : (tierDef?.defaultBitDepth ?? 0);
  const sampleRate =
    spec.sampleRate && spec.sampleRate > 0
      ? spec.sampleRate
      : (tierDef?.defaultSampleRate ?? 0);
  const channels =
    spec.channels && spec.channels > 0 ? spec.channels : (tierDef?.defaultChannels ?? 0);
  const tierRank = resolvedLevel ? getQualityTierRank(resolvedLevel) : 0;
  const bitRate = spec.bitRate && spec.bitRate > 0 ? spec.bitRate : 0;
  return [lossless, bitDepth, sampleRate, channels, tierRank, bitRate];
};

/**
 * 比较两个音频规格的客观音质高低（正数表示 a 更优，负数表示 b 更优，0 表示相当）
 * 优先级：无损优先 → 位深(bit)高优先 → 同位深采样率(kHz)高优先 → 声道数多优先 → 档位权重 → 码率
 */
export const compareQualitySpecs = (
  a: QualityComparableSpec | undefined,
  b: QualityComparableSpec | undefined,
): number => {
  const ta = getQualitySortTuple(a);
  const tb = getQualitySortTuple(b);
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] !== tb[i]) return ta[i] - tb[i];
  }
  return 0;
};

/**
 * 将在线音质档位映射为通用 5 档音质（适用于插件及非网易云平台）
 * @param level - 在线音质档位
 * @returns 兼容的 5 档音质
 */
export const toPluginQuality = (level: QualityLevel): PluginQuality => {
  if (
    level === "jymaster" ||
    level === "vivid" ||
    level === "sky" ||
    level === "jyeffect" ||
    level === "hi-res"
  ) {
    return "hi-res";
  }
  return level;
};

/**
 * 按音源能力返回可选音质档位列表；非网易云来源不暴露网易云专属高阶档位
 * @param source - 曲目来源；省略时返回全局完整档位
 * @param order - 排序方向，默认升序（asc）
 * @returns 该来源支持的音质档位序列
 */
export const getAvailableQualityLevels = (
  source?: TrackSource,
  order: "asc" | "desc" = "asc",
): readonly QualityLevel[] => {
  if (source === "ytmusic") return order === "desc" ? ["hq", "sq", "lq"] : ["lq", "sq", "hq"];
  const isNeteaseOrGlobal = !source || source === "netease";
  if (isNeteaseOrGlobal) {
    return order === "desc" ? QUALITY_LEVELS_DESC : ONLINE_QUALITY_LEVELS;
  }
  const levels = order === "desc" ? PLUGIN_QUALITY_ORDER_DESC : PLUGIN_QUALITY_ORDER;
  return source === "kugou" ? levels.filter((level) => level !== "sq") : levels;
};

/**
 * 按曲目已知的可用性生成菜单档位，保留目录未给出结论的档位
 * @param track - 当前曲目
 * @param order - 排序方向
 * @param loadedLevel - 当前已加载的音质档位
 * @returns 曲目菜单使用的档位序列
 */
export const getTrackQualityLevels = (
  track: Track | null | undefined,
  order: "asc" | "desc" = "asc",
  loadedLevel?: QualityLevel | null,
): readonly QualityLevel[] => {
  if (!track) return [];
  const levels = getAvailableQualityLevels(track.source, order);
  if (track.source === "ytmusic") return levels;
  return levels.filter((level) => {
    if (level === "jyeffect" || level === "sky" || level === "vivid") return false;
    if (level === loadedLevel || track.qualitySpecs?.[level]) return true;
    if (level === "jymaster" && track.availableMaster !== undefined) return track.availableMaster;
    return track.qualitySizes?.[level] !== 0;
  });
};

/**
 * 计算全局音质偏好在指定音源下的生效选中档位
 * @param level - 全局音质偏好
 * @param source - 当前曲目来源
 * @returns 当前来源可选列表中的生效档位
 */
export const getEffectiveQualityLevel = (
  level: QualityLevel,
  source?: TrackSource,
): QualityLevel => {
  const normalized = normalizePersistedQualityLevel(level);
  if (source === "ytmusic") return normalizeYTMusicQuality(normalized);
  if (source === "kugou" && normalized === "sq") return "lq";
  return !source || source === "netease" ? normalized : toPluginQuality(normalized);
};

/**
 * 判断音质等级；优先采用已知档位，信息不全时回落到 LQ
 * @param quality - AudioQuality；undefined / 无 codec 时按最低档处理
 * @returns 音质等级
 */
export const getQualityLevel = (quality: AudioQuality | undefined): QualityLevel => {
  if (quality?.level) return quality.level;
  if (!quality || !quality.codec || quality.codec === "unknown") return "lq";
  const isLossless = isLosslessCodec(quality.codec);
  if (isLossless) {
    if (
      (quality.bitsPerSample >= 24 && (quality.sampleRate >= 48000 || quality.sampleRate === 0)) ||
      quality.sampleRate >= 96000
    ) {
      return "hi-res";
    }
    return "lossless";
  }
  const kbps = quality.bitRate / 1000;
  if (kbps >= 300) return "hq";
  if (kbps >= 180) return "sq";
  return "lq";
};

/**
 * 取音质展示标签；无损输出 `bit-kHz-声道`（如 `24-192-5.1`），有损输出档位短码，缺少信息时回落 LQ
 * @param quality - 音质信息；缺少信息时使用默认 LQ
 * @param level - 可选显式档位
 * @returns 展示标签
 */
export const getQualityLabel = (
  quality: PlaybackAudioQuality | undefined,
  level?: QualityLevel | null,
): string => formatQualitySpecTag(quality, level) ?? QUALITY_LABELS.lq;

/** 音源提供的解码信息，可带有实际容器 */
export type PlaybackAudioQuality = AudioQuality & { container?: string };

/**
 * 合并同一次加载上报的曲目及解码规格，使用已知值补齐缺失字段
 * @param trackQuality - 已加载曲目的音质字段
 * @param detailQuality - 播放器返回的解码规格
 * @returns 当前音源的音质信息
 */
export const getLoadedAudioQuality = (
  trackQuality: PlaybackAudioQuality | undefined,
  detailQuality: PlaybackAudioQuality | undefined,
): PlaybackAudioQuality | undefined => {
  if (!detailQuality || !trackQuality) return detailQuality ?? trackQuality;
  return {
    level: trackQuality.level ?? detailQuality.level,
    codec:
      detailQuality.codec && detailQuality.codec !== "unknown"
        ? detailQuality.codec
        : trackQuality.codec,
    container: detailQuality.container || trackQuality.container,
    sampleRate: detailQuality.sampleRate || trackQuality.sampleRate,
    channels: detailQuality.channels || trackQuality.channels,
    bitsPerSample: detailQuality.bitsPerSample || trackQuality.bitsPerSample,
    bitRate: detailQuality.bitRate > 0 ? detailQuality.bitRate : trackQuality.bitRate,
  };
};

/**
 * 格式化已加载音源的徽标：YTM 显示实际编码/容器；其他来源无损显示 `bit-kHz-声道`（如 `24-192-5.1`），有损显示档位短码
 * @param source - 曲目来源
 * @param quality - 已加载音源的解码信息
 * @param level - 已加载音源的实际档位
 * @returns 可显示的短标签，信息不足时返回 undefined
 */
export const getPlaybackQualityLabel = (
  source: TrackSource | undefined,
  quality: PlaybackAudioQuality | undefined,
  level: QualityLevel | null,
): string | undefined => {
  if (source === "ytmusic") {
    const fields = getAudioQualityFields(quality, (key) => key);
    return fields.find(({ key }) => key === "codec" || key === "container")?.value;
  }
  if (!level && !hasKnownQualityInfo(quality)) return undefined;
  return formatQualitySpecTag(quality, level);
};

/**
 * 取音质等级完整文案
 * @param quality - 音质信息；缺少信息时使用默认 Low Quality
 * @returns 完整文案
 */
export const getQualityFullLabel = (quality: AudioQuality | undefined): string =>
  QUALITY_FULL_LABELS[getQualityLevel(quality)];

/**
 * 是否为无损音频；有实际编解码器信息时以编码格式为准，避免有损环绕流误标无损
 * @param quality - 音质信息
 * @returns 是否属于无损格式
 */
export const isLosslessQuality = (quality: AudioQuality | undefined): boolean => {
  if (!quality) return false;
  if (quality.codec && quality.codec !== "unknown") {
    return isLosslessCodec(quality.codec);
  }
  return LOSSLESS_LEVELS.has(getQualityLevel(quality));
};

/**
 * 格式化采样率显示文本
 * @param sampleRateHz - 采样率（Hz）
 * @returns 格式化后的采样率文本，缺省返回 "--"
 */
export const formatSampleRate = (sampleRateHz?: number): string => {
  if (!sampleRateHz || sampleRateHz <= 0) return "--";
  return `${(sampleRateHz / 1000).toFixed(1)} kHz`;
};

/**
 * 格式化位深显示文本
 * @param bits - 位深（bit）
 * @returns 格式化后的位深文本，缺省返回 "--"
 */
export const formatBitDepth = (bits?: number): string => {
  if (!bits || bits <= 0) return "--";
  return `${bits} bit`;
};

/**
 * 格式化比特率显示文本（统一按 bps 转为 kbps）
 * @param rawBitRateBps - 比特率（bps）
 * @returns 格式化后的比特率文本，缺省返回 "--"
 */
export const formatBitRate = (rawBitRateBps?: number): string => {
  if (!rawBitRateBps || rawBitRateBps <= 0) return "--";
  const bitRateKbps = Math.max(1, Math.round(rawBitRateBps / 1000));
  return `${bitRateKbps} kbps`;
};

/**
 * 格式化声道数显示文本
 * @param channelCount - 声道数量
 * @param t - i18n 翻译函数
 * @returns 本地化声道文本，缺省返回 "--"
 */
export const formatChannels = (
  channelCount: number | undefined,
  t: (key: string) => string,
): string => {
  if (!channelCount || channelCount <= 0) return "--";
  if (channelCount === 1) return `${t("quality.mono")} · 1`;
  if (channelCount === 2) return `${t("quality.stereo")} · 2`;
  return `${t("quality.multiChannel")} · ${channelCount}`;
};

/**
 * 提取真实可用的音频规格，忽略未上报的参数
 * @param quality - 曲目目录规格或已解码的音质信息
 * @param t - 翻译函数，用于显示声道
 * @returns 字段名及格式化后的值
 */
export const getAudioQualityFields = (
  quality: PlaybackAudioQuality | undefined,
  t: (key: string) => string,
) => {
  if (!quality) return [];
  const codec = quality.codec?.trim().toUpperCase();
  const container = quality.container?.trim().toUpperCase();
  return [
    { key: "codec", value: codec && codec !== "UNKNOWN" ? codec : "--" },
    { key: "container", value: container && container !== "UNKNOWN" ? container : "--" },
    { key: "sampleRate", value: formatSampleRate(quality.sampleRate) },
    { key: "bitDepth", value: formatBitDepth(quality.bitsPerSample) },
    { key: "bitRate", value: formatBitRate(quality.bitRate) },
    { key: "channels", value: formatChannels(quality.channels, t) },
  ].filter(({ value }) => value !== "--");
};

/** 同一档位可同时具备的播放与文件状态 */
export type QualityBadge = "playing" | "downloaded" | "cached";

/**
 * 生成该档位的菜单规格和徽标，选流偏好不绑定到实际文件
 * @param track - 菜单曲目
 * @param level - 菜单档位
 * @param loaded - 当前实际加载的档位及解码信息
 * @param files - 已验证的下载和缓存档位
 * @param t - 翻译函数
 * @returns 菜单项的规格、体积和状态
 */
export const getQualityMenuRow = (
  track: Track,
  level: QualityLevel,
  loaded: { level: QualityLevel | null; quality?: PlaybackAudioQuality },
  files: { downloaded: ReadonlySet<QualityLevel>; cached: ReadonlySet<QualityLevel> },
  t: (key: string) => string,
) => {
  const badges: QualityBadge[] = [];
  if (track.source === "ytmusic") return { badges };
  const playing = loaded.level === level;
  if (playing) badges.push("playing");
  if (files.downloaded.has(level)) badges.push("downloaded");
  if (files.cached.has(level)) badges.push("cached");
  const spec = playing ? loaded.quality : track.qualitySpecs?.[level];
  return {
    badges,
    details: getAudioQualityFields(spec, t)
      .map(({ value }) => value)
      .join(" · "),
    hint: formatQualitySizeHint(track, level),
  };
};

/**
 * 获取指定音质档位的格式化文件大小提示（取自曲目目录 metadata）
 * @param track - 曲目对象
 * @param level - 目标音质档位
 * @returns 格式化后的体积字符串；未知时返回 undefined
 */
export const formatQualitySizeHint = (
  track: Track | null | undefined,
  level: QualityLevel,
): string | undefined => {
  const size = track?.qualitySizes?.[level];
  return size && size > 0 ? formatFileSize(size) : undefined;
};

/**
 * 获取曲目当前生效音源的精确文件大小（字节），不回退目录估算值
 * @param track - 曲目对象
 * @returns 文件大小（字节）；未知时返回 undefined
 */
export const getTrackFileSize = (track: Track | null | undefined): number | undefined => {
  if (!track) return undefined;
  return track.fileSize && track.fileSize > 0 ? track.fileSize : undefined;
};
