<script setup lang="ts">
import type { AudioQuality, Track } from "@shared/types/player";
import {
  formatBitDepth,
  formatBitRate,
  formatChannels,
  formatSampleRate,
  getQualityLabel,
  getQualityLevel,
  getTrackFileSize,
} from "@/utils/quality";
import { formatFileSize } from "@/utils/format";

const props = withDefaults(
  defineProps<{
    /** 当前音质信息 */
    quality?: AudioQuality;
    /** 当前曲目（用于读取精确文件大小） */
    track?: Track | null;
    /** 封面主题模式 */
    cover?: boolean;
    /** 弹出位置 */
    side?: "top" | "right" | "bottom" | "left";
    /** 与触发元素的距离（px） */
    sideOffset?: number;
    /** 禁用悬浮卡片 */
    disabled?: boolean;
    /** 是否展示点击查看详情提示 */
    clickable?: boolean;
    /** 可选底部补充说明 */
    note?: string;
  }>(),
  {
    cover: false,
    side: "top",
    sideOffset: 10,
    disabled: false,
    clickable: false,
  },
);

const { t } = useI18n();

/** 当前音质档位 */
const qualityLevel = computed(() => getQualityLevel(props.quality));
/** 当前音质短标 */
const qualityShortLabel = computed(() => getQualityLabel(props.quality));
/** 档位完整本地化名称 */
const tierLabel = computed(() =>
  props.track?.source === "ytmusic"
    ? t("quality.actualPlayback")
    : t(`settings.songLevel.${qualityLevel.value}`),
);
/** 编码格式 */
const codecText = computed(() => props.quality?.codec?.toUpperCase() || "--");

/** 当前曲目精确文件大小 */
const fileSizeText = computed(() => {
  const bytes = getTrackFileSize(props.track);
  return bytes ? formatFileSize(bytes) : "";
});

/** 是否允许展示悬浮卡片（始终保持 SPopover 挂载，避免切换时卸载触发器锚点） */
const canShow = computed(() => !props.disabled && Boolean(props.quality || props.note));

/** 悬浮卡片展示字段 */
const rows = computed(() => {
  const q = props.quality;
  const items = [
    { label: t("quality.sampleRate"), value: formatSampleRate(q?.sampleRate) },
    { label: t("quality.bitDepth"), value: formatBitDepth(q?.bitsPerSample) },
    { label: t("quality.bitRate"), value: formatBitRate(q?.bitRate) },
    { label: t("quality.channels"), value: formatChannels(q?.channels, t) },
  ];
  if (fileSizeText.value) {
    items.push({ label: t("quality.fileSize"), value: fileSizeText.value });
  }
  return items;
});
</script>

<template>
  <SPopover
    :trigger="canShow ? 'hover' : 'manual'"
    :open="canShow ? undefined : false"
    :side="side"
    :side-offset="sideOffset"
    :open-delay="180"
    :close-delay="100"
    :cover="cover"
    content-class="w-60 !p-3"
  >
    <template #trigger>
      <slot />
    </template>
    <div v-if="quality" class="flex flex-col gap-2 text-xs">
      <div class="flex items-center justify-between gap-2">
        <span class="font-semibold truncate" :class="cover ? 'text-cover' : 'text-on-surface'">
          {{ tierLabel }}
        </span>
        <span
          class="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-medium leading-none"
          :class="cover ? 'bg-cover/15 text-cover/90' : 'bg-on-surface/8 text-on-surface-variant'"
        >
          {{ codecText !== "--" ? codecText : qualityShortLabel }}
        </span>
      </div>
      <div class="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <div v-for="row in rows" :key="row.label" class="flex flex-col min-w-0">
          <span :class="cover ? 'text-cover/55' : 'text-on-surface-variant/75'">
            {{ row.label }}
          </span>
          <span
            class="font-medium tabular-nums truncate"
            :class="cover ? 'text-cover' : 'text-on-surface'"
          >
            {{ row.value }}
          </span>
        </div>
      </div>
      <div
        v-if="note || clickable"
        class="pt-1.5 border-t border-t-solid text-[11px] leading-snug"
        :class="
          cover
            ? 'border-t-white/10 text-cover/55'
            : 'border-t-on-surface/8 text-on-surface-variant/70'
        "
      >
        <div v-if="note">{{ note }}</div>
        <div v-if="clickable">{{ t("quality.clickForMore") }}</div>
      </div>
    </div>
    <div
      v-else
      class="text-xs leading-snug"
      :class="cover ? 'text-cover/75' : 'text-on-surface-variant'"
    >
      {{ note }}
    </div>
  </SPopover>
</template>
