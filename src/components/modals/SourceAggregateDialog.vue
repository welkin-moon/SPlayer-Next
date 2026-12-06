<script lang="ts">
/** 跨开关周期保留的切换操作锁，避免关闭重开弹窗后并发重复切换 */
const activeApplyingKey = ref<string | null>(null);
let activeApplyToken = 0;
</script>

<script setup lang="ts">
import type { PlaybackContext } from "@shared/types/player";
import { ALL_PLATFORMS } from "@shared/types/platform";
import { useStatusStore } from "@/stores/status";
import { usePluginsStore } from "@/stores/plugins";
import * as queue from "@/stores/queue";
import * as player from "@/core/player";
import {
  collectSearchablePluginSources,
  type AggregateSourceStatus,
} from "@/apis/search/aggregate";
import {
  buildTrackSearchQuery,
  findTrackSources,
  type CandidateMatchLevel,
  type SourceCandidate,
} from "@/services/sourceAggregate";
import { getTrackSourceLabel, isSameTrackIdentity } from "@/utils/trackIdentity";
import { formatTime } from "@/utils/time";
import { getQualityLabel, isLosslessQuality } from "@/utils/quality";
import { toast } from "@/composables/useToast";

const { t } = useI18n();
const status = useStatusStore();
const plugins = usePluginsStore();

const candidates = shallowRef<SourceCandidate[]>([]);
const sources = shallowRef<AggregateSourceStatus[]>([]);
const sourceFilter = ref("all");
const queryInput = ref("");
const loading = ref(false);
const error = ref("");
let requestToken = 0;
let dialogSessionId = 0;
let activeController: AbortController | null = null;
/** 防止双击「下一首播放」按钮触发两次插入 */
let lastNextAdded: { key: string; at: number } | null = null;

/** 当前目标曲目 */
const targetTrack = computed(() => status.sourceAggregateTrack);

/** 目标曲目是否在当前播放队列中 */
const isTargetInQueue = computed(() => {
  const target = targetTrack.value;
  if (!target) return false;
  return queue.queue.value.some((item) => isSameTrackIdentity(item, target));
});

/** 可参与跨源检索的插件列表 */
const pluginSources = computed(() => collectSearchablePluginSources(plugins.list));

/** 当前有效的来源键集合（内置平台 + 已启用就绪插件） */
const validSourceKeys = computed(
  () => new Set<string>([...ALL_PLATFORMS, ...pluginSources.value.map((item) => item.key)]),
);

/** 各来源实际展示的候选条数（按去重后的候选列表统计） */
const sourceCountMap = computed(() => {
  const counts = new Map<string, number>();
  for (const item of candidates.value) {
    counts.set(item.sourceKey, (counts.get(item.sourceKey) ?? 0) + 1);
  }
  return counts;
});

/** 按来源筛选后的候选列表 */
const filteredCandidates = computed(() => {
  if (sourceFilter.value === "all") return candidates.value;
  return candidates.value.filter((item) => item.sourceKey === sourceFilter.value);
});

/**
 * 取消进行中的聚合检索请求
 */
const cancelPending = (): void => {
  requestToken += 1;
  if (activeController) {
    activeController.abort();
    activeController = null;
  }
  loading.value = false;
};

/**
 * 校验候选音源当前是否仍然可用（防止插件在弹窗打开期间被禁用）
 * @param candidate - 候选条目
 * @returns 来源是否仍可用
 */
const isCandidateAvailable = (candidate: SourceCandidate): boolean =>
  validSourceKeys.value.has(candidate.sourceKey);

/**
 * 并发检索目标曲目在各平台的候选音源；手动刷新失败时保留原有可用候选并展示错误条
 * @param customKeyword - 可选的自定义关键词
 * @param clearExisting - 是否在请求前清空已有候选（切换目标曲目首次打开时传 true）
 */
const runSearch = async (customKeyword?: string, clearExisting = false): Promise<void> => {
  const target = targetTrack.value;
  if (!target) return;
  cancelPending();
  const token = requestToken;
  const session = dialogSessionId;
  const controller = new AbortController();
  activeController = controller;
  loading.value = true;
  error.value = "";
  if (clearExisting) {
    sourceFilter.value = "all";
    candidates.value = [];
    sources.value = [];
  }

  try {
    const res = await findTrackSources(target, {
      keyword: customKeyword ?? queryInput.value,
      pluginSources: pluginSources.value,
      signal: controller.signal,
    });
    if (token !== requestToken || session !== dialogSessionId || !status.sourceAggregateOpen)
      return;
    const activeKeys = validSourceKeys.value;
    const validSources = res.sources.filter((src) => activeKeys.has(src.key));
    const validCandidates = res.candidates.filter((item) => activeKeys.has(item.sourceKey));
    const allFailed =
      validSources.length > 0 &&
      validSources.every((src) => !!src.error) &&
      validCandidates.length === 0;
    if (allFailed) {
      error.value = t("sourceAggregate.searchFailed");
      return;
    }
    candidates.value = validCandidates.map((item) => markRaw(item));
    sources.value = validSources;
    if (sourceFilter.value !== "all" && !validSources.some((s) => s.key === sourceFilter.value)) {
      sourceFilter.value = "all";
    }
  } catch {
    if (token !== requestToken || session !== dialogSessionId || !status.sourceAggregateOpen)
      return;
    error.value = t("sourceAggregate.searchFailed");
  } finally {
    if (token === requestToken) {
      loading.value = false;
      activeController = null;
    }
  }
};

/**
 * 获取匹配等级对应的标签颜色类型
 * @param level - 匹配等级
 * @returns STag 颜色类型
 */
const matchTagType = (level: CandidateMatchLevel): "success" | "primary" | "default" => {
  if (level === "exact") return "success";
  if (level === "high") return "primary";
  return "default";
};

/**
 * 构造从聚合音源弹窗发起播放的上下文
 * @param candidate - 候选条目
 * @returns 播放来源上下文
 */
const makePlaybackContext = (candidate: SourceCandidate): PlaybackContext => ({
  provider: candidate.track.source,
  originId: `source-aggregate:${candidate.key}`,
  originType: "track",
  originName: candidate.track.title,
});

/**
 * 播放或切换至指定候选音源，仅在加载成功后才提交队列变更并关闭当前会话弹窗
 * @param candidate - 选中的候选音源
 * @param replaceInQueue - 是否替换原曲目在队列中的位置
 */
const applyCandidate = async (
  candidate: SourceCandidate,
  replaceInQueue: boolean,
): Promise<void> => {
  if (activeApplyingKey.value || loading.value) return;
  if (!isCandidateAvailable(candidate)) {
    toast.error(t("sourceAggregate.sourceUnavailable"));
    return;
  }
  const target = targetTrack.value;
  if (!target) return;
  const session = dialogSessionId;
  const opToken = ++activeApplyToken;
  const context = makePlaybackContext(candidate);
  activeApplyingKey.value = candidate.key;

  try {
    const ok = await player.replaceTrackSource(target, candidate.track, context);
    if (session !== dialogSessionId || !status.sourceAggregateOpen) return;
    if (!ok) {
      toast.error(t("sourceAggregate.switchFailed"));
      return;
    }
    toast.success(
      replaceInQueue
        ? t("sourceAggregate.switchedToast", { source: candidate.sourceLabel })
        : t("sourceAggregate.playingToast", { source: candidate.sourceLabel }),
    );
    status.sourceAggregateOpen = false;
  } catch {
    if (session === dialogSessionId && status.sourceAggregateOpen) {
      toast.error(t("sourceAggregate.switchFailed"));
    }
  } finally {
    if (opToken === activeApplyToken) {
      activeApplyingKey.value = null;
    }
  }
};

/**
 * 将候选音源添加到下一首播放（带短时防抖避免双击重复插入）
 * @param candidate - 候选音源
 */
const addCandidateNext = (candidate: SourceCandidate): void => {
  if (activeApplyingKey.value || loading.value) return;
  if (!isCandidateAvailable(candidate)) {
    toast.error(t("sourceAggregate.sourceUnavailable"));
    return;
  }
  const now = Date.now();
  if (lastNextAdded && lastNextAdded.key === candidate.key && now - lastNextAdded.at < 400) {
    return;
  }
  lastNextAdded = { key: candidate.key, at: now };
  player.insertToQueue(candidate.track, undefined, makePlaybackContext(candidate));
  toast.success(t("songList.toast.addedToNext"));
};

/** 弹窗打开期间若插件被禁用或卸载，同步移除对应候选与来源筛选 */
watch(validSourceKeys, (activeKeys) => {
  if (!status.sourceAggregateOpen) return;
  const nextCandidates = candidates.value.filter((item) => activeKeys.has(item.sourceKey));
  if (nextCandidates.length !== candidates.value.length) {
    candidates.value = nextCandidates;
  }
  const nextSources = sources.value.filter((src) => activeKeys.has(src.key));
  if (nextSources.length !== sources.value.length) {
    sources.value = nextSources;
  }
  if (sourceFilter.value !== "all" && !activeKeys.has(sourceFilter.value)) {
    sourceFilter.value = "all";
  }
});

watch(
  () => [status.sourceAggregateOpen, status.sourceAggregateTrack] as const,
  ([open, track]) => {
    dialogSessionId += 1;
    if (!open || !track) {
      cancelPending();
      return;
    }
    sourceFilter.value = "all";
    error.value = "";
    queryInput.value = buildTrackSearchQuery(track);
    void runSearch(queryInput.value, true);
  },
);

onBeforeUnmount(() => {
  dialogSessionId += 1;
  cancelPending();
});
</script>

<template>
  <SDialog
    v-model:open="status.sourceAggregateOpen"
    :title="t('sourceAggregate.title')"
    width="min(780px, 92vw)"
    height="min(680px, 84vh)"
    destroy-on-close
  >
    <div class="flex h-full min-h-0 flex-col gap-3 px-5 pb-4">
      <!-- 目标曲目概览 -->
      <div
        v-if="targetTrack"
        class="flex shrink-0 items-center gap-3 rounded-xl bg-on-surface/5 px-3 py-2.5"
      >
        <SImg :src="targetTrack.cover" class="size-11 shrink-0 rounded-lg" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="truncate text-sm font-semibold text-on-surface">
              {{ targetTrack.title }}
            </span>
            <STag type="info" variant="soft" size="tiny" class="shrink-0">
              {{ getTrackSourceLabel(targetTrack) }}
            </STag>
          </div>
          <div class="mt-0.5 truncate text-xs text-on-surface-variant">
            {{
              targetTrack.artists.map((artist) => artist.name).join(" / ") ||
              t("playlist.unknownArtist")
            }}
            <span v-if="targetTrack.album?.name" class="opacity-70">
              · {{ targetTrack.album.name }}
            </span>
            <span v-if="targetTrack.duration" class="ml-1.5 tabular-nums opacity-70">
              {{ formatTime(targetTrack.duration) }}
            </span>
          </div>
        </div>
      </div>

      <!-- 搜索关键词与刷新 -->
      <form class="flex shrink-0 items-center gap-2" @submit.prevent="runSearch()">
        <div class="min-w-0 flex-1">
          <SInput
            v-model="queryInput"
            :placeholder="t('sourceAggregate.queryPlaceholder')"
            size="small"
            clearable
          />
        </div>
        <SButton type="primary" variant="secondary" size="small" :loading="loading">
          <template #icon><IconLucideRefreshCw class="size-3.5" /></template>
          {{ t("sourceAggregate.refresh") }}
        </SButton>
      </form>

      <!-- 来源筛选条 -->
      <div v-if="sources.length > 0" class="flex shrink-0 flex-wrap items-center gap-1.5">
        <button
          type="button"
          class="inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
          :class="
            sourceFilter === 'all'
              ? 'bg-primary text-on-primary'
              : 'bg-on-surface/8 text-on-surface-variant hover:bg-on-surface/14'
          "
          @click="sourceFilter = 'all'"
        >
          <span>{{ t("search.allSources") }}</span>
          <span class="opacity-75 tabular-nums">{{ candidates.length }}</span>
        </button>
        <button
          v-for="src in sources"
          :key="src.key"
          type="button"
          :title="src.error || undefined"
          class="inline-flex items-center gap-1 rounded-full border-0 px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
          :class="
            sourceFilter === src.key
              ? 'bg-primary text-on-primary'
              : src.error
                ? 'bg-red-500/10 text-red-500/85 hover:bg-red-500/15'
                : 'bg-on-surface/8 text-on-surface-variant hover:bg-on-surface/14'
          "
          @click="sourceFilter = src.key"
        >
          <span>{{ src.label }}</span>
          <IconLucideTriangleAlert v-if="src.error" class="size-3 shrink-0" />
          <span v-else class="opacity-75 tabular-nums">{{ sourceCountMap.get(src.key) ?? 0 }}</span>
        </button>
      </div>

      <!-- 错误提示条（存在已有候选时仍展示） -->
      <div
        v-if="error && candidates.length > 0"
        class="flex shrink-0 items-center justify-between gap-2 rounded-lg bg-red-500/10 px-3 py-2 text-xs text-red-500"
      >
        <span class="truncate">{{ error }}</span>
        <SButton variant="text" size="tiny" :disabled="loading" @click="runSearch()">
          {{ t("common.retry") }}
        </SButton>
      </div>

      <!-- 主体区域 -->
      <div
        v-if="loading && candidates.length === 0"
        class="flex flex-1 items-center justify-center"
      >
        <div class="text-center text-on-surface-variant/60">
          <SLoading class="mx-auto mb-4 block text-4xl text-primary/70" />
          <div class="text-sm">{{ t("sourceAggregate.searching") }}</div>
        </div>
      </div>

      <div
        v-else-if="error && candidates.length === 0"
        class="flex flex-1 flex-col items-center justify-center gap-3 text-center"
      >
        <IconLucideTriangleAlert class="size-12 text-red-500/60" />
        <div class="text-sm text-on-surface-variant">{{ error }}</div>
        <SButton variant="secondary" size="small" @click="runSearch()">
          {{ t("common.retry") }}
        </SButton>
      </div>

      <div
        v-else-if="filteredCandidates.length === 0"
        class="flex flex-1 items-center justify-center"
      >
        <div class="text-center text-on-surface-variant/60">
          <IconLucideSearchX class="mx-auto mb-3 size-12 opacity-30" />
          <div class="text-sm">{{ t("sourceAggregate.empty") }}</div>
        </div>
      </div>

      <div
        v-else
        class="min-h-0 flex-1 overflow-y-auto pr-1"
        :class="loading ? 'opacity-60 pointer-events-none' : ''"
      >
        <div class="space-y-1.5">
          <div
            v-for="candidate in filteredCandidates"
            :key="candidate.key"
            class="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-on-surface/6"
            :class="candidate.isCurrent ? 'bg-primary/8' : ''"
            @dblclick="applyCandidate(candidate, isTargetInQueue)"
          >
            <SImg :src="candidate.track.cover" class="size-11 shrink-0 rounded-lg" />
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-1.5 min-w-0">
                <span
                  class="truncate text-sm font-medium"
                  :class="candidate.isCurrent ? 'text-primary' : 'text-on-surface'"
                >
                  {{ candidate.track.title }}
                </span>
                <STag
                  v-if="candidate.isCurrent"
                  type="primary"
                  variant="soft"
                  size="tiny"
                  class="shrink-0"
                >
                  {{ t("sourceAggregate.current") }}
                </STag>
                <STag
                  v-else-if="candidate.matchLevel !== 'low'"
                  :type="matchTagType(candidate.matchLevel)"
                  variant="soft"
                  size="tiny"
                  class="shrink-0"
                >
                  {{ t(`sourceAggregate.match.${candidate.matchLevel}`) }}
                </STag>
              </div>
              <div class="mt-0.5 flex items-center gap-1.5 text-xs text-on-surface-variant min-w-0">
                <STag type="info" variant="soft" size="tiny" class="shrink-0">
                  {{ candidate.sourceLabel }}
                </STag>
                <STag
                  v-if="candidate.track.quality"
                  :type="isLosslessQuality(candidate.track.quality) ? 'warning' : 'default'"
                  variant="outline"
                  size="tiny"
                  class="shrink-0"
                >
                  {{ getQualityLabel(candidate.track.quality) }}
                </STag>
                <STag
                  v-if="candidate.track.fee === 1"
                  type="error"
                  variant="outline"
                  size="tiny"
                  class="shrink-0"
                >
                  VIP
                </STag>
                <STag
                  v-else-if="candidate.track.fee === 4"
                  type="error"
                  variant="outline"
                  size="tiny"
                  class="shrink-0"
                >
                  EP
                </STag>
                <span class="truncate">
                  {{
                    candidate.track.artists.map((artist) => artist.name).join(" / ") ||
                    t("playlist.unknownArtist")
                  }}
                  <template v-if="candidate.track.album?.name">
                    · {{ candidate.track.album.name }}
                  </template>
                </span>
              </div>
            </div>
            <div class="shrink-0 text-xs tabular-nums text-on-surface-variant/75">
              {{ formatTime(candidate.track.duration) }}
            </div>
            <div class="flex shrink-0 items-center gap-1" @dblclick.stop>
              <SButton
                variant="ghost"
                size="small"
                circle
                :disabled="Boolean(activeApplyingKey) || loading"
                :title="t('songList.context.playNext')"
                @click.stop="addCandidateNext(candidate)"
              >
                <template #icon><IconLucideListEnd class="size-3.5" /></template>
              </SButton>
              <SButton
                :type="candidate.isCurrent ? 'default' : 'primary'"
                variant="secondary"
                size="small"
                :loading="activeApplyingKey === candidate.key"
                :disabled="
                  loading || (Boolean(activeApplyingKey) && activeApplyingKey !== candidate.key)
                "
                @click.stop="applyCandidate(candidate, isTargetInQueue)"
              >
                <template #icon><IconLucidePlay class="size-3.5" /></template>
                {{
                  isTargetInQueue
                    ? t("sourceAggregate.switchAction")
                    : t("sourceAggregate.playAction")
                }}
              </SButton>
            </div>
          </div>
        </div>
      </div>
    </div>
  </SDialog>
</template>
