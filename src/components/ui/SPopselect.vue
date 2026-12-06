<script setup lang="ts">
import type { SSelectOption } from "./SSelect.vue";
import type { QualityBadge } from "@/utils/quality";
import { usePopupZIndex } from "@/composables/useZIndex";

export interface SPopselectOption extends SSelectOption {
  /** 当前选项已确认的播放与文件状态 */
  badges?: QualityBadge[];
}

export interface SPopselectProps {
  modelValue?: string | number | boolean;
  options?: SPopselectOption[];
  disabled?: boolean;
  /** 弹出位置 */
  side?: "top" | "right" | "bottom" | "left";
  /** 对齐方式 */
  align?: "start" | "center" | "end";
  /** 与触发元素的距离（px） */
  sideOffset?: number;
  /** 封面主题模式 */
  cover?: boolean;
  /** 面板最小宽度（px），默认 120 */
  minWidth?: number;
}

const props = withDefaults(defineProps<SPopselectProps>(), {
  options: () => [],
  disabled: false,
  side: "bottom",
  align: "center",
  sideOffset: 6,
  cover: false,
  minWidth: 120,
});

const emit = defineEmits<{
  "update:modelValue": [value: string | number | boolean];
  "update:open": [value: boolean];
}>();

const { zIndex, onOpenChange } = usePopupZIndex();

const handleOpenChange = (open: boolean): void => {
  onOpenChange(open);
  emit("update:open", open);
};

const selectedOption = computed(() => props.options.find((o) => o.value === props.modelValue));

const handleChange = (val: string): void => {
  const opt = props.options.find((o) => String(o.value) === val);
  emit("update:modelValue", opt?.value ?? val);
};
</script>

<template>
  <SelectRoot
    :model-value="String(modelValue)"
    :disabled="disabled"
    @update:model-value="handleChange"
    @update:open="handleOpenChange"
  >
    <SelectTrigger as-child :disabled="disabled">
      <slot name="trigger" :selected="selectedOption">
        <span class="inline-flex items-center text-sm text-on-surface-variant cursor-pointer">
          {{ selectedOption?.label ?? "" }}
        </span>
      </slot>
    </SelectTrigger>

    <SelectPortal>
      <SelectContent
        position="popper"
        :side="side"
        :align="align"
        :side-offset="sideOffset"
        :collision-padding="12"
        :style="{ minWidth: `${minWidth}px`, maxWidth: 'calc(100vw - 24px)', zIndex }"
        :class="[
          'rounded-lg shadow-lg text-sm data-[state=open]:animate-popover-in data-[state=closed]:animate-popover-out',
          cover
            ? 'bg-black/55 backdrop-blur-xl backdrop-saturate-160 border border-solid border-white/10'
            : 'bg-surface-bright',
        ]"
      >
        <slot name="header" />
        <SelectViewport class="p-1 max-h-60">
          <SelectItem
            v-for="opt in options"
            :key="String(opt.value)"
            :value="String(opt.value)"
            :title="opt.label"
            :class="[
              'relative flex items-center min-h-8 px-2.5 pr-7 rounded-md cursor-pointer outline-none focus-visible:outline-none transition-colors duration-200',
              opt.specs || opt.badges?.length ? 'py-1.5' : 'h-8',
              cover ? 'data-[highlighted]:bg-white/10' : 'data-[highlighted]:bg-on-surface/8',
              opt.value === modelValue
                ? cover
                  ? 'text-cover'
                  : 'text-primary'
                : cover
                  ? 'text-cover/80'
                  : 'text-on-surface',
            ]"
          >
            <SelectItemText class="min-w-0 flex-1">
              <span class="flex flex-col gap-0.5 min-w-0">
                <span class="truncate">{{ opt.label }}</span>
                <span v-if="opt.badges?.length" class="flex flex-wrap gap-x-2 gap-y-0.5">
                  <span
                    v-for="badge in opt.badges"
                    :key="badge"
                    class="inline-flex items-center gap-0.5 whitespace-nowrap text-[11px] leading-tight opacity-80"
                  >
                    <IconLucideVolume2
                      v-if="badge === 'playing'"
                      class="size-3"
                      aria-hidden="true"
                    />
                    <IconLucideDownload
                      v-else-if="badge === 'downloaded'"
                      class="size-3"
                      aria-hidden="true"
                    />
                    <IconLucideDatabase v-else class="size-3" aria-hidden="true" />
                    {{ $t("quality.badge." + badge) }}
                  </span>
                </span>
                <span
                  v-if="opt.specs"
                  class="text-[11px] leading-tight tabular-nums truncate"
                  :class="cover ? 'text-cover/55' : 'text-on-surface-variant/65'"
                >
                  {{ opt.specs }}
                </span>
              </span>
            </SelectItemText>
            <span
              v-if="opt.hint"
              class="ml-2 shrink-0 text-xs tabular-nums"
              :class="cover ? 'text-cover/50' : 'text-on-surface-variant/65'"
            >
              {{ opt.hint }}
            </span>
            <SelectItemIndicator v-if="!opt.badges?.includes('playing')" class="absolute right-2">
              <IconLucideCheck class="size-3.5" :class="cover ? 'text-cover' : 'text-primary'" />
            </SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
