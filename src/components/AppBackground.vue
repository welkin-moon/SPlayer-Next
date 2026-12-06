<script setup lang="ts">
import { useThemeStore } from "@/stores/theme";
import { parseBackgroundUrl } from "@shared/utils/background";

const theme = useThemeStore();
const { t } = useI18n();
const asset = computed(() => parseBackgroundUrl(theme.imageBackground.src));

const mediaStyle = computed(() => ({
  filter:
    asset.value?.kind === "image" && theme.imageBackground.blur > 0
      ? `blur(${theme.imageBackground.blur}px)`
      : undefined,
  transform: asset.value?.kind === "html" ? undefined : `scale(${theme.imageBackground.scale})`,
}));
</script>

<template>
  <div
    v-if="theme.effectiveStyle === 'image'"
    class="fixed inset-0 -z-10 pointer-events-none overflow-hidden"
  >
    <div v-if="theme.backgroundFailure" class="absolute inset-0 bg-surface" />
    <BackgroundMedia
      v-else
      :key="theme.imageBackground.src"
      :src="theme.imageBackground.src"
      :style="mediaStyle"
      @failed="theme.backgroundFailure = $event"
    />
    <div
      class="absolute inset-0 bg-black transition-opacity"
      :style="{ opacity: theme.imageBackground.dim }"
    />
    <p v-if="theme.backgroundFailure" role="status" class="sr-only">
      {{ t(`settings.backgroundImage.${theme.backgroundFailure}Failed`) }}
    </p>
  </div>
</template>
