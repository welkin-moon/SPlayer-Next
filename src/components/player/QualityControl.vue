<script setup lang="ts">
import type { SSelectOption } from "@/components/ui/SSelect.vue";
import {
  formatBitDepth,
  formatBitRate,
  formatQualitySizeHint,
  formatSampleRate,
  getAvailableQualityLevels,
  getPlaybackQualityLabel,
  getHighestKnownQualityLabel,
  getQualityLevel,
  type QualityLevel,
} from "@/utils/quality";
import { useMediaStore } from "@/stores/media";
import { useDownloadedQualityLevels } from "@/stores/download";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import * as player from "@/core/player";
import { isPlatform } from "@shared/types/platform";

withDefaults(defineProps<{ cover?: boolean }>(), { cover: false });

const { t } = useI18n();
const media = useMediaStore();
const settings = useSettingsStore();
const status = useStatusStore();

/** 下拉框是否展开，展开时禁用悬浮音质卡片避免重叠 */
const selectOpen = ref(false);
const downloadedLevels = useDownloadedQualityLevels(toRef(media, "track"), selectOpen);

/** 是否支持切换在线音质 */
const canSwitchQuality = computed(() => isPlatform(media.track?.source) && !media.track?.cloud);

/** 已加载音源的解码信息独立于目录和选流偏好 */
const quality = computed(() =>
  status.currentSource ? (media.track?.quality ?? media.detail?.quality) : undefined,
);
const isYTMusic = computed(() => media.track?.source === "ytmusic");
const qualityLabel = computed(
  () =>
    getPlaybackQualityLabel(media.track?.source, quality.value, status.resolvedQualityLevel) ??
    "--",
);
const catalogLabel = computed(() =>
  isYTMusic.value ? undefined : getHighestKnownQualityLabel(media.track),
);
const activeSongLevel = computed(
  () =>
    (isYTMusic.value ? status.sourceQualityPreference : status.resolvedQualityLevel) ?? undefined,
);

/** 音质菜单仅显示目录或播放引擎真实已知的规格，不猜测未公开的位深和体积。 */
const qualityOptions = computed<SSelectOption[]>(() =>
  getAvailableQualityLevels(media.track?.source, "asc").map((level) => {
    const hint = formatQualitySizeHint(media.track, level);
    const active = isYTMusic.value ? undefined : quality.value;
    const spec =
      active && getQualityLevel(active) === level ? active : media.track?.qualitySpecs?.[level];
    const specs = spec
      ? [
          spec.codec && spec.codec !== "unknown" ? spec.codec.toUpperCase() : "",
          spec.sampleRate > 0 ? formatSampleRate(spec.sampleRate) : "",
          spec.bitsPerSample > 0 ? formatBitDepth(spec.bitsPerSample) : "",
          spec.bitRate > 0 ? formatBitRate(spec.bitRate) : "",
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
    const downloaded = downloadedLevels.value.has(level);
    return {
      value: level,
      label: t(`settings.songLevel.${level}`),
      ...(hint ? { hint } : {}),
      ...(specs ? { specs } : {}),
      ...(downloaded ? { downloaded: true } : {}),
    };
  }),
);

const chipBase =
  "inline-flex min-w-9 shrink-0 items-center justify-center px-2 py-1 leading-none rounded-md border border-solid text-xs";

/**
 * 切换在线音质偏好并重载当前曲目
 * @param value - 选中的音质档位
 */
const onQualityChange = async (value: string | number | boolean): Promise<void> => {
  const level = value as QualityLevel;
  if (!getAvailableQualityLevels(media.track?.source).includes(level)) return;
  const loaded = await player.reloadCurrentTrack(undefined, undefined, undefined, false, level);
  if (loaded) {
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
    :quality="quality"
    :track="status.currentSource ? media.track : null"
    :cover="cover"
    :note="catalogLabel ? t('quality.catalogHighest', { quality: catalogLabel }) : undefined"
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
          {{ qualityLabel }}
        </span>
      </template>
    </SPopselect>
  </QualityInfoPopover>
  <QualityInfoPopover
    v-else-if="media.track"
    :quality="quality"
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
      {{ qualityLabel }}
    </button>
  </QualityInfoPopover>
</template>
