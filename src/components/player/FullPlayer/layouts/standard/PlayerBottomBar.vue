<script setup lang="ts">
import type { QualityLevel } from "@/utils/quality";
import { useStatusStore } from "@/stores/status";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { useFavorite } from "@/composables/useFavorite";
import { useDownload, buildDownloadQualityItems } from "@/composables/useDownload";
import { useTrackMenu } from "@/composables/useTrackMenu";
import { usePlaylistPicker } from "@/composables/usePlaylistPicker";
import { useTimeFormat } from "@/composables/useTimeFormat";
import { useProgressLyric } from "@/composables/useProgressLyric";
import * as player from "@/core/player";
import { setPlayerExpanded } from "@/services/playerTransition";
import { useFullPlayer } from "../../context";

const status = useStatusStore();
const media = useMediaStore();
const settings = useSettingsStore();
const fav = useFavorite();
const { enqueue: enqueueDownload } = useDownload();
const { t } = useI18n();
const { isPlaying, isLoading, position, duration, repeatMode, shuffleMode, heartMode, fmMode } =
  storeToRefs(status);
const { immersive, onBarEnter, onBarLeave } = useFullPlayer();

const { timeDisplay, toggleTimeFormat } = useTimeFormat();
const { snapToNearestLyric } = useProgressLyric();

/** 加载中的歌曲使用队列当前项兜底 */
const displayTrack = computed(() => media.track ?? status.currentTrack);
const hasTrack = computed(() => !!displayTrack.value);

const canDownload = computed(
  () =>
    !!displayTrack.value &&
    displayTrack.value.source !== "local" &&
    displayTrack.value.source !== "plugin" &&
    settings.system.download.enabled,
);

/** 全屏标准布局同样提供单次音质播放入口，沿用歌曲菜单的列表与实际取址动作。 */
const {
  items: trackMenuItems,
  handleSelect: onTrackMenuSelect,
  menuOpen,
} = useTrackMenu(
  computed(() => displayTrack.value),
  { hidePlayActions: true },
);
const playQualityItems = computed(
  () =>
    trackMenuItems.value.find((item) => item.key === "playQuality" && item.show)?.children ?? [],
);

const downloadQualityItems = computed(() =>
  buildDownloadQualityItems(
    t("download.qualityDefault"),
    "",
    displayTrack.value,
    settings.system.download.quality,
  ),
);

const compactItems = computed(() => [
  { key: "source", label: t("songList.context.sourceAggregate") },
  {
    key: "playQuality",
    label: t("songList.context.playQuality"),
    children: playQualityItems.value,
  },
  {
    key: "downloadQuality",
    label: t("download.title"),
    show: canDownload.value,
    children: downloadQualityItems.value.map((item) => ({ ...item, key: "download:" + item.key })),
  },
]);

const onDownloadSelect = (key: string): void => {
  if (!displayTrack.value) return;
  void enqueueDownload(displayTrack.value, key ? { quality: key as QualityLevel } : {});
};

const onSeekDragEnd = (value: number): void => {
  player.seek(snapToNearestLyric(value));
};

const {
  open: pickerOpen,
  tracks: pickerTracks,
  mode: pickerMode,
  openPicker,
} = usePlaylistPicker();

const showComments = (): void => {
  if (displayTrack.value) status.showComments(displayTrack.value);
};

/** 打开当前歌曲的聚合音源切换弹窗 */
const showSourceAggregate = (): void => {
  if (displayTrack.value) status.showSourceAggregate(displayTrack.value);
};
/**
 * 执行窄屏菜单中的音源、播放或下载操作
 * @param key - 菜单项标识
 */
const onCompactSelect = (key: string): void => {
  if (key === "source") showSourceAggregate();
  else if (key.startsWith("download:")) onDownloadSelect(key.slice("download:".length));
  else void onTrackMenuSelect(key);
};
</script>

<template>
  <div
    data-player-layout="bottom-bar"
    class="absolute bottom-0 inset-x-0 h-20 lt-sm:h-17 z-10 flex items-center gap-2 md:gap-4 px-3 md:px-4 transition-opacity duration-400"
    :class="immersive ? 'opacity-0 pointer-events-none' : 'opacity-100'"
    @mouseenter="onBarEnter"
    @mouseleave="onBarLeave"
  >
    <div class="flex-1 min-w-0 flex items-center justify-start gap-1 md:gap-2">
      <SButton
        class="shrink-0"
        type="cover"
        variant="ghost"
        size="large"
        circle
        @click="setPlayerExpanded(false)"
      >
        <template #icon><IconLucideChevronDown /></template>
      </SButton>
      <SButton
        v-if="displayTrack?.source !== 'plugin'"
        class="shrink-0"
        type="cover"
        variant="ghost"
        size="large"
        circle
        :disabled="!hasTrack || !fav.isSupported(displayTrack)"
        @click="fav.toggle(displayTrack)"
      >
        <template #icon>
          <SIconSwap :active="fav.isLiked(displayTrack)">
            <template #on><IconMaterialSymbolsFavoriteRounded /></template>
            <template #off><IconMaterialSymbolsFavoriteOutlineRounded /></template>
          </SIconSwap>
        </template>
      </SButton>
      <SButton
        class="shrink-0 lt-md:hidden"
        type="cover"
        variant="ghost"
        size="large"
        circle
        :disabled="!hasTrack"
        @click="showComments"
      >
        <template #icon><IconLucideMessageCircle /></template>
      </SButton>
      <div v-if="playQualityItems.length || canDownload" class="md:hidden">
        <SDropdownMenu
          :items="compactItems"
          cover
          side="top"
          align="start"
          @update:open="menuOpen = $event"
          @select="onCompactSelect"
        >
          <template #trigger>
            <SButton type="cover" variant="ghost" circle :title="t('songList.context.playQuality')">
              <template #icon><IconLucideMoreHorizontal /></template>
            </SButton>
          </template>
        </SDropdownMenu>
      </div>
      <SButton
        :class="playQualityItems.length || canDownload ? 'lt-md:hidden' : undefined"
        type="cover"
        variant="ghost"
        size="large"
        circle
        :disabled="!hasTrack"
        :title="t('songList.context.sourceAggregate')"
        @click="showSourceAggregate"
      >
        <template #icon><IconLucideLayers /></template>
      </SButton>
      <SButton
        v-if="displayTrack?.source === 'local' || displayTrack?.source === 'netease'"
        class="shrink-0 lt-md:hidden"
        type="cover"
        variant="ghost"
        size="large"
        circle
        @click="displayTrack && openPicker([displayTrack])"
      >
        <template #icon><IconLucideListPlus /></template>
      </SButton>
      <div v-if="playQualityItems.length" class="contents lt-md:hidden">
        <SDropdownMenu
          :items="playQualityItems"
          cover
          side="top"
          align="start"
          @select="onTrackMenuSelect"
          @update:open="menuOpen = $event"
        >
          <template #trigger>
            <SButton
              class="shrink-0"
              type="cover"
              variant="ghost"
              size="large"
              circle
              :title="t('songList.context.playQuality')"
            >
              <template #icon><IconLucidePlay /></template>
            </SButton>
          </template>
        </SDropdownMenu>
      </div>
      <div v-if="canDownload" class="contents lt-md:hidden">
        <SDropdownMenu
          :items="downloadQualityItems"
          cover
          side="top"
          align="start"
          @select="onDownloadSelect"
        >
          <template #trigger>
            <SButton class="shrink-0" type="cover" variant="ghost" size="large" circle>
              <template #icon><IconLucideDownload /></template>
            </SButton>
          </template>
        </SDropdownMenu>
      </div>
    </div>
    <div class="shrink-0 flex flex-col items-center gap-1 w-[clamp(220px,35%,480px)] min-w-0">
      <div class="flex items-center gap-1.5 sm:gap-3">
        <SButton
          class="lt-xs:hidden"
          type="cover"
          variant="ghost"
          circle
          @click="
            fmMode
              ? player.dislikeFmTrack()
              : heartMode
                ? player.exitHeartMode()
                : player.toggleShuffleMode()
          "
        >
          <template #icon>
            <IconLucideHeartOff v-if="fmMode" />
            <IconSpHeartMode v-else-if="heartMode" />
            <IconLucideShuffle v-else-if="shuffleMode === 'on'" />
            <IconSpPlayOrder v-else />
          </template>
        </SButton>
        <SButton
          type="cover"
          variant="ghost"
          circle
          :disabled="!hasTrack || fmMode"
          @click="player.prevTrack()"
        >
          <template #icon><IconLucideSkipBack /></template>
        </SButton>
        <SButton
          type="cover"
          variant="secondary"
          size="large"
          circle
          :loading="isLoading"
          :disabled="!hasTrack && !isLoading"
          @click="player.togglePlay()"
        >
          <template #icon>
            <SIconSwap :active="isPlaying">
              <template #on><IconLucidePause /></template>
              <template #off><IconLucidePlay /></template>
            </SIconSwap>
          </template>
        </SButton>
        <SButton
          type="cover"
          variant="ghost"
          circle
          :disabled="!hasTrack"
          @click="player.nextTrack()"
        >
          <template #icon><IconLucideSkipForward /></template>
        </SButton>
        <SButton
          type="cover"
          variant="ghost"
          circle
          :disabled="fmMode"
          :class="['lt-xs:hidden', fmMode ? 'opacity-40' : 'opacity-100']"
          @click="player.cycleRepeatMode()"
        >
          <template #icon>
            <IconLucideInfinity v-if="fmMode" />
            <IconLucideRepeat1 v-else-if="repeatMode === 'one'" />
            <IconLucideRepeat v-else />
          </template>
        </SButton>
      </div>
      <div class="flex items-center gap-1.5 sm:gap-2 w-full">
        <span
          class="text-xs text-cover/50 tabular-nums min-w-8 sm:min-w-9 text-center cursor-pointer px-1 sm:px-1.5 py-0.5 rounded-md transition-colors hover:bg-cover/10"
          @click="toggleTimeFormat"
        >
          {{ timeDisplay[0] }}
        </span>
        <SSlider
          :model-value="position"
          :glow="status.transitioning"
          :min="0"
          :max="duration"
          :step="100"
          :always-show-thumb="false"
          cover
          class="flex-1"
          @drag-end="onSeekDragEnd"
        />
        <span
          class="text-xs text-cover/50 tabular-nums min-w-8 sm:min-w-9 text-center cursor-pointer px-1 sm:px-1.5 py-0.5 rounded-md transition-colors hover:bg-cover/10"
          @click="toggleTimeFormat"
        >
          {{ timeDisplay[1] }}
        </span>
      </div>
    </div>
    <div class="flex-1 min-w-0 flex items-center justify-end">
      <Toolbar cover />
    </div>
  </div>
  <PlaylistPickerDialog v-model:open="pickerOpen" :mode="pickerMode" :tracks="pickerTracks" />
</template>
