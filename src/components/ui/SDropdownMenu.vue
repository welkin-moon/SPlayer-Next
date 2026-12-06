<script setup lang="ts">
import type { Component } from "vue";
import type { QualityBadge } from "@/utils/quality";
import { usePopupZIndex } from "@/composables/useZIndex";

export interface DropdownMenuItem {
  /** 唯一标识 */
  key: string;
  /** 显示文本 */
  label: string;
  /** 可选右侧辅助提示（如文件大小） */
  hint?: string;
  /** 可选的第二行音频规格（仅显示真实可用元数据） */
  details?: string;
  /** 当前档位已确认的播放与文件状态 */
  badges?: QualityBadge[];
  /** 子菜单的选择说明 */
  submenuNote?: string;
  /** 子菜单对应的实际播放格式 */
  submenuPlayback?: string;
  /** 图标组件 */
  icon?: Component;
  /** 是否禁用 */
  disabled?: boolean;
  /** 是否显示 */
  show?: boolean;
  /** 分割线：在此项上方显示分割线 */
  separator?: boolean;
  /** 子菜单 */
  children?: DropdownMenuItem[];
}

const props = withDefaults(
  defineProps<{
    /** 菜单项列表 */
    items: DropdownMenuItem[];
    /** 弹出位置 */
    side?: "top" | "right" | "bottom" | "left";
    /** 对齐方式 */
    align?: "start" | "center" | "end";
    /** 与触发元素的距离（px） */
    sideOffset?: number;
    /** 封面主题模式 */
    cover?: boolean;
  }>(),
  {
    side: "bottom",
    align: "center",
    sideOffset: 4,
    cover: false,
  },
);

const emit = defineEmits<{
  select: [key: string];
  "update:open": [open: boolean];
}>();

const { zIndex, onOpenChange } = usePopupZIndex();

/** 显示的项 */
const visibleItems = computed(() =>
  props.items
    .map((item) => {
      if (item.children) {
        return { ...item, children: item.children.filter((child) => child.show !== false) };
      }
      return item;
    })
    .filter((item) => item.show !== false && (item.children?.length ?? 1) > 0),
);

const handleSelect = (item: DropdownMenuItem): void => {
  if (item.disabled) return;
  emit("select", item.key);
};

/** 内容区域样式 */
const contentClass = computed(() =>
  [
    "min-w-32 rounded-lg shadow-lg p-1 text-sm data-[state=open]:animate-popover-in data-[state=closed]:animate-popover-out",
    props.cover
      ? "bg-black/55 backdrop-blur-xl backdrop-saturate-160 border border-solid border-white/10"
      : "bg-surface-bright",
  ].join(" "),
);

/** 菜单项样式 */
const menuItemClass = computed(() =>
  [
    "flex items-center gap-2 px-2 py-1.5 rounded-md outline-none select-none cursor-pointer data-[disabled]:opacity-40 data-[disabled]:pointer-events-none",
    props.cover
      ? "text-cover data-[highlighted]:bg-cover/15"
      : "text-on-surface data-[highlighted]:bg-on-surface/12",
  ].join(" "),
);
</script>

<template>
  <DropdownMenuRoot
    @update:open="
      onOpenChange($event);
      emit('update:open', $event);
    "
  >
    <DropdownMenuTrigger as="div" class="inline-flex">
      <slot name="trigger" />
    </DropdownMenuTrigger>

    <DropdownMenuPortal>
      <DropdownMenuContent
        :side="side"
        :align="align"
        :side-offset="sideOffset"
        :avoid-collisions="true"
        :collision-padding="12"
        :style="{ zIndex }"
        :class="contentClass"
      >
        <template v-for="(item, index) in visibleItems" :key="item.key">
          <SDivider v-if="item.separator && index > 0" class="mx-1.5 my-0.5" :cover="cover" />
          <!-- 子菜单 -->
          <DropdownMenuSub v-if="item.children">
            <DropdownMenuSubTrigger :disabled="item.disabled" :class="menuItemClass">
              <component :is="item.icon" v-if="item.icon" class="size-3.5 opacity-60 shrink-0" />
              <span class="flex-1">{{ item.label }}</span>
              <IconLucideChevronRight class="size-3 opacity-40 shrink-0" />
            </DropdownMenuSubTrigger>
            <DropdownMenuPortal>
              <DropdownMenuSubContent
                :side-offset="4"
                :avoid-collisions="true"
                :collision-padding="12"
                :style="{ zIndex }"
                :class="[
                  contentClass,
                  'max-h-72 overflow-y-auto max-w-[min(22rem,calc(100vw_-_24px))]',
                  item.submenuNote && 'min-w-64',
                ]"
              >
                <div
                  v-if="item.submenuNote || item.submenuPlayback"
                  class="w-0 min-w-full px-2 py-1.5 text-xs leading-snug"
                  :class="cover ? 'text-cover/75' : 'text-on-surface-variant'"
                >
                  <div v-if="item.submenuNote">{{ item.submenuNote }}</div>
                  <div
                    v-if="item.submenuPlayback"
                    class="mt-0.5 flex items-start gap-1.5 tabular-nums"
                  >
                    <IconLucideVolume2 class="size-3.5 shrink-0" aria-hidden="true" />
                    <span>{{ $t("quality.actualPlayback") }} · {{ item.submenuPlayback }}</span>
                  </div>
                </div>
                <template v-for="(child, childIndex) in item.children" :key="child.key">
                  <SDivider
                    v-if="child.separator && childIndex > 0"
                    class="mx-1.5 my-0.5"
                    :cover="cover"
                  />
                  <DropdownMenuItem
                    v-else
                    :disabled="child.disabled"
                    :class="menuItemClass"
                    @select="handleSelect(child)"
                  >
                    <component
                      :is="child.icon"
                      v-if="child.icon"
                      class="size-3.5 opacity-60 shrink-0"
                    />
                    <span class="min-w-0 flex-1 flex flex-col gap-0.5">
                      <span class="truncate">{{ child.label }}</span>
                      <span v-if="child.badges?.length" class="flex flex-wrap gap-x-2 gap-y-0.5">
                        <span
                          v-for="badge in child.badges"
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
                        v-if="child.details"
                        class="text-[11px] leading-tight opacity-60 tabular-nums truncate"
                      >
                        {{ child.details }}
                      </span>
                    </span>
                    <span v-if="child.hint" class="ml-2 shrink-0 text-xs opacity-55 tabular-nums">
                      {{ child.hint }}
                    </span>
                  </DropdownMenuItem>
                </template>
              </DropdownMenuSubContent>
            </DropdownMenuPortal>
          </DropdownMenuSub>
          <!-- 普通菜单项 -->
          <DropdownMenuItem
            v-else
            :disabled="item.disabled"
            :class="menuItemClass"
            @select="handleSelect(item)"
          >
            <component :is="item.icon" v-if="item.icon" class="size-3.5 opacity-60 shrink-0" />
            <span>{{ item.label }}</span>
            <span v-if="item.hint" class="ml-auto pl-3 text-xs opacity-55 tabular-nums">
              {{ item.hint }}
            </span>
          </DropdownMenuItem>
        </template>
      </DropdownMenuContent>
    </DropdownMenuPortal>
  </DropdownMenuRoot>
</template>
