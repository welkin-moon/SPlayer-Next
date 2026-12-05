<script setup lang="ts">
import { parseBackgroundUrl } from "@shared/utils/background";
import { buildBackgroundHtml } from "@/utils/backgroundHtml";

const props = defineProps<{ src: string; preview?: boolean }>();
const emit = defineEmits<{ failed: [kind: "file" | "video"] }>();
const { t } = useI18n();
const kind = parseBackgroundUrl(props.src)?.kind;
const html = shallowRef("");
const video = ref<HTMLVideoElement>();
const failed = ref(false);
const visibility = useDocumentVisibility();
const reducedMotion = usePreferredReducedMotion();

onMounted(async () => {
  if (!kind) {
    emit("failed", "file");
    return;
  }
  if (kind !== "html") return;
  try {
    const source = await window.api.theme.readBackgroundHtml(props.src);
    if (source === null) emit("failed", "file");
    else html.value = buildBackgroundHtml(source);
  } catch {
    emit("failed", "file");
  }
});

watchEffect((onCleanup) => {
  const element = video.value;
  if (
    !element ||
    props.preview ||
    visibility.value !== "visible" ||
    reducedMotion.value === "reduce"
  )
    return;
  element.muted = true;
  void element.play().catch(() => {});
  onCleanup(() => element.pause());
});

/**
 * 将缺失文件或无法解码的视频反馈给当前界面
 * @param kind - 失败的媒体类型
 */
const reportFailure = (kind: "file" | "video"): void => {
  failed.value = true;
  emit("failed", kind);
};

onBeforeUnmount(() => {
  const element = video.value;
  if (!element) return;
  element.pause();
  element.removeAttribute("src");
  element.load();
});
</script>

<template>
  <img
    v-if="kind === 'image' && !failed"
    :src="src"
    class="w-full h-full object-cover select-none"
    decoding="async"
    draggable="false"
    alt=""
    @error="reportFailure('file')"
  />
  <video
    v-else-if="kind === 'video' && !failed"
    ref="video"
    :src="src"
    class="w-full h-full object-cover"
    aria-hidden="true"
    preload="metadata"
    muted
    playsinline
    loop
    @error="reportFailure('video')"
  />
  <iframe
    v-else-if="kind === 'html' && html"
    :srcdoc="html"
    :title="t('settings.backgroundImage.label')"
    sandbox=""
    referrerpolicy="no-referrer"
    tabindex="-1"
    class="block w-full h-full border-0 pointer-events-none"
  />
</template>
