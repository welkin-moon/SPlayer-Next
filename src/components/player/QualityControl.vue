<script setup lang="ts">
import type { SPopselectOption } from "@/components/ui/SPopselect.vue";
import {
  getAudioQualityFields,
  getLoadedAudioQuality,
  getQualityMenuRow,
  getPlaybackQualityLabel,
  getHighestKnownQualityLabel,
  getTrackQualityLevels,
  type QualityLevel,
} from "@/utils/quality";
import { useMediaStore } from "@/stores/media";
import { useCachedQualityLevels, useDownloadedQualityLevels } from "@/stores/download";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import * as player from "@/core/player";
import { isPlatform } from "@shared/types/platform";

withDefaults(defineProps<{ cover?: boolean }>(), { cover: false });

const { t } = useI18n();
const media = useMediaStore();
const settings = useSettingsStore();
const status = useStatusStore();

const selectOpen = ref(false);
const track = toRef(media, "track");
const canSwitchQuality = computed(() => isPlatform(track.value?.source) && !track.value?.cloud);
const isYTMusic = computed(() => track.value?.source === "ytmusic");
const loaded = computed(() => ({
  level: status.currentSource ? status.resolvedQualityLevel : null,
  quality: status.currentSource
    ? getLoadedAudioQuality(track.value?.quality, media.detail?.quality)
    : undefined,
}));
const qualityLevels = computed(() => getTrackQualityLevels(track.value, "asc", loaded.value.level));
const downloaded = useDownloadedQualityLevels(track, selectOpen, qualityLevels);
const cached = useCachedQualityLevels(track, selectOpen, qualityLevels);
const qualityLabel = computed(() =>
  getPlaybackQualityLabel(track.value?.source, loaded.value.quality, loaded.value.level),
);
const catalogLabel = computed(() =>
  isYTMusic.value ? undefined : getHighestKnownQualityLabel(track.value),
);
const activeSongLevel = computed(
  () =>
    (isYTMusic.value && status.currentSource
      ? status.sourceQualityPreference
      : loaded.value.level) ?? undefined,
);
const playbackSummary = computed(() => {
  if (isYTMusic.value) {
    return getAudioQualityFields(loaded.value.quality, t)
      .map(({ value }) => value)
      .join(" · ");
  }
  if (loaded.value.level && !qualityLevels.value.includes(loaded.value.level))
    return qualityLabel.value;
  return undefined;
});
const qualityOptions = computed<SPopselectOption[]>(() => {
  const current = track.value;
  if (!current) return [];
  return qualityLevels.value.map((level) => {
    const { details, ...row } = getQualityMenuRow(
      current,
      level,
      loaded.value,
      { downloaded: downloaded.value, cached: cached.value },
      t,
    );
    return { value: level, label: t("settings.songLevel." + level), specs: details, ...row };
  });
});

const chipBase =
  "inline-flex min-w-9 shrink-0 items-center justify-center whitespace-nowrap tabular-nums px-2 py-1 leading-none rounded-md border border-solid text-xs";

/**
 * 切换在线音质偏好并重载当前曲目
 * @param value - 选中的音质档位
 */
const onQualityChange = async (value: string | number | boolean): Promise<void> => {
  const level = value as QualityLevel;
  if (!qualityLevels.value.includes(level)) return;
  const reloaded = await player.reloadCurrentTrack(undefined, undefined, undefined, false, level);
  if (reloaded) {
    settings.player.songLevel = level;
    status.temporaryQualityLevel = null;
  }
};

/** 打开完整音频输出信息弹窗 */
const openAudioInfo = (): void => {
  status.audioInfoOpen = true;
};
</script>

<template>
  <QualityInfoPopover
    v-if="canSwitchQuality && media.track"
    :quality="loaded.quality"
    :track="status.currentSource ? media.track : null"
    :cover="cover"
    :note="
      isYTMusic
        ? t('quality.selectionPreference')
        : catalogLabel
          ? t('quality.catalogHighest', { quality: catalogLabel })
          : undefined
    "
    :disabled="selectOpen"
  >
    <SPopselect
      :model-value="activeSongLevel"
      :options="qualityOptions"
      side="top"
      :side-offset="8"
      :min-width="280"
      :cover="cover"
      @update:model-value="onQualityChange"
      @update:open="selectOpen = $event"
    >
      <template #header>
        <div
          :class="[
            'w-0 min-w-full px-2.5 pt-2 pb-1.5 text-xs leading-snug border-b border-b-solid',
            cover
              ? 'text-cover/55 border-b-white/10'
              : 'text-on-surface-variant/70 border-b-on-surface/8',
          ]"
        >
          <div class="mb-0.5 flex items-center justify-between gap-2">
            <span class="text-sm font-medium" :class="cover ? 'text-cover' : 'text-on-surface'">
              {{ t("settings.songLevel.switchTitle") }}
            </span>
            <button
              type="button"
              class="shrink-0 rounded px-1.5 py-0.5 border-0 bg-transparent text-xs cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              :class="
                cover
                  ? 'text-cover/75 hover:bg-white/10 hover:text-cover'
                  : 'text-primary hover:bg-primary/10'
              "
              @click="openAudioInfo"
            >
              {{ t("quality.outputInfo") }}
            </button>
          </div>
          {{ isYTMusic ? t("quality.selectionPreference") : t("settings.songLevel.switchHint") }}
          <div v-if="playbackSummary" class="mt-1 flex items-start gap-1.5 tabular-nums">
            <IconLucideVolume2 class="size-3.5 shrink-0" aria-hidden="true" />
            <span>{{ t("quality.actualPlayback") }} · {{ playbackSummary }}</span>
          </div>
          <div v-if="catalogLabel">
            {{ t("quality.catalogHighest", { quality: catalogLabel }) }}
          </div>
        </div>
      </template>
      <template #trigger>
        <span
          :class="[
            chipBase,
            'cursor-pointer transition-colors',
            cover
              ? 'border-cover/30 text-cover/80 hover:border-cover/60'
              : 'border-on-surface-variant/30 text-on-surface-variant hover:border-on-surface-variant/60',
          ]"
        >
          {{ qualityLabel ?? "--" }}
        </span>
      </template>
    </SPopselect>
  </QualityInfoPopover>
  <QualityInfoPopover
    v-else-if="media.track"
    :quality="loaded.quality"
    :track="media.track"
    :cover="cover"
    :note="t('settings.songLevel.unsupportedHint')"
  >
    <button
      type="button"
      :class="[
        chipBase,
        'bg-transparent cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
        cover
          ? 'border-cover/25 text-cover/65 hover:border-cover/55'
          : 'border-on-surface-variant/25 text-on-surface-variant/80 hover:border-on-surface-variant/55',
      ]"
      @click="openAudioInfo"
    >
      {{ qualityLabel ?? "--" }}
    </button>
  </QualityInfoPopover>
</template>
