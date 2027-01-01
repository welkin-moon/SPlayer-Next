import type { Track, TrackSource } from "@shared/types/player";
import type { VocalInstrumentalInfo } from "@shared/types/vocalBalance";
import { searchAggregateSongs, type AggregateSearchDeps } from "@/apis/search/aggregate";
import { resolveTrackSource } from "@/services/audioSource";
import { loadCollection } from "@/services/collection";
import { normalizeMatchText } from "@/services/sourceAggregate";
import { useLibraryStore } from "@/stores/library";
import { queue } from "@/stores/queue";
import { getTrackSourceLabel, getTrackUniqueKey, isSameTrackIdentity } from "@/utils/trackIdentity";

/** 伴奏候选的发现来源 */
export type InstrumentalCandidateOrigin = "cache" | "same_album" | "local" | "queue" | "search";

/** 伴奏候选条目 */
export interface InstrumentalCandidate {
  /** 候选曲目唯一键 */
  key: string;
  /** 候选曲目对象 */
  track: Track;
  /** 来源展示标签 */
  sourceLabel: string;
  /** 发现渠道 */
  origin: InstrumentalCandidateOrigin;
  /** 综合匹配分（0 ~ 100） */
  score: number;
}

/** 持久化在 localStorage 的已验证伴奏配对 */
interface CachedInstrumentalEntry {
  kind: "local" | "track";
  title: string;
  sourceLabel?: string;
  offsetMs?: number;
  filePath?: string;
  track?: Track;
  updatedAt: number;
}

export interface DiscoverInstrumentalOptions {
  /** 是否允许在线搜索（默认 true） */
  includeOnlineSearch?: boolean;
  /** 即使本地/同专辑已命中高分候选，也继续在线搜索更多候选 */
  forceSearch?: boolean;
  /** 取消信号 */
  signal?: AbortSignal;
  /** 单测依赖注入 */
  deps?: {
    queueTracks?: readonly Track[];
    libraryTracks?: readonly Track[];
    loadAlbumTracks?: (track: Track, signal?: AbortSignal) => Promise<Track[]>;
    searchDeps?: AggregateSearchDeps;
  };
}

export interface AutoMatchInstrumentalResult {
  /** 自动对轨验证通过的伴奏信息，未命中时为 null */
  matched: VocalInstrumentalInfo | null;
  /** 发现并排序后的全部候选列表 */
  candidates: InstrumentalCandidate[];
  /** 已尝试但自动对轨判定不匹配的候选键集合 */
  rejectedKeys: string[];
}

const CACHE_STORAGE_KEY = "splayer:vocal-instrumental-cache:v1";
const MAX_CACHE_ENTRIES = 200;
const MAX_AUTO_VERIFY_CANDIDATES = 3;

/** 识别伴奏 / Off Vocal / Karaoke 版本标记的正则 */
const INSTRUMENTAL_PATTERNS: readonly RegExp[] = [
  /(纯伴奏|原版伴奏|官方伴奏|消音伴奏|和声伴奏|伴奏版?|无人声|去人声|纯消音|ktv版?|卡拉ok)/i,
  /(カラオケ|オフボーカル|レスボーカル|インストゥルメンタル|インスト版?)/i,
  /\boff[\s._-]*vocal(?:s)?(?:\s*ver\.?)?\b/i,
  /\b(?:no|less|without)[\s._-]*vocal(?:s)?\b/i,
  /\binst(?:rumental)?\.?(?:\s*ver(?:sion)?\.?)?(?=$|[\s)\]】}-])/i,
  /\bkaraoke(?:\s*ver(?:sion)?\.?)?\b/i,
  /\bbacking\s*track\b/i,
  /\bminus\s*one\b/i,
];

/** 用于从标题中剥离括号内伴奏标识 */
const BRACKET_INSTRUMENTAL_RE =
  /[(（[【{][^()（）[\]【】{}]*(?:伴奏|消音|无人声|去人声|ktv|卡拉ok|カラオケ|オフボーカル|レスボーカル|インスト|off[\s._-]*vocal|no[\s._-]*vocal|less[\s._-]*vocal|without[\s._-]*vocal|instrumental|inst\.?|karaoke|backing\s*track|minus\s*one)[^()（）[\]【】{}]*[)）\]】}]/gi;

/** 用于剥离标题末尾非括号形式的伴奏后缀 */
const TRAILING_INSTRUMENTAL_RE =
  /(?:[\s\-–—_/|]+(?:纯伴奏|原版伴奏|官方伴奏|消音伴奏|和声伴奏|伴奏版?|无人声|去人声|ktv版?|卡拉ok|カラオケ|オフボーカル|レスボーカル|インストゥルメンタル|off[\s._-]*vocal(?:\s*ver\.?)?|(?:no|less|without)[\s._-]*vocal(?:s)?|instrumental(?:\s*ver(?:sion)?\.?)?|inst\.?(?:\s*ver\.?)?|karaoke(?:\s*ver(?:sion)?\.?)?|backing\s*track|minus\s*one))+$/i;

/** 除伴奏以外需要对称匹配的版本标签（如 Live 只能配 Live 伴奏，TV Size 不能配完整版） */
const SYMMETRIC_VERSION_PATTERNS: readonly { tag: string; patterns: readonly RegExp[] }[] = [
  { tag: "live", patterns: [/\blive\b/i, /(现场版?|直播版?|演唱会)/] },
  { tag: "remix", patterns: [/\b(remix|dj|mashup)\b/i, /(混音|电音版)/] },
  { tag: "acoustic", patterns: [/\b(acoustic|unplugged)\b/i, /(不插电|木吉他版?)/] },
  { tag: "cover", patterns: [/\bcover\b/i, /(翻唱)/] },
  { tag: "sped_up", patterns: [/\b(sped\s*up|nightcore)\b/i, /(加速版?|升调|倍速)/] },
  { tag: "slowed", patterns: [/\bslowed\b/i, /(降速版?|降调|慢放)/] },
  { tag: "tv_size", patterns: [/\b(tv\s*size|short\s*ver|game\s*size|anime\s*edit)\b/i, /(动画版|短版)/] },
];

const CJK_RE = /[\u4e00-\u9fff]/;
const KANA_RE = /[\u3040-\u30ff]/;

/** 判断曲目是否为伴奏 / Off Vocal / Karaoke 版本 */
export const isInstrumentalTrack = (track: { title?: string; alia?: string }): boolean => {
  const combined = `${track.title ?? ""} ${track.alia ?? ""}`.normalize("NFKC");
  return INSTRUMENTAL_PATTERNS.some((pattern) => pattern.test(combined));
};

/** 剥离伴奏标记后提取核心归一化标题 */
export const stripInstrumentalMarkers = (title: string): string => {
  const cleaned = title
    .normalize("NFKC")
    .replace(BRACKET_INSTRUMENTAL_RE, " ")
    .replace(TRAILING_INSTRUMENTAL_RE, " ")
    .replace(/[(（[【{]\s*[)）\]】}]/g, " ");
  return normalizeMatchText(cleaned);
};

/** 进一步移除全部括号附加信息，提取最简核心标题 */
const stripAllBrackets = (title: string): string =>
  normalizeMatchText(
    title
      .normalize("NFKC")
      .replace(/[(（[【{][^()（）[\]【】{}]*[)）\]】}]/g, " ")
      .replace(TRAILING_INSTRUMENTAL_RE, " "),
  );

/** 提取曲目标题/别名中的非伴奏版本标签 */
export const extractNonInstrumentalTags = (track: { title?: string; alia?: string }): Set<string> => {
  const text = `${track.title ?? ""} ${track.alia ?? ""}`.normalize("NFKC").toLowerCase();
  const tags = new Set<string>();
  for (const entry of SYMMETRIC_VERSION_PATTERNS) {
    if (entry.patterns.some((pattern) => pattern.test(text))) {
      tags.add(entry.tag);
    }
  }
  return tags;
};

/** 计算两段归一化文本的字符二元组 Dice 相似度（0 ~ 1） */
const diceSimilarity = (a: string, b: string): number => {
  const s1 = a.replace(/\s+/g, "");
  const s2 = b.replace(/\s+/g, "");
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) {
    return s1.includes(s2) || s2.includes(s1) ? 0.85 : 0;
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

/** 计算两位曲目的歌手重合度（0 ~ 1） */
const artistSimilarity = (main: Track, candidate: Track): number => {
  const aNames = (main.artists ?? []).map((a) => normalizeMatchText(a.name)).filter(Boolean);
  const bNames = (candidate.artists ?? []).map((a) => normalizeMatchText(a.name)).filter(Boolean);
  if (!aNames.length || !bNames.length) return 0.4;
  let best = 0;
  for (const a of aNames) {
    for (const b of bNames) {
      if (a === b) return 1;
      if (a.includes(b) || b.includes(a)) best = Math.max(best, 0.85);
      else best = Math.max(best, diceSimilarity(a, b));
    }
  }
  return best;
};

/**
 * 评估候选曲目是否为主曲目的对应版本伴奏并打分（0 ~ 100）
 * @returns 不符合基本条件时返回 null
 */
export const scoreInstrumentalCandidate = (
  main: Track,
  candidate: Track,
  origin: InstrumentalCandidateOrigin,
): InstrumentalCandidate | null => {
  if (isSameTrackIdentity(main, candidate)) return null;
  if (!isInstrumentalTrack(candidate)) return null;

  const mainCore = stripInstrumentalMarkers(main.title);
  const candCore = stripInstrumentalMarkers(candidate.title);
  const mainBare = stripAllBrackets(main.title);
  const candBare = stripAllBrackets(candidate.title);

  const titleSim = Math.max(diceSimilarity(mainCore, candCore), diceSimilarity(mainBare, candBare));
  if (titleSim < 0.55) return null;

  // 时长差距超过 15 秒基本属于不同剪辑（如 TV Size vs Full 或 Live）
  const hasDuration = (main.duration ?? 0) > 0 && (candidate.duration ?? 0) > 0;
  const durationDiffMs = hasDuration ? Math.abs(main.duration - candidate.duration) : null;
  if (durationDiffMs != null && durationDiffMs > 15_000) return null;

  // 对称版本标签校验（Live 只能配 Live 伴奏等）
  const mainTags = extractNonInstrumentalTags(main);
  const candTags = extractNonInstrumentalTags(candidate);
  let tagMismatchCount = 0;
  for (const tag of mainTags) {
    if (!candTags.has(tag)) tagMismatchCount++;
  }
  for (const tag of candTags) {
    if (!mainTags.has(tag)) tagMismatchCount++;
  }

  let score = titleSim * 48;
  score += artistSimilarity(main, candidate) * 22;

  if (durationDiffMs != null) {
    if (durationDiffMs <= 2_000) score += 15;
    else if (durationDiffMs <= 5_000) score += 11;
    else if (durationDiffMs <= 10_000) score += 5;
  } else {
    score += 4;
  }

  const mainAlbum = normalizeMatchText(main.album?.name ?? "");
  const candAlbum = normalizeMatchText(candidate.album?.name ?? "");
  if (mainAlbum && candAlbum && (mainAlbum === candAlbum || diceSimilarity(mainAlbum, candAlbum) >= 0.85)) {
    score += 10;
  }

  if (origin === "same_album") score += 6;
  else if (origin === "local") score += 4;
  else if (origin === "queue") score += 3;

  score -= tagMismatchCount * 30;
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  if (clamped < 48) return null;

  return {
    key: getTrackUniqueKey(candidate),
    track: candidate,
    sourceLabel: getTrackSourceLabel(candidate),
    origin,
    score: clamped,
  };
};

/** 构造在线伴奏检索关键词列表（按主曲目语种选择主/备查询词） */
export const buildInstrumentalSearchQueries = (track: Track): string[] => {
  const core =
    track.title
      .normalize("NFKC")
      .replace(/[(（[【{][^()（）[\]【】{}]*[)）\]】}]/g, " ")
      .replace(TRAILING_INSTRUMENTAL_RE, " ")
      .replace(/\s+/g, " ")
      .trim() || track.title.trim();
  const artist = track.artists?.[0]?.name?.trim() ?? "";
  const base = [core, artist].filter(Boolean).join(" ").trim();
  if (!base) return [];
  if (KANA_RE.test(track.title)) {
    return [`${base} off vocal`, `${base} instrumental`];
  }
  if (CJK_RE.test(track.title) || CJK_RE.test(artist)) {
    return [`${base} 伴奏`, `${base} instrumental`];
  }
  return [`${base} instrumental`, `${base} off vocal`];
};

/** 从当前平台读取同专辑曲目（官方单曲/专辑通常直接附带对应版本伴奏） */
const fetchSameAlbumTracks = async (track: Track, signal?: AbortSignal): Promise<Track[]> => {
  const albumId = track.album?.id;
  if (!albumId || track.source === "local" || track.source === "plugin") return [];
  let tracks: Track[] = [];
  try {
    await loadCollection(track.source as TrackSource, "album", albumId, {
      serverId: track.serverId,
      fallbackName: track.album?.name,
      signal,
      onUpdate: (collection) => {
        if (collection?.tracks?.length) tracks = collection.tracks;
      },
    });
  } catch {
    return [];
  }
  return tracks;
};

/**
 * 发现当前歌曲的对应版本伴奏候选（依次检索：当前队列、本地库、同专辑、在线多平台搜索）
 * @param track - 当前正在播放的主曲目
 * @param options - 搜索策略与取消信号
 * @returns 按匹配度降序排列的候选列表
 */
export const discoverInstrumentalCandidates = async (
  track: Track,
  options: DiscoverInstrumentalOptions = {},
): Promise<InstrumentalCandidate[]> => {
  if (isInstrumentalTrack(track)) return [];
  const { signal, deps } = options;
  const bestByKey = new Map<string, InstrumentalCandidate>();

  const collect = (items: readonly Track[], origin: InstrumentalCandidateOrigin): void => {
    for (const item of items) {
      const scored = scoreInstrumentalCandidate(track, item, origin);
      if (!scored) continue;
      const existing = bestByKey.get(scored.key);
      if (!existing || scored.score > existing.score) {
        bestByKey.set(scored.key, scored);
      }
    }
  };

  // 1. 当前队列与本地音乐库（零网络请求）
  const queueTracks = deps?.queueTracks ?? queue.value;
  collect(queueTracks, "queue");

  const libraryTracks = deps?.libraryTracks ?? useLibraryStore().tracks;
  collect(libraryTracks, "local");

  // 2. 同专辑曲目（官方单曲/OST 最可靠来源）
  if (!signal?.aborted) {
    const albumTracks = await (deps?.loadAlbumTracks
      ? deps.loadAlbumTracks(track, signal)
      : fetchSameAlbumTracks(track, signal));
    if (!signal?.aborted) collect(albumTracks, "same_album");
  }

  const hasHighConfidenceLocalOrAlbum = [...bestByKey.values()].some((c) => c.score >= 86);

  // 3. 多平台在线搜索伴奏
  if (
    !signal?.aborted &&
    options.includeOnlineSearch !== false &&
    (!hasHighConfidenceLocalOrAlbum || options.forceSearch)
  ) {
    const queries = buildInstrumentalSearchQueries(track);
    for (let i = 0; i < queries.length; i++) {
      if (signal?.aborted) break;
      try {
        const res = await searchAggregateSongs(queries[i], 6, {
          signal,
          deps: deps?.searchDeps,
        });
        if (!signal?.aborted) collect(res.items, "search");
      } catch {
        // 单个搜索失败不影响已有候选
      }
      // 首次查询已命中较高匹配度候选时，不再发起第二轮搜索
      if (i === 0 && [...bestByKey.values()].some((c) => c.score >= 70)) break;
    }
  }

  return [...bestByKey.values()].sort((a, b) => b.score - a.score);
};

/** 读取已验证伴奏配对的本地缓存 */
const readCache = (): Record<string, CachedInstrumentalEntry> => {
  try {
    const raw = localStorage.getItem(CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, CachedInstrumentalEntry>) : {};
  } catch {
    return {};
  }
};

/** 写入已验证伴奏配对缓存（按最近使用截断至上限） */
const writeCache = (map: Record<string, CachedInstrumentalEntry>): void => {
  try {
    const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES));
    localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // 忽略存储空间不足等异常
  }
};

/** 保存验证通过的曲目-伴奏配对及偏移 */
export const rememberInstrumentalMatch = (
  trackKey: string,
  entry: Omit<CachedInstrumentalEntry, "updatedAt">,
): void => {
  const map = readCache();
  map[trackKey] = { ...entry, updatedAt: Date.now() };
  writeCache(map);
};

/** 仅更新已缓存配对的手动偏移（毫秒） */
export const updateCachedInstrumentalOffset = (trackKey: string, offsetMs: number): void => {
  const map = readCache();
  const existing = map[trackKey];
  if (!existing) return;
  existing.offsetMs = offsetMs;
  existing.updatedAt = Date.now();
  writeCache(map);
};

/** 读取指定曲目的已缓存伴奏配对 */
export const getCachedInstrumentalMatch = (trackKey: string): CachedInstrumentalEntry | null => {
  const map = readCache();
  return map[trackKey] ?? null;
};

/** 移除指定曲目的已缓存伴奏配对 */
export const forgetInstrumentalMatch = (trackKey: string): void => {
  const map = readCache();
  if (!(trackKey in map)) return;
  delete map[trackKey];
  writeCache(map);
};

/** 解析候选曲目音源并请求主进程执行自动对轨绑定 */
export const attachCandidateInstrumental = async (
  mainTrack: Track,
  candidate: Track,
  options: { manualOffsetMs?: number; sourceLabel?: string } = {},
): Promise<VocalInstrumentalInfo | null> => {
  const resolved = await resolveTrackSource(candidate, { silent: true });
  if (!resolved?.source) return null;
  const trackKey = getTrackUniqueKey(mainTrack);
  const sourceLabel = options.sourceLabel ?? getTrackSourceLabel(candidate);
  const info = await window.api.vocalBalance.attachInstrumental({
    trackKey,
    source: resolved.source,
    title: candidate.title,
    sourceLabel,
    manualOffsetMs: options.manualOffsetMs,
  });
  if (info.status === "ready") {
    rememberInstrumentalMatch(trackKey, {
      kind: "track",
      track: candidate,
      title: candidate.title,
      sourceLabel,
      offsetMs: info.offsetMs,
    });
  }
  return info;
};

/** 绑定本地音频文件作为对应伴奏并执行自动对轨 */
export const attachLocalInstrumentalFile = async (
  mainTrack: Track,
  filePath: string,
  options: { manualOffsetMs?: number; sourceLabel?: string } = {},
): Promise<VocalInstrumentalInfo> => {
  const trackKey = getTrackUniqueKey(mainTrack);
  const title = filePath.split(/[/\\]/).pop() || filePath;
  const info = await window.api.vocalBalance.attachInstrumental({
    trackKey,
    source: filePath,
    title,
    sourceLabel: options.sourceLabel ?? "LOCAL",
    manualOffsetMs: options.manualOffsetMs,
  });
  if (info.status === "ready") {
    rememberInstrumentalMatch(trackKey, {
      kind: "local",
      filePath,
      title,
      sourceLabel: options.sourceLabel ?? "LOCAL",
      offsetMs: info.offsetMs,
    });
  }
  return info;
};

/**
 * 自动发现、解析音源并执行采样级对轨验证，依次尝试最匹配的前 3 个伴奏候选
 * @param track - 当前正在播放的主曲目
 * @param options - 检索与缓存策略
 * @returns 验证通过的伴奏信息与全部候选列表
 */
export const autoMatchAndAttachInstrumental = async (
  track: Track,
  options: DiscoverInstrumentalOptions & { skipCache?: boolean } = {},
): Promise<AutoMatchInstrumentalResult> => {
  const trackKey = getTrackUniqueKey(track);
  const rejectedKeys: string[] = [];

  // 1. 优先复用历史验证通过的伴奏配对
  if (!options.skipCache) {
    const cached = getCachedInstrumentalMatch(trackKey);
    if (cached && !options.signal?.aborted) {
      try {
        if (cached.kind === "local" && cached.filePath) {
          const info = await attachLocalInstrumentalFile(track, cached.filePath, {
            manualOffsetMs: cached.offsetMs,
            sourceLabel: cached.sourceLabel,
          });
          if (info.status === "ready") {
            const candidates = await discoverInstrumentalCandidates(track, {
              ...options,
              includeOnlineSearch: false,
            });
            return { matched: info, candidates, rejectedKeys };
          }
        } else if (cached.kind === "track" && cached.track) {
          const info = await attachCandidateInstrumental(track, cached.track, {
            manualOffsetMs: cached.offsetMs,
            sourceLabel: cached.sourceLabel,
          });
          if (info?.status === "ready") {
            const candidates = await discoverInstrumentalCandidates(track, {
              ...options,
              includeOnlineSearch: false,
            });
            const cachedCandidate: InstrumentalCandidate = {
              key: getTrackUniqueKey(cached.track),
              track: cached.track,
              sourceLabel: cached.sourceLabel ?? getTrackSourceLabel(cached.track),
              origin: "cache",
              score: 100,
            };
            const merged = [
              cachedCandidate,
              ...candidates.filter((c) => c.key !== cachedCandidate.key),
            ];
            return { matched: info, candidates: merged, rejectedKeys };
          }
        }
      } catch {
        // 缓存项失效时继续走完整发现流程
      }
    }
  }

  // 2. 发现候选并按匹配度尝试自动对轨校验
  const candidates = await discoverInstrumentalCandidates(track, options);
  if (options.signal?.aborted || candidates.length === 0) {
    return { matched: null, candidates, rejectedKeys };
  }

  const limit = Math.min(candidates.length, MAX_AUTO_VERIFY_CANDIDATES);
  for (let i = 0; i < limit; i++) {
    if (options.signal?.aborted) break;
    const candidate = candidates[i];
    try {
      const info = await attachCandidateInstrumental(track, candidate.track, {
        sourceLabel: candidate.sourceLabel,
      });
      if (options.signal?.aborted) break;
      if (info?.status === "ready") {
        return { matched: info, candidates, rejectedKeys };
      }
      if (info?.status === "mismatch") {
        rejectedKeys.push(candidate.key);
      }
    } catch {
      // 单个候选解析/对轨失败时尝试下一个
    }
  }

  return { matched: null, candidates, rejectedKeys };
};
