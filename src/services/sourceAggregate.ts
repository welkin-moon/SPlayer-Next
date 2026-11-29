import type { AudioQuality, Track } from "@shared/types/player";
import {
  searchAggregateSongs,
  type AggregateSearchDeps,
  type AggregateSourceStatus,
  type SearchablePluginSource,
} from "@/apis/search/aggregate";
import { getTrackSourceKey, getTrackSourceLabel, getTrackUniqueKey } from "@/utils/trackIdentity";
import { getQualityLevel } from "@/utils/quality";

/** 候选音源匹配等级 */
export type CandidateMatchLevel = "exact" | "high" | "medium" | "low";

/** 曲目版本标签类型 */
type VersionTag =
  "live" | "remix" | "instrumental" | "a_cappella" | "acoustic" | "cover" | "sped_up" | "slowed";

/** 跨平台聚合音源候选条目 */
export interface SourceCandidate {
  /** 唯一键（来源 + 歌曲 ID） */
  key: string;
  /** 候选曲目 */
  track: Track;
  /** 来源筛选键 */
  sourceKey: string;
  /** 来源展示标签 */
  sourceLabel: string;
  /** 综合匹配分（0 ~ 100） */
  score: number;
  /** 匹配等级 */
  matchLevel: CandidateMatchLevel;
  /** 是否与目标曲目为同一来源同一首 */
  isCurrent: boolean;
}

/** 聚合音源查询结果 */
export interface SourceAggregateResult {
  /** 按匹配度排序的候选列表 */
  candidates: SourceCandidate[];
  /** 各来源查询状态 */
  sources: AggregateSourceStatus[];
  /** 实际使用的检索关键词 */
  query: string;
}

/** 聚合音源查询选项 */
export interface FindTrackSourcesOptions {
  /** 自定义检索词，缺省时自动根据曲目标题与歌手拼接 */
  keyword?: string;
  /** 每个来源拉取的候选数，默认 8 */
  limitPerSource?: number;
  /** 参与搜索的插件来源 */
  pluginSources?: readonly SearchablePluginSource[];
  /** 取消信号 */
  signal?: AbortSignal;
  /** 依赖覆写（供单测使用） */
  deps?: AggregateSearchDeps;
}

/** 分类型版本关键词（运行于 NFKC 小写归一化文本上，保证全角与细粒度版本准确区分） */
const VERSION_TAG_PATTERNS: readonly { tag: VersionTag; patterns: readonly RegExp[] }[] = [
  { tag: "live", patterns: [/\blive\b/, /(现场版?|直播版?|演唱会)/] },
  { tag: "remix", patterns: [/\b(remix|dj|mashup)\b/, /(混音|电音版)/] },
  {
    tag: "instrumental",
    patterns: [/\b(instrumental|karaoke|off\s*vocal)\b/, /(伴奏|纯音乐|消音)/],
  },
  { tag: "a_cappella", patterns: [/\b(acappella|a\s*cappella)\b/, /(阿卡贝拉|无伴奏|清唱)/] },
  { tag: "acoustic", patterns: [/\b(acoustic|unplugged)\b/, /(不插电|木吉他版?)/] },
  { tag: "cover", patterns: [/\bcover\b/, /(翻唱)/] },
  { tag: "sped_up", patterns: [/\b(sped\s*up|nightcore)\b/, /(加速版?|升调|倍速)/] },
  { tag: "slowed", patterns: [/\bslowed\b/, /(降速版?|降调|慢放)/] },
];

/** 音质档位排序权重（兼容扩展高阶音质标识） */
const QUALITY_TIER_RANK: Record<string, number> = {
  jymaster: 9,
  vivid: 8,
  sky: 7,
  jyeffect: 6,
  "hi-res": 5,
  lossless: 4,
  hq: 3,
  sq: 2,
  lq: 1,
};

/**
 * 归一化文本用于相似度比较（NFKC、小写、去标点与多余空白）
 * @param value - 原始文本
 * @returns 归一化后的字符串
 */
export const normalizeMatchText = (value: string): string =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * 移除标题括号内的附加说明，提取核心标题
 * @param value - 原始标题
 * @returns 去除括号内容后的归一化标题
 */
const stripBracketedText = (value: string): string =>
  normalizeMatchText(value.replace(/[(（[【{][^()（）[\]【】{}]*[)）\]】}]/g, " "));

/**
 * 计算两段归一化文本的字符二元组 Dice 相似度（0 ~ 1）
 * @param a - 文本 A
 * @param b - 文本 B
 * @returns 相似度分值
 */
const diceSimilarity = (a: string, b: string): number => {
  const s1 = a.replace(/\s+/g, "");
  const s2 = b.replace(/\s+/g, "");
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) {
    return s1.includes(s2) || s2.includes(s1) ? 0.8 : 0;
  }
  const bigrams = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams.set(bg, (bigrams.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams.get(bg) ?? 0;
    if (count > 0) {
      overlap++;
      bigrams.set(bg, count - 1);
    }
  }
  return (2 * overlap) / (s1.length - 1 + (s2.length - 1));
};

/**
 * 计算标题相似度（0 ~ 1）
 * @param targetTitle - 目标标题
 * @param candidateTitle - 候选标题
 * @returns 标题相似度
 */
const scoreTitle = (targetTitle: string, candidateTitle: string): number => {
  const normA = normalizeMatchText(targetTitle);
  const normB = normalizeMatchText(candidateTitle);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  const coreA = stripBracketedText(targetTitle);
  const coreB = stripBracketedText(candidateTitle);
  if (coreA && coreA === coreB) return 0.94;

  const compactA = normA.replace(/\s+/g, "");
  const compactB = normB.replace(/\s+/g, "");
  if (compactA.includes(compactB) || compactB.includes(compactA)) {
    const ratio =
      Math.min(compactA.length, compactB.length) / Math.max(compactA.length, compactB.length);
    return Math.max(0.75, 0.72 + ratio * 0.23);
  }

  return Math.max(
    diceSimilarity(normA, normB),
    coreA && coreB ? diceSimilarity(coreA, coreB) * 0.95 : 0,
  );
};

/**
 * 提取归一化歌手集合
 * @param track - 曲目对象
 * @returns 归一化歌手名称数组
 */
const extractNormalizedArtists = (track: Track): string[] => {
  const parts: string[] = [];
  for (const artist of track.artists ?? []) {
    for (const token of artist.name.split(/[/、,&]/)) {
      const normalized = normalizeMatchText(token);
      if (normalized) parts.push(normalized);
    }
  }
  return Array.from(new Set(parts));
};

/**
 * 计算歌手相似度（0 ~ 1）
 * @param target - 目标曲目
 * @param candidate - 候选曲目
 * @returns 歌手相似度
 */
const scoreArtists = (target: Track, candidate: Track): number => {
  const a = extractNormalizedArtists(target);
  const b = extractNormalizedArtists(candidate);
  if (a.length === 0 || b.length === 0) return 0.5;

  let matched = 0;
  for (const nameA of a) {
    let best = 0;
    for (const nameB of b) {
      if (nameA === nameB) {
        best = 1;
        break;
      }
      if (nameA.includes(nameB) || nameB.includes(nameA)) {
        best = Math.max(best, 0.85);
      } else {
        best = Math.max(best, diceSimilarity(nameA, nameB));
      }
    }
    matched += best;
  }

  const recall = matched / a.length;
  const joinedA = a.join(" ");
  const joinedB = b.join(" ");
  return Math.max(recall, diceSimilarity(joinedA, joinedB));
};

/**
 * 计算时长相似度（0 ~ 1）
 * @param targetMs - 目标时长（毫秒）
 * @param candidateMs - 候选时长（毫秒）
 * @returns 时长相似度
 */
const scoreDuration = (targetMs: number, candidateMs: number): number => {
  if (!targetMs || !candidateMs) return 0.5;
  const diff = Math.abs(targetMs - candidateMs);
  if (diff <= 2000) return 1;
  if (diff <= 5000) return 0.85;
  if (diff <= 10000) return 0.6;
  if (diff <= 20000) return 0.3;
  return 0;
};

/**
 * 在 NFKC 归一化后的标题与副标题中提取版本标签集合
 * @param track - 曲目对象
 * @returns 版本标签集合
 */
const extractVersionTags = (track: Track): Set<VersionTag> => {
  const text = normalizeMatchText(`${track.title} ${track.comment ?? ""}`);
  const tags = new Set<VersionTag>();
  for (const { tag, patterns } of VERSION_TAG_PATTERNS) {
    if (patterns.some((pattern) => pattern.test(text))) {
      tags.add(tag);
    }
  }
  return tags;
};

/**
 * 判断两个版本标签集合是否不同
 * @param a - 标签集合 A
 * @param b - 标签集合 B
 * @returns 是否存在版本不一致
 */
const areVersionTagsDifferent = (
  a: ReadonlySet<VersionTag>,
  b: ReadonlySet<VersionTag>,
): boolean => {
  if (a.size !== b.size) return true;
  for (const tag of a) {
    if (!b.has(tag)) return true;
  }
  return false;
};

/**
 * 对称比对目标与候选曲目的版本标签是否不一致（如 Live vs Remix、Acoustic vs 录音室版）
 * @param target - 目标曲目
 * @param candidate - 候选曲目
 * @returns 是否存在版本不一致
 */
export const hasVersionMismatch = (target: Track, candidate: Track): boolean =>
  areVersionTagsDifferent(extractVersionTags(target), extractVersionTags(candidate));

/**
 * 根据综合匹配分与版本一致性划分匹配等级
 * @param score - 0 ~ 100 的综合分
 * @param versionMismatch - 是否存在版本冲突，存在时最高只给 medium
 * @returns 匹配等级
 */
export const getCandidateMatchLevel = (
  score: number,
  versionMismatch = false,
): CandidateMatchLevel => {
  if (versionMismatch) {
    return score >= 50 ? "medium" : "low";
  }
  if (score >= 88) return "exact";
  if (score >= 70) return "high";
  if (score >= 50) return "medium";
  return "low";
};

/**
 * 内部评分实现，复用已计算的版本冲突标记避免重复提取标签
 * @param target - 目标曲目
 * @param candidate - 候选曲目
 * @param versionMismatch - 预先计算的版本冲突标记
 * @returns 四舍五入后的匹配分
 */
const scoreTrackCandidateInternal = (
  target: Track,
  candidate: Track,
  versionMismatch: boolean,
): number => {
  if (getTrackUniqueKey(target) === getTrackUniqueKey(candidate)) return 100;

  const titleScore = scoreTitle(target.title, candidate.title);
  const artistScore = scoreArtists(target, candidate);
  const durationScore = scoreDuration(target.duration, candidate.duration);

  let weighted = titleScore * 50 + artistScore * 30 + durationScore * 20;
  if (versionMismatch) {
    weighted -= 25;
  }
  return Math.max(0, Math.min(100, Math.round(weighted)));
};

/**
 * 计算候选曲目与目标曲目的综合匹配分（0 ~ 100）
 * @param target - 目标曲目
 * @param candidate - 候选曲目
 * @returns 四舍五入后的匹配分
 */
export const scoreTrackCandidate = (target: Track, candidate: Track): number =>
  scoreTrackCandidateInternal(target, candidate, hasVersionMismatch(target, candidate));

/**
 * 计算音质档位排序权重（优先显式档位与无损等级，避免缺省码率的高阶音源排在有损源之后）
 * @param quality - 音质信息
 * @returns 档位权重数值
 */
const getQualityRank = (quality: AudioQuality | undefined): number => {
  if (!quality) return 0;
  const explicitLevel = (quality as AudioQuality & { level?: string }).level;
  if (explicitLevel && Object.hasOwn(QUALITY_TIER_RANK, explicitLevel)) {
    return QUALITY_TIER_RANK[explicitLevel];
  }
  if (!quality.codec || quality.codec === "unknown") return 0;
  return QUALITY_TIER_RANK[getQualityLevel(quality)] ?? 0;
};

/**
 * 根据曲目生成默认跨平台搜索关键词
 * @param track - 目标曲目
 * @returns 搜索关键词
 */
export const buildTrackSearchQuery = (track: Track): string => {
  const title = track.title.trim();
  const primaryArtist = track.artists?.[0]?.name?.trim() ?? "";
  return primaryArtist ? `${title} ${primaryArtist}` : title;
};

/**
 * 并发检索目标曲目在所有平台与插件中的候选音源并按匹配度排序
 * @param track - 目标曲目
 * @param options - 检索配置
 * @returns 排序后的候选音源列表及各来源状态
 */
export const findTrackSources = async (
  track: Track,
  options: FindTrackSourcesOptions = {},
): Promise<SourceAggregateResult> => {
  const query = (options.keyword ?? buildTrackSearchQuery(track)).trim();
  const limitPerSource = options.limitPerSource ?? 8;

  if (!query || options.signal?.aborted) {
    return { candidates: [], sources: [], query };
  }

  const aggregated = await searchAggregateSongs(query, limitPerSource, {
    pluginSources: options.pluginSources,
    signal: options.signal,
    deps: options.deps,
  });

  if (options.signal?.aborted) {
    return { candidates: [], sources: [], query };
  }

  const targetKey = getTrackUniqueKey(track);
  const targetTags = extractVersionTags(track);
  const sourceLabelMap = new Map(aggregated.sources.map((src) => [src.key, src.label]));
  const candidates: SourceCandidate[] = aggregated.items.map((item) => {
    const key = getTrackUniqueKey(item);
    const sourceKey = getTrackSourceKey(item);
    const isCurrent = key === targetKey;
    const mismatch = !isCurrent && areVersionTagsDifferent(targetTags, extractVersionTags(item));
    const score = isCurrent ? 100 : scoreTrackCandidateInternal(track, item, mismatch);
    return {
      key,
      track: item,
      sourceKey,
      sourceLabel: sourceLabelMap.get(sourceKey) ?? getTrackSourceLabel(item),
      score,
      matchLevel: getCandidateMatchLevel(score, mismatch),
      isCurrent,
    };
  });

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    const tierDiff = getQualityRank(b.track.quality) - getQualityRank(a.track.quality);
    if (tierDiff !== 0) return tierDiff;
    const bitRateDiff = (b.track.quality?.bitRate ?? 0) - (a.track.quality?.bitRate ?? 0);
    if (bitRateDiff !== 0) return bitRateDiff;
    return a.sourceLabel.localeCompare(b.sourceLabel);
  });

  return {
    candidates,
    sources: aggregated.sources,
    query,
  };
};
