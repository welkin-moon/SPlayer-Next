<script setup lang="ts">
import { useThemeStore } from "@/stores/theme";
import { toast } from "@/composables/useToast";

defineOptions({ inheritAttrs: false });

const { t } = useI18n();
const theme = useThemeStore();

const picking = ref(false);

/** 导入并预览选中的背景 */
const handlePick = async (): Promise<void> => {
  if (picking.value) return;
  picking.value = true;
  try {
    const url = await window.api.theme.pickBackgroundImage();
    if (url) theme.imageBackground.src = url;
  } catch {
    toast.error(t("settings.backgroundImage.importFailed"));
  } finally {
    picking.value = false;
  }
};

/** 清除当前背景并释放导入文件 */
const handleClear = (): void => {
  if (picking.value) return;
  theme.imageBackground.src = "";
  void window.api.theme.clearBackgroundImages();
};
</script>

<template>
  <div class="flex items-center gap-3">
    <div
      class="w-24 h-14 shrink-0 rounded-lg border border-solid border-outline-variant/30 overflow-hidden bg-on-surface/5 flex items-center justify-center"
    >
      <BackgroundMedia
        v-if="theme.imageBackground.src && !theme.backgroundFailure"
        :key="theme.imageBackground.src"
        :src="theme.imageBackground.src"
        class="pointer-events-none"
        preview
        @failed="theme.backgroundFailure = $event"
      />
      <IconLucideImage v-else class="size-6 text-on-surface-variant/50" />
    </div>
    <SButton
      variant="secondary"
      size="small"
      circle
      :loading="picking"
      :title="
        theme.imageBackground.src
          ? t('settings.backgroundImage.replace')
          : t('settings.backgroundImage.select')
      "
      @click="handlePick"
    >
      <template #icon><IconLucideImagePlus /></template>
    </SButton>
    <SButton
      v-if="theme.imageBackground.src"
      variant="ghost"
      :disabled="picking"
      size="small"
      circle
      :title="t('settings.backgroundImage.clear')"
      @click="handleClear"
    >
      <template #icon><IconLucideX /></template>
    </SButton>
  </div>
  <p v-if="theme.backgroundFailure" role="status" class="max-w-72 text-sm text-on-surface-variant">
    {{ t(`settings.backgroundImage.${theme.backgroundFailure}Failed`) }}
  </p>
</template>
