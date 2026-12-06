import type { Track } from "@shared/types/player";
import type { PluginInfo, PluginSearchArgs, PluginSearchResult } from "@shared/types/plugin";
import { ALL_PLATFORMS, PLATFORM_SHORT_NAME, type Platform } from "@shared/types/platform";
import type { CoverItem } from "@/types/artist";
import {
  getCoverUniqueKey,
  getTrackSourceKey,
  getTrackUniqueKey,
  makePluginSourceKey,
} from "@/utils/trackIdentity";
import { YTMusicSearchError } from "./ytmusic";
import {
  searchSongs,
  searchAlbums,
  searchArtists,
  searchPlaylists,
  type SearchResult,
} from "./index";

/** 聚合搜索分类 */
export type AggregateSearchCategory = "songs" | "albums" | "artists" | "playlists";

/** 可搜索的插件音源描述 */
export interface SearchablePluginSource {
  /** 插件 ID */
  pluginId: string;
  /** 插件内来源标识 */
  source: string;
  /** 展示名称 */
  label: string;
  /** 唯一筛选键 */
  key: string;
}

/** 聚合搜索中单个来源的状态 */
export interface AggregateSourceStatus {
  /** 来源唯一键（内置平台为 Platform，插件为无歧义元组键） */
  key: string;
  /** 来源展示标签 */
  label: string;
  /** 本次返回条数 */
  count: number;
  /** 该来源报告的总结果数 */
  total: number;
  /** 是否仍有下一页 */
  hasMore: boolean;
  /** 请求失败时的错误信息 */
  error?: string;
  /** 续页游标已失效，重试应从该来源的首批结果开始 */
  restart?: boolean;
}

/** 聚合搜索结果 */
export interface AggregateSearchResult<T> {
  /** 交错合并后的结果列表 */
  items: T[];
  /** 各来源本次报告的总数之和 */
  total: number;
  /** 是否存在任意来源还有更多结果 */
  hasMore: boolean;
  /** 各来源请求状态 */
  sources: AggregateSourceStatus[];
  /** 各来源下一次请求的偏移量 */
  nextOffsets: Record<string, number>;
  /** 各来源下一次请求的页码（从 1 开始，供页码型来源分页使用） */
  nextPages: Record<string, number>;
  /** YTM 下一批游标 */
  nextContinuations: Record<string, string>;
  /** 各来源最新报告的总数映射 */
  sourceTotals: Record<string, number>;
}

/** 聚合搜索依赖注入（默认使用应用内搜索实现，测试可覆写） */
export interface AggregateSearchDeps {
  platforms?: readonly Platform[];
  searchSongsFn?: typeof searchSongs;
  searchAlbumsFn?: typeof searchAlbums;
  searchArtistsFn?: typeof searchArtists;
  searchPlaylistsFn?: typeof searchPlaylists;
  searchPluginFn?: (args: PluginSearchArgs) => Promise<PluginSearchResult>;
}

/** 聚合搜索请求选项 */
export interface AggregateSearchOptions {
  /** 每个来源的偏移量（分页追加时传入） */
  offsets?: Record<string, number>;
  /** 每个来源的当前页码（从 1 开始，缺省按 1 处理） */
  pages?: Record<string, number>;
  /** 各来源当前的续页游标 */
  continuations?: Record<string, string>;
  /** 每个来源结算后发布本轮当前结果 */
  onProgress?: (result: AggregateSearchResult<Track | CoverItem>) => void;
  /** 发布已经完成母带探测的曲目 */
  onEnrichedTracks?: (tracks: Track[]) => void;
  /** 各来源已记录的总数映射（失败时保留原值） */
  sourceTotals?: Record<string, number>;
  /** 仅查询指定的来源键集合（用于分页或单源重试） */
  onlySourceKeys?: ReadonlySet<string>;
  /** 参与歌曲搜索的插件来源 */
  pluginSources?: readonly SearchablePluginSource[];
  /** 取消信号 */
  signal?: AbortSignal;
  /** 依赖覆写 */
  deps?: AggregateSearchDeps;
}

interface AggregateSourceTask<T> {
  key: string;
  label: string;
  offset: number;
  page: number;
  run: () => Promise<SearchResult<T>>;
}

/**
 * 包装异步任务以响应 AbortSignal，取消时立即以 AbortError 结束等待
 * @param promise - 原始异步操作
 * @param signal - 可选的取消信号
 * @returns 原始结果或取消异常
 */
const raceWithAbort = <T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
};

/**
 * 从插件列表中提取已启用且就绪的可搜索音源
 * @param list - 已安装插件信息列表
 * @returns 去重且标签清晰的可搜索插件音源列表
 */
export const collectSearchablePluginSources = (
  list: readonly PluginInfo[],
): SearchablePluginSource[] => {
  const raw = list.flatMap((info) => {
    if (!info.enabled || info.status.state !== "ready") return [];
    return Object.entries(info.status.sources)
      .filter(([, capability]) => capability.actions.includes("musicSearch"))
      .map(([source, capability]) => ({
        pluginId: info.manifest.id,
        source,
        label:
          capability.name === info.manifest.name
            ? capability.name
            : `${capability.name} · ${info.manifest.name}`,
        key: makePluginSourceKey(info.manifest.id, source),
      }));
  });
  const labelCounts = new Map<string, number>();
  for (const item of raw) {
    labelCounts.set(item.label, (labelCounts.get(item.label) ?? 0) + 1);
  }
  return raw.map((item) => ({
    ...item,
    label:
      (labelCounts.get(item.label) ?? 0) > 1
        ? `${item.label} (${item.pluginId}/${item.source})`
        : item.label,
  }));
};

/**
 * 将多个来源的结果桶轮询交错合并，并按指定键去重
 * @param buckets - 各来源有序结果数组
 * @param getKey - 单项唯一键提取函数
 * @returns 交错合并并去重后的结果数组
 */
export const interleaveSourceBuckets = <T>(
  buckets: readonly (readonly T[])[],
  getKey: (item: T) => string,
): T[] => {
  const result: T[] = [];
  const seen = new Set<string>();
  let maxLen = 0;
  for (const bucket of buckets) {
    if (bucket.length > maxLen) maxLen = bucket.length;
  }
  for (let i = 0; i < maxLen; i++) {
    for (const bucket of buckets) {
      if (i >= bucket.length) continue;
      const item = bucket[i];
      const key = getKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(item);
    }
  }
  return result;
};

/**
 * 按选中的来源键在前端筛选聚合曲目列表
 * @param items - 聚合曲目列表
 * @param sourceFilter - 来源筛选键，"all" 表示不过滤
 * @returns 筛选后的曲目列表
 */
export const filterAggregateTracks = (items: readonly Track[], sourceFilter: string): Track[] => {
  if (!sourceFilter || sourceFilter === "all") return items as Track[];
  return items.filter((item) => getTrackSourceKey(item) === sourceFilter);
};

/**
 * 按选中的来源键在前端筛选聚合封面列表
 * @param items - 聚合封面列表
 * @param sourceFilter - 来源筛选键，"all" 表示不过滤
 * @returns 筛选后的封面列表
 */
export const filterAggregateCovers = (
  items: readonly CoverItem[],
  sourceFilter: string,
): CoverItem[] => {
  if (!sourceFilter || sourceFilter === "all") return items as CoverItem[];
  return items.filter((item) => item.source === sourceFilter);
};

/**
 * 统一的并发聚合执行引擎：处理取消、分页游标、零进展收敛与轮询交错合并
 * @param tasks - 待执行的各来源搜索任务
 * @param options - 游标、总数与取消配置
 * @param getKey - 单条结果唯一键提取函数
 * @returns 聚合结果与各来源状态
 */
const executeAggregateSearch = async <T extends Track | CoverItem>(
  tasks: readonly AggregateSourceTask<T>[],
  options: AggregateSearchOptions,
  getKey: (item: T) => string,
): Promise<AggregateSearchResult<T>> => {
  const signal = options.signal;
  const nextOffsets = { ...options.offsets };
  const nextPages = { ...options.pages };
  const nextContinuations = { ...options.continuations };
  const sourceTotals = { ...options.sourceTotals };
  const buckets = new Map<string, T[]>();
  const statuses = new Map<string, AggregateSourceStatus>();

  /** 按任务顺序生成快照，确保最终交错顺序与响应先后无关 */
  const snapshot = (): AggregateSearchResult<T> => {
    const sources = tasks.flatMap(({ key }) => {
      const status = statuses.get(key);
      return status ? [status] : [];
    });
    return {
      items: interleaveSourceBuckets(
        tasks.map(({ key }) => buckets.get(key) ?? []),
        getKey,
      ),
      total: Object.values(sourceTotals).reduce((sum, total) => sum + total, 0),
      hasMore: sources.some((source) => source.hasMore),
      sources,
      nextOffsets: { ...nextOffsets },
      nextPages: { ...nextPages },
      nextContinuations: { ...nextContinuations },
      sourceTotals: { ...sourceTotals },
    };
  };

  /** 返回取消前的游标，避免调用方误提交半批次 */
  const canceled = (): AggregateSearchResult<T> => ({
    items: [],
    total: 0,
    hasMore: false,
    sources: [],
    nextOffsets: { ...options.offsets },
    nextPages: { ...options.pages },
    nextContinuations: { ...options.continuations },
    sourceTotals: { ...options.sourceTotals },
  });

  if (signal?.aborted) return canceled();

  await Promise.all(
    tasks.map(async (task) => {
      const { key, label, offset, page } = task;
      nextOffsets[key] = offset;
      nextPages[key] = page;
      let enrichTracks: SearchResult<T>["enrichTracks"];
      try {
        const res = await raceWithAbort(Promise.resolve().then(task.run), signal);
        if (signal?.aborted) return;
        const madeProgress = res.items.length > 0 || Boolean(res.nextContinuation);
        buckets.set(key, res.items);
        enrichTracks = res.enrichTracks;
        if (key === "netease") nextOffsets[key] = res.nextOffset ?? offset + res.items.length;
        if (madeProgress) nextPages[key] = page + 1;
        if (res.nextContinuation) {
          nextContinuations[key] = res.nextContinuation;
        } else {
          delete nextContinuations[key];
        }
        sourceTotals[key] = res.total;
        statuses.set(key, {
          key,
          label,
          count: res.items.length,
          total: res.total,
          hasMore: res.hasMore && madeProgress,
        });
      } catch (reason) {
        if (signal?.aborted) return;
        statuses.set(key, {
          key,
          label,
          count: 0,
          total: sourceTotals[key] ?? 0,
          hasMore: false,
          error: reason instanceof Error ? reason.message : String(reason),
          restart: reason instanceof YTMusicSearchError && reason.code === 410,
        });
      }
      options.onProgress?.(snapshot());
      if (enrichTracks && options.onEnrichedTracks) {
        void enrichTracks()
          .then((tracks) => {
            if (!signal?.aborted) options.onEnrichedTracks?.(tracks);
          })
          .catch((error) => console.warn("[Search] Master probe failed:", error));
      }
    }),
  );

  return signal?.aborted ? canceled() : snapshot();
};

/**
 * 并发聚合搜索单曲（覆盖全部内置平台及可用插件音源）
 * @param keyword - 搜索关键词
 * @param perSourceLimit - 每个来源请求条数
 * @param options - 分页、插件、取消信号与依赖配置
 * @returns 聚合结果与各来源状态
 */
export const searchAggregateSongs = (
  keyword: string,
  perSourceLimit: number,
  options: AggregateSearchOptions = {},
): Promise<AggregateSearchResult<Track>> => {
  const deps = options.deps ?? {};
  const platforms = deps.platforms ?? ALL_PLATFORMS;
  const songsFn = deps.searchSongsFn ?? searchSongs;
  const pluginFn =
    deps.searchPluginFn ?? ((args: PluginSearchArgs) => window.api.plugins.search(args));
  const offsets = options.offsets ?? {};
  const pages = options.pages ?? {};
  const onlyKeys = options.onlySourceKeys;
  const pluginSources = options.pluginSources ?? [];

  const tasks: AggregateSourceTask<Track>[] = [];

  for (const platform of platforms) {
    if (onlyKeys && !onlyKeys.has(platform)) continue;
    const offset = offsets[platform] ?? 0;
    const page = pages[platform] ?? 1;
    const continuation = options.continuations?.[platform];
    tasks.push({
      key: platform,
      label: PLATFORM_SHORT_NAME[platform],
      offset,
      page,
      run: () =>
        songsFn(platform, keyword, offset, perSourceLimit, {
          page,
          continuation,
          deferNeteaseMaster: Boolean(options.onEnrichedTracks),
        }),
    });
  }

  for (const plugin of pluginSources) {
    if (onlyKeys && !onlyKeys.has(plugin.key)) continue;
    const page = pages[plugin.key] ?? 1;
    tasks.push({
      key: plugin.key,
      label: plugin.label,
      offset: offsets[plugin.key] ?? 0,
      page,
      run: () =>
        pluginFn({
          pluginId: plugin.pluginId,
          source: plugin.source,
          keyword,
          page,
          limit: perSourceLimit,
        }),
    });
  }

  return executeAggregateSearch(tasks, options, getTrackUniqueKey);
};

/**
 * 并发聚合搜索专辑、歌手或歌单（覆盖全部内置平台）
 * @param category - 搜索分类（albums / artists / playlists）
 * @param keyword - 搜索关键词
 * @param perSourceLimit - 每个来源请求条数
 * @param options - 分页、取消信号与依赖配置
 * @returns 聚合结果与各来源状态
 */
export const searchAggregateCovers = (
  category: Exclude<AggregateSearchCategory, "songs">,
  keyword: string,
  perSourceLimit: number,
  options: AggregateSearchOptions = {},
): Promise<AggregateSearchResult<CoverItem>> => {
  const deps = options.deps ?? {};
  const platforms = deps.platforms ?? ALL_PLATFORMS;
  const fetcherMap = {
    albums: deps.searchAlbumsFn ?? searchAlbums,
    artists: deps.searchArtistsFn ?? searchArtists,
    playlists: deps.searchPlaylistsFn ?? searchPlaylists,
  } as const;
  const fetchFn = fetcherMap[category];
  const offsets = options.offsets ?? {};
  const pages = options.pages ?? {};
  const onlyKeys = options.onlySourceKeys;

  const tasks: AggregateSourceTask<CoverItem>[] = [];
  for (const platform of platforms) {
    if (onlyKeys && !onlyKeys.has(platform)) continue;
    const offset = offsets[platform] ?? 0;
    const page = pages[platform] ?? 1;
    const continuation = options.continuations?.[platform];
    tasks.push({
      key: platform,
      label: PLATFORM_SHORT_NAME[platform],
      offset,
      page,
      run: async () => {
        const res = await fetchFn(platform, keyword, offset, perSourceLimit, {
          page,
          continuation,
        });
        return {
          ...res,
          items: res.items.map((item) => ({ ...item, source: item.source ?? platform })),
        };
      },
    });
  }

  return executeAggregateSearch(tasks, options, getCoverUniqueKey);
};
