<script setup lang="ts">
import type { AudioStreamInfo } from "@shared/types/player";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";
import { useSettingsStore } from "@/stores/settings";
import {
  formatBitDepth,
  formatBitRate,
  formatChannels,
  formatSampleRate,
  getLoadedAudioQuality,
  getQualityLevel,
  getTrackFileSize,
  hasKnownQualityInfo,
} from "@/utils/quality";
import { formatFileSize } from "@/utils/format";

const { t } = useI18n();
const media = useMediaStore();
const status = useStatusStore();
const settings = useSettingsStore();

/** 从原生音频引擎读取的真实流与硬件参数 */
const streamInfo = ref<AudioStreamInfo | null>(null);

/** 获取底层真实流信息 */
const fetchStreamInfo = async () => {
  const activeSource = status.currentSource;
  streamInfo.value = null;
  if (!activeSource || status.trackLoading) return;
  try {
    const res = await window.api.player.getStreamInfo();
    if (status.currentSource === activeSource && res?.success && res.data) {
      streamInfo.value = res.data;
    }
  } catch {
    streamInfo.value = null;
  }
};

// 弹窗打开或播放状态变化时刷新真实底层数据
watch(
  () => [
    status.audioInfoOpen,
    status.state,
    status.currentSource,
    status.trackLoading,
    media.track?.id,
  ],
  ([open]) => {
    if (open) {
      void fetchStreamInfo();
    }
  },
  { immediate: true },
);

/** 只有已经加载并正在播放/暂停的音轨才可视为当前真实音源；防止切歌时显示上首参数。 */
const hasLoadedSource = computed(
  () =>
    !status.trackLoading &&
    Boolean(status.currentSource) &&
    (status.state === "playing" || status.state === "paused"),
);
const quality = computed(() =>
  hasLoadedSource.value
    ? getLoadedAudioQuality(media.track?.quality, media.detail?.quality)
    : undefined,
);

/** 当前音源所属平台 */
const sourceProviderText = computed(() => {
  switch (media.track?.source) {
    case "ytmusic":
      return "YouTube Music";
    case "netease":
      return status.currentSource && !/^https?:\/\//i.test(status.currentSource)
        ? "网易云 · " + t("quality.sourceCached")
        : "网易云音乐";
    case "qqmusic":
      return "QQ Music";
    case "kugou":
      return "酷狗音乐";
    case "local":
      return t("quality.sourceLocal");
    case "streaming":
      return t("quality.sourceStreaming");
    case "plugin":
      return t("quality.sourcePlugin");
    default:
      return "--";
  }
});

/** 编码格式 */
const codecText = computed(() => quality.value?.codec?.toUpperCase() || "--");

/** 音质档位文案 */
const qualityTierText = computed(() =>
  hasKnownQualityInfo(quality.value) && media.track?.source !== "ytmusic"
    ? t(`settings.songLevel.${getQualityLevel(quality.value)}`)
    : "--",
);

/** 当前实际加载音源的精确文件大小（未得到可靠响应时明确显示未知）。 */
const fileSizeText = computed(() => {
  if (!hasLoadedSource.value) return "--";
  const bytes = getTrackFileSize(media.track);
  return bytes ? formatFileSize(bytes) : "--";
});

/** 核心参数小卡片数据 */
/** 四个一眼能看懂的音源指标；详细声道/码率及硬件参数继续在下方展示。 */
const coreCards = computed(() => {
  const current = quality.value;
  const rate = hasLoadedSource.value
    ? formatSampleRate(streamInfo.value?.sourceSampleRate || current?.sampleRate)
    : "--";
  const bits = hasLoadedSource.value
    ? formatBitDepth(streamInfo.value?.sourceBits || current?.bitsPerSample)
    : "--";
  return [
    {
      label: t("quality.sourceProvider"),
      value: hasLoadedSource.value ? sourceProviderText.value : "--",
    },
    { label: t("quality.codec"), value: codecText.value },
    {
      label: t("quality.sourceResolution"),
      value: rate === "--" && bits === "--" ? "--" : rate + " / " + bits,
    },
    { label: t("quality.fileSize"), value: fileSizeText.value },
  ];
});
/** 当前生效的物理输出设备名称 */
const currentDeviceName = computed(() => {
  if (streamInfo.value?.deviceName) {
    return streamInfo.value.deviceName;
  }
  const selectedDeviceId = settings.player.outputDevice;
  if (!selectedDeviceId) {
    const defaultDevice = status.outputDevices.find((device) => device.isDefault);
    return defaultDevice?.name
      ? `${t("settings.outputDevice.default")} (${defaultDevice.name})`
      : t("settings.outputDevice.default");
  }
  const matchedDevice = status.outputDevices.find((device) => device.id === selectedDeviceId);
  return matchedDevice?.name || t("settings.outputDevice.default");
});

/** 当前音频输出模式 */
const isExclusive = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isExclusive;
  }
  return settings.system.player.audioOutputMode === "exclusive";
});
const outputModeText = computed(() => {
  return isExclusive.value
    ? t("settings.audioOutputMode.exclusive")
    : t("settings.audioOutputMode.shared");
});

/** 重采样状态 */
const isResampling = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isResampling;
  }
  return !isExclusive.value;
});
const resamplingStatusText = computed(() => {
  return isResampling.value ? t("common.enabled") : t("common.disabled");
});

/** 均衡器状态 */
const isEqualizerEnabled = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isEqualizerActive;
  }
  return settings.system.player.equalizer?.enabled ?? false;
});
const equalizerStatusText = computed(() => {
  return isEqualizerEnabled.value ? t("common.enabled") : t("common.disabled");
});

/** 变速变调状态 */
const isTempoActive = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isTempoActive;
  }
  return (status.speed ?? 1.0) !== 1.0;
});
const tempoPitchStatusText = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isTempoActive ? `${streamInfo.value.speed}x` : t("common.disabled");
  }
  return isTempoActive.value ? `${status.speed}x` : t("common.disabled");
});

/** 音量均衡状态 */
const isNormalizationEnabled = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isNormalizationActive;
  }
  return settings.system.player.loudnessNormalization ?? false;
});
const loudnessNormalizationText = computed(() => {
  return isNormalizationEnabled.value ? t("common.enabled") : t("common.disabled");
});

/** 输出限幅器状态 */
const isLimiterActive = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isLimiterActive;
  }
  return isEqualizerEnabled.value || isTempoActive.value || isNormalizationEnabled.value;
});
const limiterStatusText = computed(() => {
  return isLimiterActive.value ? t("common.enabled") : t("common.disabled");
});

interface InfoItem {
  label: string;
  value: string;
  colSpan?: boolean;
}

interface InfoSection {
  title: string;
  items: InfoItem[];
}

/** 分类参数列表：原始音源与硬件输出严格分开展示。 */
const sections = computed<InfoSection[]>(() => {
  const currentQuality = quality.value;
  const currentStream = hasLoadedSource.value ? streamInfo.value : null;
  const sourceItems: InfoItem[] = [
    { label: t("quality.sourceProvider"), value: sourceProviderText.value, colSpan: true },
    { label: t("quality.tier"), value: qualityTierText.value },
    { label: t("quality.codec"), value: codecText.value },
    {
      label: t("quality.sampleRate"),
      value: formatSampleRate(currentStream?.sourceSampleRate || currentQuality?.sampleRate),
    },
    {
      label: t("quality.bitDepth"),
      value: formatBitDepth(currentStream?.sourceBits || currentQuality?.bitsPerSample),
    },
    { label: t("quality.bitRate"), value: formatBitRate(currentQuality?.bitRate) },
    { label: t("quality.channels"), value: formatChannels(currentQuality?.channels, t) },
    { label: t("quality.fileSize"), value: fileSizeText.value },
  ];
  const outputItems: InfoItem[] = [
    { label: t("quality.outputMode"), value: outputModeText.value },
    { label: t("quality.resampling"), value: resamplingStatusText.value },
    { label: t("settings.outputDevice.label"), value: currentDeviceName.value, colSpan: true },
  ];
  return [
    {
      title: t("quality.sourceSection"),
      items: sourceItems,
    },
    {
      title: t("quality.outputSection"),
      items: outputItems,
    },
    {
      title: t("quality.dspSection"),
      items: [
        { label: t("equalizer.title"), value: equalizerStatusText.value },
        { label: t("quality.tempoPitch"), value: tempoPitchStatusText.value },
        {
          label: t("settings.loudnessNormalization.label"),
          value: loudnessNormalizationText.value,
        },
        { label: t("quality.limiter"), value: limiterStatusText.value },
      ],
    },
  ];
});
</script>

<template>
  <SDialog
    v-model:open="status.audioInfoOpen"
    :title="t('quality.outputInfo')"
    width="460px"
    destroy-on-close
  >
    <div class="flex flex-col gap-4">
      <div class="grid grid-cols-4 gap-2">
        <SCard
          v-for="card in coreCards"
          :key="card.label"
          size="small"
          radius="lg"
          variant="settings"
          class="flex flex-col items-center justify-center text-center"
        >
          <span class="text-xs text-on-surface-variant truncate w-full">
            {{ card.label }}
          </span>
          <span class="text-sm font-semibold text-on-surface tabular-nums mt-0.5 truncate w-full">
            {{ card.value }}
          </span>
        </SCard>
      </div>
      <!-- 分组参数信息 -->
      <section v-for="section in sections" :key="section.title" class="flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <span class="w-1 h-3 rounded-full bg-primary" />
          <h4 class="text-sm font-semibold text-on-surface tracking-wide">
            {{ section.title }}
          </h4>
        </div>
        <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-on-surface-variant">
          <div
            v-for="item in section.items"
            :key="item.label"
            class="flex items-center gap-2 min-w-0"
            :class="item.colSpan && 'col-span-2'"
          >
            <span class="shrink-0 text-on-surface-variant">{{ item.label }}</span>
            <span class="text-on-surface font-medium truncate" :title="item.value">
              {{ item.value }}
            </span>
          </div>
        </div>
      </section>
    </div>

    <template #footer="{ close }">
      <SButton variant="secondary" @click="close">{{ t("common.close") }}</SButton>
    </template>
  </SDialog>
</template>
