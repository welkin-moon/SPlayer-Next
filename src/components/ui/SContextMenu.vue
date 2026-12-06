<script setup lang="ts">
import type { DropdownMenuItem } from "./SDropdownMenu.vue";
import { usePopupZIndex } from "@/composables/useZIndex";

const props = withDefaults(
  defineProps<{
    /** 菜单项列表 */
    items: DropdownMenuItem[];
    /** 对齐方式 */
    alignOffset?: number;
  }>(),
  {
    alignOffset: 0,
  },
);

/** 选择菜单项事件 */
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

/** 选择菜单项 */
const handleSelect = (item: DropdownMenuItem): void => {
  if (item.disabled) return;
  emit("select", item.key);
};

/** 内容区域样式 */
const contentClass =
  "min-w-32 rounded-lg bg-surface-bright shadow-lg p-1 text-sm data-[state=open]:animate-popover-in data-[state=closed]:animate-popover-out";

/** 菜单项样式 */
const menuItemClass =
  "flex items-center gap-2 px-2 py-1.5 rounded-md text-on-surface outline-none select-none cursor-pointer data-[highlighted]:bg-on-surface/12 data-[disabled]:opacity-40 data-[disabled]:pointer-events-none";
</script>

<template>
  <ContextMenuRoot
    @update:open="
      onOpenChange($event);
      emit('update:open', $event);
    "
  >
    <ContextMenuTrigger as="div" class="contents">
      <slot />
    </ContextMenuTrigger>

    <ContextMenuPortal>
      <ContextMenuContent
        :align-offset="alignOffset"
        :avoid-collisions="true"
        :collision-padding="12"
        :style="{ zIndex }"
        :class="[contentClass, 'max-w-52']"
      >
        <slot name="header" />
        <SDivider v-if="$slots.header" class="mx-1.5 my-0.5" />
        <template v-for="(item, index) in visibleItems" :key="item.key">
          <SDivider v-if="item.separator && index > 0" class="mx-1.5 my-0.5" />
          <!-- 子菜单 -->
          <ContextMenuSub v-if="item.children">
            <ContextMenuSubTrigger :disabled="item.disabled" :class="menuItemClass">
              <component :is="item.icon" v-if="item.icon" class="size-3.5 opacity-60 shrink-0" />
              <span class="flex-1">{{ item.label }}</span>
              <IconLucideChevronRight class="size-3 opacity-40 shrink-0" />
            </ContextMenuSubTrigger>
            <ContextMenuPortal>
              <ContextMenuSubContent
                :side-offset="4"
                :avoid-collisions="true"
                :collision-padding="12"
                :style="{ zIndex }"
                :class="[
                  contentClass,
                  'max-h-72 max-w-[min(22rem,calc(100vw_-_24px))] overflow-y-auto',
                  item.submenuNote && 'min-w-64',
                ]"
              >
                <div
                  v-if="item.submenuNote || item.submenuPlayback"
                  class="w-0 min-w-full px-2 py-1.5 text-xs leading-snug text-on-surface-variant"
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
                  <SDivider v-if="child.separator && childIndex > 0" class="mx-1.5 my-0.5" />
                  <ContextMenuItem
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
                    <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span>{{ child.label }}</span>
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
                      <span v-if="child.details" class="text-xs opacity-70">
                        {{ child.details }}
                      </span>
                    </span>
                    <span v-if="child.hint" class="shrink-0 text-xs opacity-70 tabular-nums">
                      {{ child.hint }}
                    </span>
                  </ContextMenuItem>
                </template>
              </ContextMenuSubContent>
            </ContextMenuPortal>
          </ContextMenuSub>
          <!-- 普通菜单项 -->
          <ContextMenuItem
            v-else
            :disabled="item.disabled"
            :class="menuItemClass"
            @select="handleSelect(item)"
          >
            <component :is="item.icon" v-if="item.icon" class="size-3.5 opacity-60 shrink-0" />
            <span>{{ item.label }}</span>
          </ContextMenuItem>
        </template>
      </ContextMenuContent>
    </ContextMenuPortal>
  </ContextMenuRoot>
</template>
