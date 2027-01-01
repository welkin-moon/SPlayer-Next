<script setup lang="ts">
import type { Track } from "@shared/types/player";
import {
  getAudioQualityFields,
  getQualityLevel,
  getTrackFileSize,
  hasKnownQualityInfo,
  type PlaybackAudioQuality,
} from "@/utils/quality";
import { formatFileSize } from "@/utils/format";

const props = withDefaults(
  defineProps<{
    /** 当前音质信息 */
    quality?: PlaybackAudioQuality;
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

const isYTMusic = computed(() => props.track?.source === "ytmusic");
const fields = computed(() => getAudioQualityFields(props.quality, t));
const codec = computed(() => fields.value.find(({ key }) => key === "codec")?.value);
const tierLabel = computed(() => {
  if (isYTMusic.value || !hasKnownQualityInfo(props.quality)) {
    return t("quality.actualPlayback");
  }
  return t("settings.songLevel." + getQualityLevel(props.quality));
});
const displayNote = computed(
  () => props.note ?? (isYTMusic.value ? t("quality.selectionPreference") : undefined),
);
// 保持悬浮卡片挂载以保留触发器锚点
const canShow = computed(() => !props.disabled && Boolean(props.quality || displayNote.value));
const rows = computed(() => {
  const items = fields.value.filter(({ key }) => key !== "codec");
  const bytes = getTrackFileSize(props.track);
  if (bytes) items.push({ key: "fileSize", value: formatFileSize(bytes) });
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
          v-if="codec"
          class="shrink-0 px-1.5 py-0.5 rounded text-[11px] font-medium leading-none"
          :class="cover ? 'bg-cover/15 text-cover/90' : 'bg-on-surface/8 text-on-surface-variant'"
        >
          {{ codec }}
        </span>
      </div>
      <div v-if="rows.length" class="grid grid-cols-2 gap-x-3 gap-y-1.5">
        <div v-for="row in rows" :key="row.key" class="flex flex-col min-w-0">
          <span :class="cover ? 'text-cover/55' : 'text-on-surface-variant/75'">
            {{ t("quality." + row.key) }}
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
        v-if="displayNote || clickable"
        class="pt-1.5 border-t border-t-solid text-[11px] leading-snug"
        :class="
          cover
            ? 'border-t-white/10 text-cover/55'
            : 'border-t-on-surface/8 text-on-surface-variant/70'
        "
      >
        <div v-if="displayNote">{{ displayNote }}</div>
        <div v-if="clickable">{{ t("quality.clickForMore") }}</div>
      </div>
    </div>
    <div
      v-else
      class="text-xs leading-snug"
      :class="cover ? 'text-cover/75' : 'text-on-surface-variant'"
    >
      {{ displayNote }}
    </div>
  </SPopover>
</template>
