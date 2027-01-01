<script setup lang="ts">
import type { VocalBalanceSourceMode } from "@shared/types/vocalBalance";
import {
  attachCandidateInstrumental,
  attachLocalInstrumentalFile,
  autoMatchAndAttachInstrumental,
  forgetInstrumentalMatch,
  isInstrumentalTrack,
  updateCachedInstrumentalOffset,
  type InstrumentalCandidate,
} from "@/services/instrumentalMatcher";
import { useVocalBalanceState } from "@/services/vocalBalance";
import { useSettingsDialog } from "@/settings/useSettingsDialog";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import { getTrackUniqueKey } from "@/utils/trackIdentity";
import type { STagProps } from "@/components/ui/STag.vue";

const { t } = useI18n();
const media = useMediaStore();
const settings = useSettingsStore();
const { vocalBalanceOpen } = storeToRefs(useStatusStore());
const { state, error, refresh } = useVocalBalanceState(vocalBalanceOpen);

const percent = ref(0);
const failedPercent = ref<number | null>(null);
const searching = ref(false);
const candidates = ref<InstrumentalCandidate[]>([]);
const rejectedKeys = ref<string[]>([]);
const showCandidates = ref(false);
const switchingMode = ref(false);
const nudgingOffset = ref(false);
const autoTriedTrackKey = ref<string | null>(null);
const desiredSingAlongBalance = ref(0);

let sending = false;
let matchAbort: AbortController | undefined;

const currentTrack = computed(() => media.track);
const currentTrackKey = computed(() =>
  currentTrack.value ? getTrackUniqueKey(currentTrack.value) : null,
);
const currentTrackIsInstrumental = computed(() =>
  currentTrack.value ? isInstrumentalTrack(currentTrack.value) : false,
);

const instrumental = computed(() => {
  const info = state.value?.instrumental;
  if (!info || !currentTrackKey.value) return null;
  return info.trackKey === currentTrackKey.value ? info : null;
});
const instrumentalReady = computed(() => instrumental.value?.status === "ready");
const aiReady = computed(
  () => settings.system.system.vocalSeparationEnabled && state.value?.component === "ready",
);
const activeMode = computed<VocalBalanceSourceMode>(() => state.value?.sourceMode ?? "ai");
const available = computed(() =>
  activeMode.value === "instrumental" ? instrumentalReady.value : aiReady.value,
);
const canRetry = computed(() => state.value?.status === "error" || failedPercent.value !== null);

const marks = computed(() => ({
  [-100]: t("vocalBalance.backing"),
  [-50]: "",
  0: t("vocalBalance.original"),
  50: "",
  100: t("vocalBalance.vocals"),
}));

const presets = computed(() => [
  { value: -100, label: t("vocalBalance.backing") },
  { value: -65, label: t("vocalBalance.singAlong") },
  { value: 0, label: t("vocalBalance.original") },
  { value: 100, label: t("vocalBalance.vocals") },
]);

const selected = computed(() => {
  if (!percent.value) return t("vocalBalance.original");
  return t(percent.value < 0 ? "vocalBalance.towardBacking" : "vocalBalance.towardVocals", {
    amount: Math.abs(percent.value),
  });
});

const formattedOffset = computed(() => {
  const ms = instrumental.value?.offsetMs ?? 0;
  return `${ms >= 0 ? "+" : ""}${ms.toFixed(1)}`;
});

const confidencePercent = computed(() =>
  Math.round((instrumental.value?.confidence ?? 0) * 100),
);

const hasCustomOffset = computed(() => {
  const info = instrumental.value;
  if (!info || info.status !== "ready") return false;
  return Math.abs(info.offsetMs - info.autoOffsetMs) >= 0.05;
});

const tagTypes = {
  missing: "default",
  downloading: "info",
  unsupported: "default",
  ready: "success",
  idle: "success",
  preparing: "info",
  slow: "warning",
  error: "error",
} as const;

const feedback = computed<{ key: string; type: STagProps["type"] }>(() => {
  const snapshot = state.value;
  if (error.value) return { key: "vocalBalance.loadFailed", type: "error" };
  if (!snapshot) return { key: "common.loading", type: "default" };
  if (searching.value || instrumental.value?.status === "aligning") {
    return { key: "vocalBalance.instrumental.aligning", type: "info" };
  }
  if (!available.value) {
    if (instrumental.value?.status === "mismatch") {
      return { key: "vocalBalance.instrumental.mismatch", type: "warning" };
    }
    if (!settings.system.system.vocalSeparationEnabled) {
      return { key: "vocalBalance.instrumental.notFound", type: "default" };
    }
    return {
      key: `vocalBalance.component.${snapshot.component}`,
      type: tagTypes[snapshot.component],
    };
  }
  if (failedPercent.value !== null) return { key: "vocalBalance.writeFailed", type: "error" };
  if (snapshot.status === "idle" && percent.value !== 0)
    return { key: "vocalBalance.waiting", type: "default" };
  return { key: `vocalBalance.status.${snapshot.status}`, type: tagTypes[snapshot.status] };
});
const hint = computed(() => t(feedback.value.key));

/** 关闭调节面板并定位到播放设置中的分离模型 */
const openModelSettings = (): void => {
  vocalBalanceOpen.value = false;
  useSettingsDialog().show("player", "vocalSeparationModel");
};

watchImmediate(state, (snapshot) => {
  if (!snapshot) failedPercent.value = null;
  if (!sending) {
    percent.value = Math.round((snapshot?.balance ?? 0) * 100);
    if (snapshot?.balance) desiredSingAlongBalance.value = snapshot.balance;
  }
});

/**
 * 拖动时实时调整人声偏向，等待主进程期间仅保留最新值
 * @param value - 从伴奏端负一百到人声端正一百的滑块位置
 */
const setBalance = async (value: number): Promise<void> => {
  if (!available.value || (value === percent.value && !canRetry.value)) return;
  percent.value = value;
  desiredSingAlongBalance.value = value / 100;
  if (sending) return;
  sending = true;
  failedPercent.value = null;
  let submitted: number;
  let beforeWrite: typeof state.value;
  do {
    submitted = percent.value;
    beforeWrite = state.value;
    try {
      await window.api.vocalBalance.setBalance(submitted / 100);
    } catch {
      if (submitted === percent.value) failedPercent.value = submitted;
    }
  } while (available.value && submitted !== percent.value);
  sending = false;
  if (state.value && (failedPercent.value !== null || state.value !== beforeWrite))
    percent.value = Math.round(state.value.balance * 100);
};

const centerTimer = useTimeoutFn(() => setBalance(0), 80, { immediate: false });

/**
 * 横跨中点时保留已准备的声部，停在中点或松手才真正关闭分离
 * @param value - 当前刻度
 * @param committed - 是否已松手或点击刻度
 */
const previewBalance = (value: number, committed = false): void => {
  if (value === 0 && !committed) {
    if (!centerTimer.isPending.value) centerTimer.start();
    return;
  }
  centerTimer.stop();
  if (!committed || value === 0) void setBalance(value);
};

/** 自动查找当前歌曲的对应伴奏并执行采样级对轨 */
const runAutoMatch = async (options: { forceSearch?: boolean; skipCache?: boolean } = {}): Promise<void> => {
  const track = currentTrack.value;
  if (!track || isInstrumentalTrack(track)) return;
  const key = getTrackUniqueKey(track);
  autoTriedTrackKey.value = key;
  matchAbort?.abort();
  const controller = new AbortController();
  matchAbort = controller;
  searching.value = true;
  try {
    const res = await autoMatchAndAttachInstrumental(track, {
      forceSearch: options.forceSearch,
      skipCache: options.skipCache,
      signal: controller.signal,
    });
    if (controller.signal.aborted || currentTrackKey.value !== key) return;
    candidates.value = res.candidates;
    rejectedKeys.value = res.rejectedKeys;
    if (!res.matched && res.candidates.length > 0) {
      showCandidates.value = true;
    }
    if (res.matched && vocalBalanceOpen.value) {
      await refresh();
    }
    // 连续随心唱切歌场景：若切歌前处于随心唱状态，对轨成功后自动恢复目标偏向
    if (
      res.matched &&
      desiredSingAlongBalance.value !== 0 &&
      settings.system.system.keepVocalBalanceOnTrackChange &&
      (state.value?.balance ?? 0) === 0
    ) {
      await window.api.vocalBalance.setBalance(desiredSingAlongBalance.value).catch(() => {});
    }
  } finally {
    if (matchAbort === controller) {
      matchAbort = undefined;
      searching.value = false;
    }
  }
};

/** 手动指定某条候选伴奏并触发自动对轨 */
const selectCandidate = async (candidate: InstrumentalCandidate): Promise<void> => {
  const track = currentTrack.value;
  if (!track) return;
  searching.value = true;
  try {
    const info = await attachCandidateInstrumental(track, candidate.track, {
      sourceLabel: candidate.sourceLabel,
    });
    if (info?.status === "ready") {
      rejectedKeys.value = rejectedKeys.value.filter((k) => k !== candidate.key);
      showCandidates.value = false;
      await refresh();
    } else if (info?.status === "mismatch" && !rejectedKeys.value.includes(candidate.key)) {
      rejectedKeys.value = [...rejectedKeys.value, candidate.key];
    }
  } finally {
    searching.value = false;
  }
};

/** 选择本地音频文件作为对应伴奏并自动对轨 */
const pickLocalInstrumental = async (): Promise<void> => {
  const track = currentTrack.value;
  if (!track) return;
  const filePath = await window.api.vocalBalance.pickInstrumentalFile();
  if (!filePath || currentTrackKey.value !== getTrackUniqueKey(track)) return;
  searching.value = true;
  try {
    await attachLocalInstrumentalFile(track, filePath);
    await refresh();
  } finally {
    searching.value = false;
  }
};

/** 移除当前曲目的伴奏绑定并清除历史记忆 */
const removeInstrumental = async (): Promise<void> => {
  matchAbort?.abort();
  if (currentTrackKey.value) forgetInstrumentalMatch(currentTrackKey.value);
  await window.api.vocalBalance.clearInstrumental();
  await refresh();
};

/** 切换对应伴奏 / AI 实时分离驱动方式 */
const switchSourceMode = async (mode: VocalBalanceSourceMode): Promise<void> => {
  if (switchingMode.value || activeMode.value === mode) return;
  switchingMode.value = true;
  try {
    await window.api.vocalBalance.setSourceMode(mode);
    await refresh();
  } catch {
    // 不可切换时由界面状态保持原样
  } finally {
    switchingMode.value = false;
  }
};

/** 以毫秒步进微调伴奏偏移（或还原自动对轨偏移） */
const nudgeOffset = async (deltaMs: number, absolute = false): Promise<void> => {
  const info = instrumental.value;
  if (!info || info.status !== "ready" || nudgingOffset.value) return;
  const nextMs = Math.round((absolute ? deltaMs : info.offsetMs + deltaMs) * 100) / 100;
  nudgingOffset.value = true;
  try {
    await window.api.vocalBalance.setInstrumentalOffset(nextMs);
    if (currentTrackKey.value) updateCachedInstrumentalOffset(currentTrackKey.value, nextMs);
    await refresh();
  } finally {
    nudgingOffset.value = false;
  }
};

// 打开弹窗时，如当前曲目尚未尝试自动匹配，自动启动对应伴奏发现与对轨
watch(
  [vocalBalanceOpen, currentTrackKey, state],
  ([open, key, snapshot]) => {
    if (!open || !key || !snapshot || searching.value) return;
    if (currentTrackIsInstrumental.value) return;
    if (snapshot.instrumental?.trackKey === key && snapshot.instrumental.status === "ready") return;
    if (autoTriedTrackKey.value === key) return;
    void runAutoMatch();
  },
);

// 切歌时清理旧候选；若处于持续随心唱或弹窗打开中，自动为新曲目匹配对应伴奏
watch(currentTrackKey, (nextKey, prevKey) => {
  if (nextKey === prevKey) return;
  matchAbort?.abort();
  searching.value = false;
  candidates.value = [];
  rejectedKeys.value = [];
  showCandidates.value = false;
  autoTriedTrackKey.value = null;
  if (!nextKey || currentTrackIsInstrumental.value) return;
  const shouldContinueSingAlong =
    desiredSingAlongBalance.value !== 0 && settings.system.system.keepVocalBalanceOnTrackChange;
  if (vocalBalanceOpen.value || shouldContinueSingAlong) {
    void runAutoMatch();
  }
});

onBeforeUnmount(() => {
  matchAbort?.abort();
});
</script>

<template>
  <SDialog
    v-model:open="vocalBalanceOpen"
    :title="t('settings.section.vocalBalance')"
    width="min(480px, calc(100vw - 32px))"
  >
    <div class="space-y-4">
      <!-- 当前偏向读数与滑块 -->
      <div>
        <output class="mb-2.5 block text-center font-medium tabular-nums" aria-live="off">
          {{ state ? selected : "—" }}
        </output>
        <SSlider
          :model-value="percent"
          :min="-100"
          :marks="marks"
          :show-popover="false"
          :disabled="!available"
          :hide-thumb="!state"
          role="slider"
          :aria-label="t('settings.section.vocalBalance')"
          aria-valuemin="-100"
          :aria-valuenow="percent"
          :aria-valuetext="selected"
          center-fill
          dots
          @change="previewBalance"
          @update:model-value="previewBalance($event, true)"
        />
        <!-- 随心唱快捷档位 -->
        <div class="mt-4 flex flex-wrap items-center justify-center gap-1.5">
          <SButton
            v-for="preset in presets"
            :key="preset.value"
            size="small"
            :type="percent === preset.value && available ? 'primary' : 'default'"
            :variant="percent === preset.value && available ? 'tertiary' : 'secondary'"
            :disabled="!available"
            @click="setBalance(preset.value)"
          >
            {{ preset.label }}
          </SButton>
        </div>
      </div>

      <!-- 驱动方式切换（对应伴奏与 AI 分离均可用时显示） -->
      <div
        v-if="instrumentalReady && aiReady"
        class="flex items-center justify-between gap-2 rounded-lg bg-surface-container-high/60 px-3 py-2 text-xs"
      >
        <span class="text-on-surface-variant">{{ t("settings.section.vocalBalance") }}</span>
        <div class="flex items-center gap-1">
          <SButton
            size="small"
            :type="activeMode === 'instrumental' ? 'primary' : 'default'"
            :variant="activeMode === 'instrumental' ? 'tertiary' : 'ghost'"
            :disabled="switchingMode"
            @click="switchSourceMode('instrumental')"
          >
            {{ t("vocalBalance.mode.instrumental") }}
          </SButton>
          <SButton
            size="small"
            :type="activeMode === 'ai' ? 'primary' : 'default'"
            :variant="activeMode === 'ai' ? 'tertiary' : 'ghost'"
            :disabled="switchingMode"
            @click="switchSourceMode('ai')"
          >
            {{ t("vocalBalance.mode.ai") }}
          </SButton>
        </div>
      </div>

      <!-- 对应版本伴奏自动匹配与对轨区域 -->
      <div class="rounded-xl border border-outline-variant/40 bg-surface-container/50 p-3 space-y-2.5">
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-xs font-medium text-on-surface">
              {{ t("vocalBalance.instrumental.title") }}
            </span>
            <STag v-if="instrumentalReady" size="small" type="success">
              {{ t("vocalBalance.instrumental.ready") }}
            </STag>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <SButton
              v-if="currentTrack && !currentTrackIsInstrumental"
              size="small"
              variant="ghost"
              :disabled="searching"
              @click="runAutoMatch({ forceSearch: true, skipCache: true })"
            >
              {{ t(instrumentalReady ? "vocalBalance.instrumental.rematch" : "vocalBalance.instrumental.autoMatch") }}
            </SButton>
            <SButton
              v-if="currentTrack"
              size="small"
              variant="ghost"
              :disabled="searching"
              @click="pickLocalInstrumental"
            >
              {{ t("vocalBalance.instrumental.pickLocal") }}
            </SButton>
            <SButton
              v-if="instrumental"
              size="small"
              variant="ghost"
              :disabled="searching"
              @click="removeInstrumental"
            >
              {{ t("vocalBalance.instrumental.clear") }}
            </SButton>
          </div>
        </div>

        <!-- 状态详情 -->
        <div v-if="!currentTrack" class="text-xs text-on-surface-variant">
          {{ t("vocalBalance.instrumental.noTrack") }}
        </div>
        <div v-else-if="currentTrackIsInstrumental" class="text-xs text-on-surface-variant">
          {{ t("vocalBalance.instrumental.alreadyInstrumental") }}
        </div>
        <div
          v-else-if="searching || instrumental?.status === 'aligning'"
          class="text-xs text-on-surface-variant"
        >
          {{
            instrumental?.status === "aligning"
              ? t("vocalBalance.instrumental.aligning")
              : t("vocalBalance.instrumental.searching")
          }}
        </div>
        <div v-else-if="instrumentalReady && instrumental" class="space-y-2">
          <div class="flex items-center justify-between gap-2 text-xs">
            <span class="truncate font-medium text-on-surface" :title="instrumental.title">
              {{ instrumental.title }}
            </span>
            <STag v-if="instrumental.sourceLabel" size="small" type="default" class="shrink-0">
              {{ instrumental.sourceLabel }}
            </STag>
          </div>
          <div class="text-xs text-on-surface-variant tabular-nums">
            {{
              t("vocalBalance.instrumental.readyMeta", {
                offset: formattedOffset,
                confidence: confidencePercent,
              })
            }}
          </div>
          <!-- 手动毫秒微调 -->
          <div class="flex flex-wrap items-center gap-1 pt-0.5">
            <span class="text-[11px] text-on-surface-variant mr-1">
              {{ t("vocalBalance.instrumental.offsetLabel") }}
            </span>
            <SButton
              size="small"
              variant="ghost"
              :disabled="nudgingOffset"
              @click="nudgeOffset(-10)"
            >
              -10ms
            </SButton>
            <SButton
              size="small"
              variant="ghost"
              :disabled="nudgingOffset"
              @click="nudgeOffset(-1)"
            >
              -1ms
            </SButton>
            <SButton
              size="small"
              variant="ghost"
              :disabled="nudgingOffset"
              @click="nudgeOffset(1)"
            >
              +1ms
            </SButton>
            <SButton
              size="small"
              variant="ghost"
              :disabled="nudgingOffset"
              @click="nudgeOffset(10)"
            >
              +10ms
            </SButton>
            <SButton
              v-if="hasCustomOffset"
              size="small"
              variant="ghost"
              :disabled="nudgingOffset"
              @click="nudgeOffset(instrumental.autoOffsetMs, true)"
            >
              {{ t("vocalBalance.instrumental.resetOffset") }}
            </SButton>
          </div>
        </div>
        <div v-else-if="instrumental?.status === 'mismatch'" class="text-xs text-warning">
          {{ t("vocalBalance.instrumental.mismatch") }}
        </div>
        <div v-else class="text-xs text-on-surface-variant">
          {{ t("vocalBalance.instrumental.notFound") }}
        </div>

        <!-- 候选伴奏列表 -->
        <div v-if="candidates.length > 0" class="pt-1 border-t border-outline-variant/30">
          <button
            type="button"
            class="text-xs text-primary hover:underline cursor-pointer"
            @click="showCandidates = !showCandidates"
          >
            {{ t("vocalBalance.instrumental.candidates", { count: candidates.length }) }}
          </button>
          <div v-if="showCandidates" class="mt-2 max-h-36 overflow-y-auto space-y-1.5 pr-1">
            <div
              v-for="item in candidates"
              :key="item.key"
              class="flex items-center justify-between gap-2 rounded-md bg-surface-container-high/50 px-2 py-1.5 text-xs"
            >
              <div class="min-w-0 flex-1">
                <div class="truncate text-on-surface" :title="item.track.title">
                  {{ item.track.title }}
                </div>
                <div class="flex items-center gap-1.5 text-[11px] text-on-surface-variant">
                  <span>{{ item.sourceLabel }}</span>
                  <span>·</span>
                  <span>{{ t(`vocalBalance.instrumental.origin.${item.origin}`) }}</span>
                  <span v-if="rejectedKeys.includes(item.key)" class="text-warning">
                    · {{ t("vocalBalance.instrumental.rejected") }}
                  </span>
                </div>
              </div>
              <SButton
                size="small"
                variant="secondary"
                class="shrink-0"
                :disabled="searching"
                @click="selectCandidate(item)"
              >
                {{ t("vocalBalance.instrumental.useCandidate") }}
              </SButton>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <STag
        size="small"
        :type="feedback.type"
        :title="hint"
        class="mr-auto my-1.5 min-w-0"
        role="status"
      >
        <span class="truncate">{{ hint }}</span>
      </STag>
      <SButton
        v-if="error || (available && canRetry)"
        :variant="error ? 'secondary' : 'ghost'"
        size="small"
        class="shrink-0"
        @click="error ? refresh() : setBalance(failedPercent ?? percent)"
      >
        {{ t("common.retry") }}
      </SButton>
      <SButton
        v-if="available && percent !== 0"
        variant="secondary"
        size="small"
        class="shrink-0"
        @click="setBalance(0)"
      >
        {{ t("vocalBalance.reset") }}
      </SButton>
      <SButton
        v-else-if="state && state.component !== 'unsupported' && !aiReady"
        variant="secondary"
        size="small"
        class="shrink-0"
        @click="openModelSettings"
      >
        {{ t("vocalBalance.openSettings") }}
      </SButton>
    </template>
  </SDialog>
</template>
