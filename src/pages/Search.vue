<script setup lang="ts">
defineOptions({ name: "SearchPage" });

import type { PlaybackContext, Track } from "@shared/types/player";
import { ALL_PLATFORMS, PLATFORM_SHORT_NAME, type Platform } from "@shared/types/platform";
import type { CoverItem } from "@/types/artist";
import {
  searchSongs,
  searchAlbums,
  searchArtists,
  searchPlaylists,
  searchAggregateSongs,
  searchAggregateCovers,
  collectSearchablePluginSources,
  filterAggregateTracks,
  filterAggregateCovers,
  type AggregateSearchResult,
  type SearchResult,
} from "@/apis/search";
import { YTMusicSearchError } from "@/apis/search/ytmusic";
import { getCoverUniqueKey, getTrackSourceKey, getTrackUniqueKey } from "@/utils/trackIdentity";
import { useStatusStore } from "@/stores/status";
import { usePluginsStore } from "@/stores/plugins";
import { navigateToAlbum, navigateToArtist, navigateToPlaylist } from "@/utils/navigate";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const status = useStatusStore();
const plugins = usePluginsStore();

type TabKey = "songs" | "albums" | "artists" | "playlists";

const TAB_KEYS: readonly TabKey[] = ["songs", "albums", "artists", "playlists"];

const PAGE_SIZE = 50;
const AGGREGATE_PAGE_SIZE = 20;

/** 当前生效的 tab */
const activeTab = ref<TabKey>("songs");

/** 当前生效的关键词 */
const keyword = ref("");

const tabs = computed(() => [
  { key: "songs", label: t("search.tabs.songs") },
  { key: "albums", label: t("search.tabs.albums") },
  { key: "artists", label: t("search.tabs.artists") },
  { key: "playlists", label: t("search.tabs.playlists") },
]);

const pluginSources = computed(() =>
  collectSearchablePluginSources(plugins.list).map((item) => ({
    ...item,
    value: JSON.stringify([item.pluginId, item.source]),
  })),
);

/** 当前可用于聚合歌曲搜索的有效来源键集合 */
const validAggregateSongKeys = computed(
  () => new Set<string>([...ALL_PLATFORMS, ...pluginSources.value.map((item) => item.key)]),
);

const platformTabs = computed(() => [
  { key: "all", label: t("search.aggregate") },
  ...ALL_PLATFORMS.map((key) => ({ key, label: PLATFORM_SHORT_NAME[key] })),
  ...(pluginSources.value.length ? [{ key: "plugin", label: t("search.plugins") }] : []),
]);

/** 按标签数量动态计算平台分段栏宽度，避免 5~6 个平台标签拥挤或裁切 */
const platformTabsStyle = computed(() => ({
  width: `${platformTabs.value.length * 60 + 8}px`,
}));

const pluginSelection = computed(() =>
  typeof route.query.plugin === "string" && typeof route.query.source === "string"
    ? { pluginId: route.query.plugin, source: route.query.source }
    : null,
);
const selectedSource = computed(() =>
  pluginSelection.value
    ? JSON.stringify([pluginSelection.value.pluginId, pluginSelection.value.source])
    : "",
);
const isPluginTab = computed(
  () =>
    pluginSources.value.length > 0 &&
    (route.query.platform === "plugin" || !!pluginSelection.value),
);
const isAggregateTab = computed(
  () =>
    !isPluginTab.value &&
    (route.query.platform === "all" ||
      (route.query.platform === undefined && status.searchAggregate)),
);
const selectedPlatform = computed(() => {
  if (isPluginTab.value) return "plugin";
  if (isAggregateTab.value) return "all";
  return status.searchPlatform;
});
const searchSource = computed(() => {
  if (isPluginTab.value) return selectedSource.value || "plugin";
  if (isAggregateTab.value) return "all";
  return status.searchPlatform;
});
const pluginAvailable = computed(
  () =>
    !isPluginTab.value ||
    !pluginSelection.value ||
    pluginSources.value.some((source) => source.value === selectedSource.value),
);
const sourceOptions = computed(() => {
  const options: { value: string; label: string }[] = [...pluginSources.value];
  if (pluginSelection.value && !pluginAvailable.value) {
    options.push({ value: selectedSource.value, label: pluginSelection.value.source });
  }
  return options;
});

/** 聚合模式下单个来源的完整分页与状态记录 */
interface AggregateSourceRecord {
  key: string;
  label: string;
  offset: number;
  page: number;
  continuation?: string;
  restart?: boolean;
  total: number;
  hasMore: boolean;
  error?: string;
}

interface TabState<T> {
  items: T[];
  total: number;
  page: number;
  offset: number;
  continuation?: string;
  restart: boolean;
  error: string;
  hasMore: boolean;
  loaded: boolean;
  loading: boolean;
  loadingMore: boolean;
  sourceRecords: AggregateSourceRecord[];
  sourceFilter: string;
  seenKeys: Set<string>;
}

/**
 * 创建搜索分类的分页状态
 * @returns 空的搜索状态
 */
const createState = <T,>(): TabState<T> => ({
  items: [],
  total: 0,
  page: 0,
  offset: 0,
  continuation: undefined,
  restart: false,
  error: "",
  hasMore: false,
  loaded: false,
  loading: false,
  loadingMore: false,
  sourceRecords: [],
  sourceFilter: "all",
  seenKeys: new Set<string>(),
});

const states = {
  songs: shallowReactive(createState<Track>()),
  albums: shallowReactive(createState<CoverItem>()),
  artists: shallowReactive(createState<CoverItem>()),
  playlists: shallowReactive(createState<CoverItem>()),
};
let searchGeneration = 0;
let aggregateController = new AbortController();

const error = computed(() => states[activeTab.value].error);

/** 派发到 apis 层的统一调用 */
const fetchers = {
  songs: searchSongs,
  albums: searchAlbums,
  artists: searchArtists,
  playlists: searchPlaylists,
} as const;

/**
 * 从聚合来源记录中提取游标与总数映射以传递给聚合搜索引擎
 * @param records - 当前来源记录列表
 * @param restartKeys - 需从首批重新请求的失效游标来源
 * @returns 游标和来源总数映射
 */
const extractSourceCursors = (
  records: readonly AggregateSourceRecord[],
  restartKeys: ReadonlySet<string>,
) => {
  const offsets: Record<string, number> = {};
  const pages: Record<string, number> = {};
  const continuations: Record<string, string> = {};
  const sourceTotals: Record<string, number> = {};
  for (const record of records) {
    sourceTotals[record.key] = record.total;
    if (restartKeys.has(record.key)) continue;
    offsets[record.key] = record.offset;
    pages[record.key] = record.page;
    if (record.continuation) continuations[record.key] = record.continuation;
  }
  return { offsets, pages, continuations, sourceTotals };
};

/**
 * 合并聚合分页请求返回的新旧来源记录，瞬时分页失败时保留原游标与 hasMore 以便重试
 * @param prev - 已有来源记录
 * @param result - 聚合搜索结果
 * @param validKeys - 可选的当前有效来源键过滤集合
 * @returns 合并后的来源记录列表
 */
const mergeSourceRecords = (
  prev: readonly AggregateSourceRecord[],
  result: Pick<
    AggregateSearchResult<unknown>,
    "sources" | "nextOffsets" | "nextPages" | "nextContinuations" | "sourceTotals"
  >,
  validKeys?: ReadonlySet<string>,
): AggregateSourceRecord[] => {
  const incomingList = validKeys
    ? result.sources.filter((item) => validKeys.has(item.key))
    : result.sources;
  const incomingMap = new Map(incomingList.map((item) => [item.key, item]));

  /**
   * 合并来源状态，失败时保留已提交的分页位置
   * @param src - 本轮来源状态
   * @param existing - 上次已提交状态
   * @returns 最新来源记录
   */
  const buildRecord = (
    src: AggregateSearchResult<unknown>["sources"][number],
    existing?: AggregateSourceRecord,
  ): AggregateSourceRecord => {
    if (src.error && existing) {
      return {
        ...existing,
        error: src.error,
        restart: existing.restart || src.restart,
      };
    }
    return {
      key: src.key,
      label: src.label,
      offset: result.nextOffsets[src.key] ?? existing?.offset ?? 0,
      page: result.nextPages[src.key] ?? existing?.page ?? 1,
      continuation: result.nextContinuations[src.key],
      restart: src.restart,
      total: result.sourceTotals[src.key] ?? src.total,
      hasMore: src.hasMore,
      error: src.error,
    };
  };

  if (prev.length === 0) {
    return incomingList.map((src) => buildRecord(src));
  }

  const merged: AggregateSourceRecord[] = [];
  for (const existing of prev) {
    if (validKeys && !validKeys.has(existing.key)) continue;
    const next = incomingMap.get(existing.key);
    if (!next) {
      merged.push(existing);
      continue;
    }
    incomingMap.delete(existing.key);
    merged.push(buildRecord(next, existing));
  }
  for (const extra of incomingMap.values()) {
    merged.push(buildRecord(extra));
  }
  return merged;
};

/**
 * 借助复用去重集合向已有列表追加新结果
 * @param existing - 已有结果
 * @param incoming - 新增结果
 * @param seenKeys - 复用的唯一键集合
 * @param getKey - 唯一键提取函数
 * @returns 去重后的完整列表
 */
const appendWithSeen = <T,>(
  existing: readonly T[],
  incoming: readonly T[],
  seenKeys: Set<string>,
  getKey: (item: T) => string,
): T[] => {
  const out = [...existing];
  for (const item of incoming) {
    const key = getKey(item);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push(item);
  }
  return out;
};

/**
 * 读取指定搜索分类并忽略已过期的请求结果
 * @param tab - 搜索分类
 * @param append - 是否追加下一页
 * @param retrySourceKeys - 可选的错误源重试键集合（仅重试失败来源）
 */
const fetchTab = async (
  tab: TabKey,
  append: boolean,
  retrySourceKeys?: ReadonlySet<string>,
): Promise<void> => {
  if (!keyword.value) return;
  const state = states[tab];
  if (isPluginTab.value && (!pluginSelection.value || tab !== "songs")) {
    state.loaded = true;
    state.error = "";
    return;
  }
  if (!pluginAvailable.value) {
    state.error = t("errors.NO_PLUGIN_AVAILABLE");
    return;
  }
  const generation = searchGeneration;
  if (state.loading || state.loadingMore) return;
  if (append) {
    if (!state.loaded) return;
    if (!retrySourceKeys && !state.hasMore) return;
    state.loadingMore = true;
  } else {
    state.loading = true;
  }
  state.error = "";

  /**
   * 将已验证的母带信息回写到当前搜索结果
   * @param tracks - 已完成探测的曲目
   */
  const applyEnrichedTracks = (tracks: Track[]): void => {
    if (generation !== searchGeneration) return;
    const verified = new Map(
      tracks
        .filter((track) => track.availableMaster)
        .map((track) => [getTrackUniqueKey(track), track]),
    );
    if (!verified.size) return;
    states.songs.items = states.songs.items.map((track) => {
      const next = verified.get(getTrackUniqueKey(track));
      return next ? markRaw(next) : track;
    });
  };

  try {
    if (isAggregateTab.value) {
      let onlySourceKeys: Set<string> | undefined;
      if (retrySourceKeys) {
        const erroredEligible = state.sourceRecords.filter(
          (src) => retrySourceKeys.has(src.key) && Boolean(src.error),
        );
        onlySourceKeys = new Set(erroredEligible.map((src) => src.key));
        if (onlySourceKeys.size === 0) return;
      } else if (append) {
        const filterKey = state.sourceFilter;
        const eligible = state.sourceRecords.filter((src) => {
          if (filterKey !== "all" && src.key !== filterKey) return false;
          return src.hasMore && !src.error;
        });
        onlySourceKeys = new Set(eligible.map((src) => src.key));
        if (onlySourceKeys.size === 0) {
          if (filterKey === "all") state.hasMore = false;
          return;
        }
      }

      const previousRecords = append ? state.sourceRecords : [];
      const previousItems = append ? state.items : [];
      const restartKeys = new Set(
        previousRecords
          .filter((src) => src.restart && retrySourceKeys?.has(src.key))
          .map((src) => src.key),
      );

      /** 发布已结算来源的快照，并保留上次成功加载的结果 */
      const publish = (result: AggregateSearchResult<Track | CoverItem>): void => {
        if (generation !== searchGeneration) return;
        const validKeys = tab === "songs" ? validAggregateSongKeys.value : undefined;
        const replaced = new Set(
          result.sources
            .filter((src) => !src.error && restartKeys.has(src.key))
            .map((src) => src.key),
        );
        const mergedRecords = mergeSourceRecords(previousRecords, result, validKeys);
        if (tab === "songs") {
          const decorated = new Map(
            states.songs.items
              .filter((item) => item.source === "netease" && item.availableMaster)
              .map((item) => [getTrackUniqueKey(item), item]),
          );
          const base = (previousItems as Track[]).filter((item) => {
            const key = getTrackSourceKey(item);
            return validKeys!.has(key) && !replaced.has(key);
          });
          const incoming = (result.items as Track[]).filter((item) =>
            validKeys!.has(getTrackSourceKey(item)),
          );
          state.seenKeys = new Set(base.map(getTrackUniqueKey));
          states.songs.items = appendWithSeen(
            base,
            incoming,
            state.seenKeys,
            getTrackUniqueKey,
          ).map((item) => decorated.get(getTrackUniqueKey(item)) ?? markRaw(item));
        } else {
          const base = (previousItems as CoverItem[]).filter(
            (item) => !item.source || !replaced.has(item.source),
          );
          state.seenKeys = new Set(base.map(getCoverUniqueKey));
          states[tab].items = appendWithSeen(
            base,
            (result.items as CoverItem[]).map((item) => markRaw(item)),
            state.seenKeys,
            getCoverUniqueKey,
          );
        }
        state.sourceRecords = mergedRecords;
        state.total = mergedRecords.reduce((sum, src) => sum + src.total, 0);
        state.hasMore = mergedRecords.some((src) => src.hasMore && !src.error);
      };

      const options = {
        ...extractSourceCursors(previousRecords, restartKeys),
        onlySourceKeys,
        signal: aggregateController.signal,
        onProgress: publish,
      };
      if (tab === "songs") {
        await searchAggregateSongs(keyword.value, AGGREGATE_PAGE_SIZE, {
          ...options,
          pluginSources: pluginSources.value,
          onEnrichedTracks: applyEnrichedTracks,
        });
      } else {
        await searchAggregateCovers(tab, keyword.value, AGGREGATE_PAGE_SIZE, options);
      }
      if (generation === searchGeneration) state.loaded = true;
      return;
    }

    const page = append ? state.page + 1 : 1;
    const offset = append ? state.offset : 0;
    const continuation = append ? state.continuation : undefined;
    const selection = isPluginTab.value ? pluginSelection.value : null;
    const result: SearchResult<Track | CoverItem> = selection
      ? await window.api.plugins.search({
          ...selection,
          keyword: keyword.value,
          page,
          limit: PAGE_SIZE,
        })
      : await fetchers[tab](status.searchPlatform, keyword.value, offset, PAGE_SIZE, {
          page,
          continuation,
          deferNeteaseMaster: true,
        });
    if (generation !== searchGeneration) return;
    if (!append) state.seenKeys.clear();
    if (tab === "songs") {
      states.songs.items = appendWithSeen(
        append ? states.songs.items : [],
        (result.items as Track[]).map((item) => markRaw(item)),
        state.seenKeys,
        getTrackUniqueKey,
      );
    } else {
      states[tab].items = appendWithSeen(
        append ? states[tab].items : [],
        (result.items as CoverItem[]).map((item) => markRaw(item)),
        state.seenKeys,
        getCoverUniqueKey,
      );
    }
    state.page = page;
    state.offset = result.nextOffset ?? offset;
    state.continuation = result.nextContinuation;
    state.restart = false;
    state.total = result.total;
    state.hasMore = result.hasMore && (result.items.length > 0 || Boolean(state.continuation));
    state.loaded = true;
    if (result.enrichTracks) {
      void result
        .enrichTracks()
        .then(applyEnrichedTracks)
        .catch((error) => console.warn("[Search] Master probe failed:", error));
    }
  } catch (err) {
    if (generation !== searchGeneration) return;
    state.error = err instanceof Error ? err.message : String(err);
    state.restart ||= err instanceof YTMusicSearchError && err.code === 410;
  } finally {
    if (generation === searchGeneration) {
      state.loading = false;
      state.loadingMore = false;
    }
  }
};

/**
 * 清空各分类结果并使旧搜索请求失效
 */
const resetStates = (): void => {
  searchGeneration++;
  aggregateController.abort();
  aggregateController = new AbortController();
  (Object.keys(states) as TabKey[]).forEach((tab) => {
    Object.assign(states[tab], createState());
  });
};

onBeforeUnmount(() => {
  searchGeneration++;
  aggregateController.abort();
});

/** 聚合模式下若插件被禁用或卸载，同步清理该来源的曲目、游标、去重集合与筛选状态 */
watch(validAggregateSongKeys, (validKeys) => {
  if (!isAggregateTab.value) return;
  const songState = states.songs;
  if (songState.sourceRecords.length === 0 && songState.items.length === 0) return;

  const nextRecords = songState.sourceRecords.filter((src) => validKeys.has(src.key));
  const nextItems = songState.items.filter((item) => validKeys.has(getTrackSourceKey(item)));
  if (
    nextRecords.length === songState.sourceRecords.length &&
    nextItems.length === songState.items.length
  ) {
    return;
  }
  songState.sourceRecords = nextRecords;
  songState.items = nextItems;
  songState.seenKeys = new Set(nextItems.map(getTrackUniqueKey));
  songState.total = nextRecords.reduce((sum, src) => sum + src.total, 0);
  if (songState.sourceFilter !== "all" && !validKeys.has(songState.sourceFilter)) {
    songState.sourceFilter = "all";
  }
  songState.hasMore = nextRecords.some((src) => src.hasMore && !src.error);
});

let lastLoadedKeyword = "";
let lastLoadedSource = "";
let lastAvailable = true;

/** 仅在当前处于搜索路由时同步路由参数，避免离开到其他页面时因 query 为空而误清空状态 */
const syncFromRoute = (): void => {
  if (route.name !== "search") return;
  const q = typeof route.query.q === "string" ? route.query.q.trim() : "";
  const tab =
    typeof route.query.tab === "string" && (TAB_KEYS as readonly string[]).includes(route.query.tab)
      ? (route.query.tab as TabKey)
      : "songs";

  activeTab.value = tab;
  keyword.value = q;

  const keywordChanged = q !== lastLoadedKeyword;
  const sourceChanged =
    searchSource.value !== lastLoadedSource || pluginAvailable.value !== lastAvailable;

  if (keywordChanged || sourceChanged) {
    lastLoadedKeyword = q;
    lastLoadedSource = searchSource.value;
    lastAvailable = pluginAvailable.value;
    resetStates();
    if (q) fetchTab(tab, false);
  } else if (q && !states[tab].loaded) {
    fetchTab(tab, false);
  }
};

watch(
  () => [route.name, route.query.q, route.query.tab, searchSource.value, pluginAvailable.value],
  syncFromRoute,
  {
    immediate: true,
  },
);

const onTabSwitch = (key: string): void => {
  router.replace({ query: { ...route.query, tab: key } });
};

/**
 * 切换聚合、内置平台或插件搜索入口
 * @param key - 平台标识、"all" 或 "plugin"
 */
const onPlatformSwitch = (key: string): void => {
  if (key === "all") {
    status.searchAggregate = true;
    router.replace({
      query: {
        ...route.query,
        platform: "all",
        plugin: undefined,
        source: undefined,
      },
    });
    return;
  }
  status.searchAggregate = false;
  const source =
    key === "plugin"
      ? (pluginSources.value.find((item) => item.value === selectedSource.value) ??
        pluginSources.value[0])
      : undefined;
  if (key !== "plugin") status.searchPlatform = key as Platform;
  router.replace({
    query: {
      ...route.query,
      platform: key === "plugin" ? "plugin" : undefined,
      plugin: source?.pluginId,
      source: source?.source,
    },
  });
};

/**
 * 切换插件提供的搜索来源
 * @param key - 来源选项的唯一标识
 */
const onPluginSourceSwitch = (key: string | number | boolean): void => {
  const source = pluginSources.value.find((item) => item.value === key);
  if (!source) return;
  status.searchAggregate = false;
  router.replace({
    query: {
      ...route.query,
      platform: "plugin",
      plugin: source.pluginId,
      source: source.source,
    },
  });
};

/**
 * 切换聚合结果的客户端来源筛选
 * @param key - 来源键或 "all"
 */
const onAggregateFilterSelect = (key: string): void => {
  states[activeTab.value].sourceFilter = key;
};

/** 失败后重试加载当前 tab */
const onRetry = (): void => {
  const state = states[activeTab.value];
  fetchTab(activeTab.value, state.loaded && !state.restart);
};

/**
 * 重试当前视图中处于错误状态的聚合来源
 */
const onRetryErroredSources = (): void => {
  const tab = activeTab.value;
  const keys = new Set(activeErroredSources.value.map((src) => src.key));
  if (keys.size === 0) return;
  fetchTab(tab, true, keys);
};

/**
 * 在空态下手动触发当前筛选来源的下一页加载（严格遵循 hasMore 守卫）
 */
const onLoadMoreActive = (): void => {
  if (!canLoadMoreActive.value) return;
  fetchTab(activeTab.value, true);
};

/**
 * 在当前分类触底且可分页时加载下一页
 * @param tab - 触发事件的搜索分类
 */
const onReachBottom = (tab: TabKey): void => {
  if (tab === activeTab.value && canLoadMoreActive.value) fetchTab(tab, true);
};

/** 当前分类的来源记录列表（聚合模式） */
const activeSources = computed(() => states[activeTab.value].sourceRecords);

/** 当前分类激活的来源筛选键 */
const activeSourceFilter = computed(() => states[activeTab.value].sourceFilter);

/** 当前视图范围内处于错误状态的来源（支持在已有第一页数据时仍可重试） */
const activeErroredSources = computed(() => {
  const filterKey = activeSourceFilter.value;
  return activeSources.value.filter(
    (src) => Boolean(src.error) && (filterKey === "all" || src.key === filterKey),
  );
});

/** 当前分类按实际去重后条目统计的各来源计数 */
const activeSourceCounts = computed(() => {
  const counts = new Map<string, number>();
  if (activeTab.value === "songs") {
    for (const item of states.songs.items) {
      const key = getTrackSourceKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  } else {
    for (const item of states[activeTab.value].items) {
      if (!item.source) continue;
      counts.set(item.source, (counts.get(item.source) ?? 0) + 1);
    }
  }
  return counts;
});

/** 经过前端来源筛选后的单曲列表 */
const displayedSongs = computed(() =>
  isAggregateTab.value
    ? filterAggregateTracks(states.songs.items, states.songs.sourceFilter)
    : states.songs.items,
);

/** 经过前端来源筛选后的专辑列表 */
const displayedAlbums = computed(() =>
  isAggregateTab.value
    ? filterAggregateCovers(states.albums.items, states.albums.sourceFilter)
    : states.albums.items,
);

/** 经过前端来源筛选后的歌手列表 */
const displayedArtists = computed(() =>
  isAggregateTab.value
    ? filterAggregateCovers(states.artists.items, states.artists.sourceFilter)
    : states.artists.items,
);

/** 经过前端来源筛选后的歌单列表 */
const displayedPlaylists = computed(() =>
  isAggregateTab.value
    ? filterAggregateCovers(states.playlists.items, states.playlists.sourceFilter)
    : states.playlists.items,
);

/** 当前 tab 展示中的条目数 */
const activeDisplayedCount = computed(() => {
  if (activeTab.value === "songs") return displayedSongs.value.length;
  if (activeTab.value === "albums") return displayedAlbums.value.length;
  if (activeTab.value === "artists") return displayedArtists.value.length;
  return displayedPlaylists.value.length;
});

/** 当前 tab 首屏加载中 */
const isInitialLoading = computed(() => {
  const state = states[activeTab.value];
  return (state.loading || state.loadingMore) && activeDisplayedCount.value === 0;
});

/** 当前 tab 已加载且为空 */
const isEmptyResult = computed(() => {
  const state = states[activeTab.value];
  return state.loaded && activeDisplayedCount.value === 0;
});

/** 当前来源筛选下是否允许继续触底加载 */
const canLoadMoreActive = computed(() => {
  const state = states[activeTab.value];
  if (!isAggregateTab.value) return state.hasMore && !state.error;
  if (state.sourceFilter === "all") return state.hasMore;
  const matched = state.sourceRecords.find((src) => src.key === state.sourceFilter);
  return Boolean(matched?.hasMore && !matched.error);
});

/** 搜索页播放来源上下文 */
const playbackContext = computed<PlaybackContext>(() => ({
  provider: isPluginTab.value ? "plugin" : isAggregateTab.value ? undefined : status.searchPlatform,
  originId: `search:${searchSource.value}:${keyword.value}`,
  originType: "page",
  originName: keyword.value ? `${t("search.title")}: ${keyword.value}` : t("search.title"),
}));
</script>

<template>
  <div class="flex flex-col h-full">
    <!-- 顶栏 -->
    <div class="shrink-0 px-5 pb-2">
      <div class="mt-2 mb-4 flex items-end justify-between gap-4">
        <h1 class="min-w-0 flex items-baseline pr-3">
          <span class="min-w-0 truncate text-3xl font-bold text-on-surface">
            {{ keyword || t("search.title") }}
          </span>
          <span
            v-if="keyword"
            class="ml-2 shrink-0 whitespace-nowrap font-medium text-lg text-on-surface-variant/60"
          >
            {{ t("search.titleSuffix") }}
          </span>
        </h1>
        <!-- 平台切换 -->
        <div class="shrink-0 flex items-center">
          <div
            class="transition-[width] duration-200 ease-out motion-reduce:transition-none"
            :style="platformTabsStyle"
          >
            <STabs
              :model-value="selectedPlatform"
              :tabs="platformTabs"
              type="segment"
              round
              @update:model-value="onPlatformSwitch"
            />
          </div>
          <Transition name="plugin-source">
            <div v-if="isPluginTab" class="ml-2 w-40 shrink-0">
              <div class="w-40">
                <SSelect
                  :model-value="selectedSource"
                  :options="sourceOptions"
                  :placeholder="t('search.pluginSource')"
                  round
                  @update:model-value="onPluginSourceSwitch"
                />
              </div>
            </div>
          </Transition>
        </div>
      </div>
      <STabs :model-value="activeTab" :tabs="tabs" @update:model-value="onTabSwitch" />
      <!-- 聚合来源筛选条 -->
      <div
        v-if="isAggregateTab && keyword && activeSources.length > 0"
        class="mt-2.5 flex flex-wrap items-center gap-1.5"
      >
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
          :class="
            activeSourceFilter === 'all'
              ? 'bg-primary text-on-primary'
              : 'bg-on-surface/8 text-on-surface-variant hover:bg-on-surface/14'
          "
          @click="onAggregateFilterSelect('all')"
        >
          <span>{{ t("search.allSources") }}</span>
          <span class="opacity-75 tabular-nums">{{ states[activeTab].items.length }}</span>
        </button>
        <button
          v-for="src in activeSources"
          :key="src.key"
          type="button"
          :title="src.error || undefined"
          class="inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
          :class="
            activeSourceFilter === src.key
              ? 'bg-primary text-on-primary'
              : src.error
                ? 'bg-red-500/10 text-red-500/85 hover:bg-red-500/15'
                : 'bg-on-surface/8 text-on-surface-variant hover:bg-on-surface/14'
          "
          @click="onAggregateFilterSelect(src.key)"
        >
          <span>{{ src.label }}</span>
          <IconLucideTriangleAlert v-if="src.error" class="size-3 shrink-0" />
          <span v-else class="opacity-75 tabular-nums">
            {{ activeSourceCounts.get(src.key) ?? 0 }}
          </span>
        </button>
        <!-- 部分来源失败时的行内重试入口（即使第一页已有结果也可见） -->
        <SButton
          v-if="activeErroredSources.length > 0 && !isEmptyResult"
          variant="text"
          size="tiny"
          :loading="states[activeTab].loadingMore"
          :disabled="states[activeTab].loading"
          @click="onRetryErroredSources"
        >
          <template #icon><IconLucideRotateCw class="size-3" /></template>
          {{
            t("search.retryFailedSources", {
              sources: activeErroredSources.map((src) => src.label).join(" / "),
            })
          }}
        </SButton>
      </div>
      <div
        v-if="error && activeDisplayedCount"
        class="mt-2 flex items-center gap-2 text-xs text-red-500/85"
        role="alert"
      >
        <span>{{ error }}</span>
        <SButton variant="text" size="tiny" @click="onRetry">{{ t("common.retry") }}</SButton>
      </div>
    </div>
    <!-- 空关键词 -->
    <div v-if="!keyword" class="flex-1 flex items-center justify-center">
      <div class="text-center text-on-surface-variant/60">
        <IconLucideSearch class="size-14 mx-auto mb-4 opacity-30" />
        <div class="text-sm">{{ t("search.emptyKeyword") }}</div>
      </div>
    </div>
    <!-- 错误态 -->
    <div
      v-else-if="error && !activeDisplayedCount"
      class="flex-1 flex items-center justify-center px-6"
    >
      <div class="text-center flex flex-col items-center">
        <div class="text-red-500/85 mb-4">
          <IconLucideTriangleAlert class="size-14 mx-auto mb-3 opacity-50" />
          <div class="text-sm font-medium mb-1">{{ t("search.errorTitle") }}</div>
          <div class="text-xs opacity-80 break-all max-w-xs">{{ error }}</div>
        </div>
        <SButton
          variant="secondary"
          size="small"
          :loading="states[activeTab].loading"
          @click="onRetry"
        >
          <template #icon>
            <IconLucideRotateCw class="size-3.5" />
          </template>
          {{ t("common.retry") }}
        </SButton>
      </div>
    </div>
    <!-- 首次加载 -->
    <div v-else-if="isInitialLoading" class="flex-1 flex items-center justify-center">
      <div class="text-center text-on-surface-variant/60">
        <SLoading class="text-4xl text-primary/70 mb-4 mx-auto block" />
        <div class="text-sm">{{ t("common.loading") }}</div>
      </div>
    </div>
    <!-- 无结果 -->
    <div v-else-if="isEmptyResult" class="flex-1 flex items-center justify-center">
      <div class="text-center text-on-surface-variant/60 flex flex-col items-center">
        <IconLucideTriangleAlert
          v-if="activeErroredSources.length"
          class="size-14 mx-auto mb-4 text-red-500/50"
        />
        <IconLucideSearchX v-else class="size-14 mx-auto mb-4 opacity-30" />
        <div class="text-sm mb-1">
          {{ activeErroredSources.length ? t("search.errorTitle") : t("search.noResults") }}
        </div>
        <div v-if="activeErroredSources.length" class="mb-3 px-5 text-xs opacity-80">
          <div v-for="src in activeErroredSources" :key="src.key">
            {{ src.label }} · {{ src.error }}
          </div>
        </div>
        <div v-else class="text-xs opacity-70 mb-3">{{ t("search.noResultsHint") }}</div>
        <SButton
          v-if="activeErroredSources.length"
          variant="secondary"
          size="small"
          :loading="states[activeTab].loadingMore"
          @click="onRetryErroredSources"
        >
          <template #icon><IconLucideRotateCw class="size-3.5" /></template>
          {{ t("common.retry") }}
        </SButton>
        <SButton
          v-if="canLoadMoreActive"
          variant="secondary"
          size="small"
          :loading="states[activeTab].loadingMore"
          @click="onLoadMoreActive"
        >
          <template #icon><IconLucideRotateCw class="size-3.5" /></template>
          {{ t("search.loadMore") }}
        </SButton>
      </div>
    </div>
    <!-- 各 tab 内容 -->
    <div v-else class="flex-1 min-h-0">
      <SongList
        v-if="activeTab === 'songs'"
        :items="displayedSongs"
        :source="isPluginTab ? 'plugin' : isAggregateTab ? 'mixed' : status.searchPlatform"
        :playback-context="playbackContext"
        :show-size="false"
        :show-source="isAggregateTab"
        :has-more="canLoadMoreActive"
        :loading-more="states.songs.loadingMore"
        @reach-bottom="onReachBottom('songs')"
      />
      <CoverList
        v-else-if="activeTab === 'albums'"
        :items="displayedAlbums"
        :padding-x="20"
        :padding-top="8"
        :padding-bottom="20"
        :show-source="isAggregateTab"
        :has-more="canLoadMoreActive"
        :loading-more="states.albums.loadingMore"
        @click="
          (item) =>
            navigateToAlbum(item.title, {
              source: item.source ?? status.searchPlatform,
              albumId: item.id,
            })
        "
        @reach-bottom="onReachBottom('albums')"
      />
      <CoverList
        v-else-if="activeTab === 'artists'"
        :items="displayedArtists"
        type="artist"
        :min-size="120"
        :padding-x="20"
        :padding-top="8"
        :padding-bottom="20"
        :show-source="isAggregateTab"
        :has-more="canLoadMoreActive"
        :loading-more="states.artists.loadingMore"
        @click="
          (item) =>
            navigateToArtist(item.title, {
              source: item.source ?? status.searchPlatform,
              artistId: item.id,
            })
        "
        @reach-bottom="onReachBottom('artists')"
      />
      <CoverList
        v-else
        :items="displayedPlaylists"
        :padding-x="20"
        :padding-top="8"
        :padding-bottom="20"
        :show-source="isAggregateTab"
        :has-more="canLoadMoreActive"
        :loading-more="states.playlists.loadingMore"
        @click="
          (item) =>
            navigateToPlaylist(item.id, {
              source: item.source ?? status.searchPlatform,
              name: item.title,
            })
        "
        @reach-bottom="onReachBottom('playlists')"
      />
    </div>
  </div>
</template>

<style scoped>
.plugin-source-enter-active,
.plugin-source-leave-active {
  overflow: hidden;
  transition:
    width 200ms cubic-bezier(0.2, 0, 0, 1),
    margin-left 200ms cubic-bezier(0.2, 0, 0, 1),
    opacity 150ms ease-out,
    transform 200ms cubic-bezier(0.2, 0, 0, 1);
}

.plugin-source-enter-from,
.plugin-source-leave-to {
  width: 0;
  margin-left: 0;
  opacity: 0;
  transform: translateX(4px);
}

@media (prefers-reduced-motion: reduce) {
  .plugin-source-enter-active,
  .plugin-source-leave-active {
    transition: none;
  }
}
</style>
