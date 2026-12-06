<script setup lang="ts">
import { useWindowControls } from "@/composables/useWindowControls";
import IconMinus from "~icons/lucide/minus";
import IconSquare from "~icons/lucide/square";
import IconCopy from "~icons/lucide/copy";
import IconX from "~icons/lucide/x";

const props = defineProps<{
  /** 使用 cover 主题 */
  cover?: boolean;
  /** 直接退出 */
  directQuit?: boolean;
}>();

const { isMaximized, isBorderless, minimize, toggleMaximize, close, quit } = useWindowControls();
/** 窄视口下收紧窗口控制按钮尺寸与间距 */
const isCompactControls = useMediaQuery("(max-width: 639.98px)");
const buttonSize = computed(() => (isCompactControls.value ? 34 : 40));

const onClose = (): void => {
  props.directQuit ? quit() : close();
};
</script>

<template>
  <div v-if="isBorderless" class="flex items-center gap-1.5 sm:gap-3 shrink-0">
    <SButton
      class="window-control-button app-no-drag"
      :type="cover ? 'cover' : undefined"
      :variant="cover ? 'ghost' : 'tertiary'"
      circle
      :size="buttonSize"
      :icon-size="16"
      @click="minimize"
    >
      <template #icon><IconMinus /></template>
    </SButton>
    <SButton
      class="window-control-button app-no-drag"
      :type="cover ? 'cover' : undefined"
      :variant="cover ? 'ghost' : 'tertiary'"
      circle
      :size="buttonSize"
      :icon-size="16"
      @click="toggleMaximize"
    >
      <template #icon>
        <component :is="isMaximized ? IconCopy : IconSquare" />
      </template>
    </SButton>
    <SButton
      class="window-control-button window-control-button-close app-no-drag"
      :type="cover ? 'cover' : undefined"
      :variant="cover ? 'ghost' : 'tertiary'"
      circle
      :size="buttonSize"
      @click="onClose"
    >
      <template #icon><IconX /></template>
    </SButton>
  </div>
</template>

<style scoped>
.window-control-button {
  position: relative;
}

.window-control-button::before {
  content: "";
  position: absolute;
  inset: -12px -6px;
}

@media (max-width: 639.98px) {
  .window-control-button::before {
    inset: -12px -3px;
  }
}

.window-control-button-close::before {
  right: -12px;
}
</style>
