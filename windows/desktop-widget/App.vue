<script setup lang="ts">
import type { DesktopWidgetSettings } from "@shared/types/settings";
import type { LyricLine } from "lyric-kit";
import { pickPrimaryIndex } from "lyric-kit";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { formatArtists } from "@shared/utils/track";
import DEFAULT_COVER from "@/assets/images/song.jpg";
import { VOLUME_STEP, volumeGainToPosition, volumePositionToGain } from "@/utils/volume";
import { useNowPlayingSync } from "@windows/shared/composables/useNowPlayingSync";
import { useWidgetDrag } from "./composables/useWidgetDrag";

const config = reactive<DesktopWidgetSettings>({
  ...defaultSystemConfig.desktopWidget,
});

const { track, lyric, playing, primaryIndex, position, liked, volume } = useNowPlayingSync({
  pickIndex: pickPrimaryIndex,
  logTag: "desktop-widget",
});

const { onRootPointerDown } = useWidgetDrag(() => config.locked);

/** 进度条拖拽状态 */
const progressTrackRef = ref<HTMLElement | null>(null);
const scrubbing = ref(false);
const scrubMs = ref(0);
let scrubPointerId = -1;

/** 音量滚轮瞬时提示 */
const volumeHudVisible = ref(false);
let volumeHudTimer: ReturnType<typeof setTimeout> | null = null;

/** 将毫秒格式化为 mm:ss */
const formatTime = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
};

/** 拼接单行歌词文本 */
const getLineText = (line: LyricLine | undefined): string =>
  line ? line.words.map((w) => w.word).join("") : "";

const coverSrc = computed<string>(() => track.value?.cover || DEFAULT_COVER);
const titleText = computed<string>(() => track.value?.title || "SPlayer-Nexts");
const artistText = computed<string>(() =>
  track.value ? formatArtists(track.value.artists) || "Unknown Artist" : "Ready to play",
);
const durationMs = computed<number>(() => Math.max(0, track.value?.duration ?? 0));
const displayPositionMs = computed<number>(() => {
  const raw = scrubbing.value ? scrubMs.value : position.value;
  if (durationMs.value <= 0) return 0;
  return Math.max(0, Math.min(durationMs.value, raw));
});
const progressPercent = computed<number>(() =>
  durationMs.value > 0 ? (displayPositionMs.value / durationMs.value) * 100 : 0,
);
const volumePercent = computed<number>(() => Math.round(volumeGainToPosition(volume.value) * 100));

/** 标准卡片单行同步歌词 */
const activeLyricText = computed<string>(() => {
  if (!config.showLyric || !track.value) return "";
  const idx = primaryIndex.value;
  if (idx < 0 || lyric.value.length === 0) return "";
  const line = lyric.value[idx];
  if (!line) return "";
  if (config.showTranslation && line.translatedLyric) {
    return `${getLineText(line)} · ${line.translatedLyric}`;
  }
  return getLineText(line);
});

/** 大卡片三行歌词窗口（上一行 / 当前行 / 下一行） */
const largeLyricRows = computed<Array<{ key: string; text: string; active: boolean }>>(() => {
  if (!config.showLyric || !track.value || lyric.value.length === 0) return [];
  const idx = primaryIndex.value;
  if (idx < 0) {
    return lyric.value.slice(0, 3).map((line, i) => ({
      key: `intro-${i}`,
      text: getLineText(line),
      active: i === 0,
    }));
  }
  const rows: Array<{ key: string; text: string; active: boolean }> = [];
  const current = lyric.value[idx];
  const prev = idx > 0 ? lyric.value[idx - 1] : undefined;
  const next = idx + 1 < lyric.value.length ? lyric.value[idx + 1] : undefined;

  if (prev) {
    rows.push({ key: `l-${idx - 1}`, text: getLineText(prev), active: false });
  }
  if (current) {
    rows.push({ key: `l-${idx}`, text: getLineText(current), active: true });
    if (config.showTranslation && current.translatedLyric) {
      rows.push({ key: `t-${idx}`, text: current.translatedLyric, active: false });
    }
  }
  if (next && rows.length < 3) {
    rows.push({ key: `l-${idx + 1}`, text: getLineText(next), active: false });
  }
  return rows;
});

/** 卡片根样式变量，根据主题和不透明度动态计算背景层次 */
const cardStyle = computed<Record<string, string>>(() => {
  const alpha = Math.max(0.4, Math.min(1, config.opacity));
  if (config.theme === "light") {
    return {
      "--widget-bg": `rgba(248, 250, 252, ${alpha})`,
      "--widget-border": "rgba(15, 23, 42, 0.12)",
      "--widget-fg": "#0f172a",
      "--widget-muted": "rgba(15, 23, 42, 0.62)",
      "--widget-soft": "rgba(15, 23, 42, 0.08)",
      "--widget-soft-hover": "rgba(15, 23, 42, 0.14)",
      "--widget-accent": "#ef4444",
      "--widget-primary-bg": "#0f172a",
      "--widget-primary-fg": "#f8fafc",
      "--widget-track": "rgba(15, 23, 42, 0.16)",
      "--widget-fill": "#0f172a",
    };
  }
  if (config.theme === "cover") {
    return {
      "--widget-bg": `rgba(18, 20, 26, ${Math.max(0.42, alpha * 0.72)})`,
      "--widget-border": "rgba(255, 255, 255, 0.16)",
      "--widget-fg": "#f8fafc",
      "--widget-muted": "rgba(248, 250, 252, 0.72)",
      "--widget-soft": "rgba(255, 255, 255, 0.12)",
      "--widget-soft-hover": "rgba(255, 255, 255, 0.2)",
      "--widget-accent": "#fb7185",
      "--widget-primary-bg": "rgba(255, 255, 255, 0.94)",
      "--widget-primary-fg": "#0f172a",
      "--widget-track": "rgba(255, 255, 255, 0.24)",
      "--widget-fill": "#ffffff",
    };
  }
  return {
    "--widget-bg": `rgba(22, 24, 30, ${alpha})`,
    "--widget-border": "rgba(255, 255, 255, 0.12)",
    "--widget-fg": "#f8fafc",
    "--widget-muted": "rgba(248, 250, 252, 0.64)",
    "--widget-soft": "rgba(255, 255, 255, 0.09)",
    "--widget-soft-hover": "rgba(255, 255, 255, 0.16)",
    "--widget-accent": "#fb7185",
    "--widget-primary-bg": "#f8fafc",
    "--widget-primary-fg": "#0f172a",
    "--widget-track": "rgba(255, 255, 255, 0.18)",
    "--widget-fill": "#f8fafc",
  };
});

/** 点击专辑封面还原并聚焦主窗口 */
const focusMain = (): void => {
  void window.api.system.focusMainWindow();
};

/** 派发播放控制指令 */
const dispatchPlayer = (type: "prev" | "play" | "pause" | "next" | "toggleLike"): void => {
  window.api.player.dispatch(type);
};

/** 切换播放或暂停 */
const togglePlay = (): void => {
  dispatchPlayer(playing.value ? "pause" : "play");
};

/** 切换位置锁定 */
const toggleLock = (): void => {
  const next = !config.locked;
  config.locked = next;
  void window.api.config.set("desktopWidget.locked", next);
};

/** 弹出小组件右键菜单 */
const openContextMenu = (): void => {
  window.api.desktopWidget.showContextMenu();
};

/** 按指针位置换算目标进度毫秒数 */
const computeSeekMsFromClientX = (clientX: number): number => {
  const el = progressTrackRef.value;
  if (!el || durationMs.value <= 0) return 0;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * durationMs.value);
};

/** 进度条按下开始拖拽定位 */
const onProgressPointerDown = (event: PointerEvent): void => {
  if (event.button !== 0 || durationMs.value <= 0) return;
  const el = progressTrackRef.value;
  if (!el) return;
  scrubbing.value = true;
  scrubMs.value = computeSeekMsFromClientX(event.clientX);
  scrubPointerId = event.pointerId;
  try {
    el.setPointerCapture(event.pointerId);
  } catch {}
  event.stopPropagation();
};

/** 进度条拖拽移动 */
const onProgressPointerMove = (event: PointerEvent): void => {
  if (!scrubbing.value) return;
  scrubMs.value = computeSeekMsFromClientX(event.clientX);
};

/** 进度条释放提交 seek */
const onProgressPointerUp = (event: PointerEvent): void => {
  if (!scrubbing.value) return;
  const targetMs = computeSeekMsFromClientX(event.clientX);
  scrubbing.value = false;
  const el = progressTrackRef.value;
  if (el && scrubPointerId !== -1) {
    try {
      el.releasePointerCapture(scrubPointerId);
    } catch {}
  }
  scrubPointerId = -1;
  position.value = targetMs;
  window.api.player.dispatch("seekTo", { position: targetMs });
};

/** 滚轮调节播放器音量并展示瞬时音量提示 */
const onWidgetWheel = (event: WheelEvent): void => {
  if (event.deltaY === 0) return;
  const direction = event.deltaY < 0 ? 1 : -1;
  const curPos = volumeGainToPosition(volume.value);
  const nextGain = volumePositionToGain(curPos + direction * VOLUME_STEP);
  volume.value = nextGain;
  window.api.player.dispatch("setVolume", { volume: nextGain });
  volumeHudVisible.value = true;
  if (volumeHudTimer !== null) clearTimeout(volumeHudTimer);
  volumeHudTimer = setTimeout(() => {
    volumeHudVisible.value = false;
    volumeHudTimer = null;
  }, 1200);
};

let offConfigChange: (() => void) | null = null;

onMounted(async () => {
  try {
    const initial = (await window.api.config.get("desktopWidget")) as
      Partial<DesktopWidgetSettings> | undefined;
    if (initial) Object.assign(config, initial);
  } catch (error) {
    console.error("[desktop-widget] failed to load config", error);
  }

  offConfigChange = window.api.desktopWidget.onConfigChange((next) => {
    Object.assign(config, next);
  });
});

onBeforeUnmount(() => {
  offConfigChange?.();
  offConfigChange = null;
  if (volumeHudTimer !== null) {
    clearTimeout(volumeHudTimer);
    volumeHudTimer = null;
  }
});
</script>

<template>
  <div
    class="widget-shell"
    :class="[`preset-${config.preset}`, `theme-${config.theme}`, { locked: config.locked }]"
    :style="cardStyle"
    @pointerdown="onRootPointerDown"
    @contextmenu.prevent="openContextMenu"
    @wheel.prevent="onWidgetWheel"
  >
    <img
      v-if="config.theme === 'cover'"
      class="cover-backdrop"
      :src="coverSrc"
      alt=""
      decoding="async"
    />
    <div class="widget-surface">
      <div v-if="volumeHudVisible" class="volume-hud">
        <IconLucideVolumeX v-if="volumePercent === 0" class="hud-icon" />
        <IconLucideVolume1 v-else-if="volumePercent < 50" class="hud-icon" />
        <IconLucideVolume2 v-else class="hud-icon" />
        <span>{{ volumePercent }}%</span>
      </div>

      <template v-if="config.preset === 'compact'">
        <div class="compact-body">
          <button
            type="button"
            class="cover-btn compact-cover widget-interactive"
            @click="focusMain"
          >
            <img :src="coverSrc" alt="" decoding="async" />
            <span class="cover-overlay">
              <IconLucideExternalLink class="overlay-icon" />
            </span>
          </button>

          <div class="meta-col">
            <div class="track-title">{{ titleText }}</div>
            <div class="track-artist">{{ artistText }}</div>
          </div>

          <div class="compact-controls widget-interactive">
            <button
              type="button"
              class="icon-btn"
              :class="{ liked }"
              :disabled="!track"
              @click="dispatchPlayer('toggleLike')"
            >
              <IconLucideHeart class="ctrl-icon" :class="{ 'heart-filled': liked }" />
            </button>
            <button type="button" class="icon-btn" @click="dispatchPlayer('prev')">
              <IconLucideSkipBack class="ctrl-icon" />
            </button>
            <button type="button" class="play-btn" @click="togglePlay">
              <IconLucidePause v-if="playing" class="ctrl-icon" />
              <IconLucidePlay v-else class="ctrl-icon play-offset" />
            </button>
            <button type="button" class="icon-btn" @click="dispatchPlayer('next')">
              <IconLucideSkipForward class="ctrl-icon" />
            </button>
            <button v-if="config.locked" type="button" class="mini-btn active" @click="toggleLock">
              <IconLucideLock class="mini-icon" />
            </button>
          </div>
        </div>

        <div
          ref="progressTrackRef"
          class="compact-progress widget-interactive"
          @pointerdown="onProgressPointerDown"
          @pointermove="onProgressPointerMove"
          @pointerup="onProgressPointerUp"
          @pointercancel="onProgressPointerUp"
        >
          <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
        </div>
      </template>

      <template v-else-if="config.preset === 'medium'">
        <div class="medium-header">
          <button
            type="button"
            class="cover-btn medium-cover widget-interactive"
            @click="focusMain"
          >
            <img :src="coverSrc" alt="" decoding="async" />
            <span class="cover-overlay">
              <IconLucideExternalLink class="overlay-icon" />
            </span>
          </button>

          <div class="meta-col">
            <div class="track-title">{{ titleText }}</div>
            <div class="track-artist">{{ artistText }}</div>
            <div v-if="activeLyricText" class="lyric-single">{{ activeLyricText }}</div>
          </div>

          <div class="utility-col widget-interactive">
            <button
              type="button"
              class="mini-btn"
              :class="{ active: config.locked }"
              @click="toggleLock"
            >
              <IconLucideLock v-if="config.locked" class="mini-icon" />
              <IconLucideUnlock v-else class="mini-icon" />
            </button>
            <button type="button" class="mini-btn" @click="openContextMenu">
              <IconLucideMoreHorizontal class="mini-icon" />
            </button>
          </div>
        </div>

        <div class="progress-block widget-interactive">
          <div
            ref="progressTrackRef"
            class="progress-bar"
            @pointerdown="onProgressPointerDown"
            @pointermove="onProgressPointerMove"
            @pointerup="onProgressPointerUp"
            @pointercancel="onProgressPointerUp"
          >
            <div class="progress-track">
              <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
            </div>
          </div>
          <div class="time-row">
            <span>{{ formatTime(displayPositionMs) }}</span>
            <span>{{ formatTime(durationMs) }}</span>
          </div>
        </div>

        <div class="transport-row widget-interactive">
          <button
            type="button"
            class="icon-btn"
            :class="{ liked }"
            :disabled="!track"
            @click="dispatchPlayer('toggleLike')"
          >
            <IconLucideHeart class="ctrl-icon" :class="{ 'heart-filled': liked }" />
          </button>
          <button type="button" class="icon-btn" @click="dispatchPlayer('prev')">
            <IconLucideSkipBack class="ctrl-icon" />
          </button>
          <button type="button" class="play-btn" @click="togglePlay">
            <IconLucidePause v-if="playing" class="ctrl-icon" />
            <IconLucidePlay v-else class="ctrl-icon play-offset" />
          </button>
          <button type="button" class="icon-btn" @click="dispatchPlayer('next')">
            <IconLucideSkipForward class="ctrl-icon" />
          </button>
          <span class="volume-badge">
            <IconLucideVolumeX v-if="volumePercent === 0" class="mini-icon" />
            <IconLucideVolume1 v-else-if="volumePercent < 50" class="mini-icon" />
            <IconLucideVolume2 v-else class="mini-icon" />
          </span>
        </div>
      </template>

      <template v-else>
        <div class="large-header">
          <button type="button" class="cover-btn large-cover widget-interactive" @click="focusMain">
            <img :src="coverSrc" alt="" decoding="async" />
            <span class="cover-overlay">
              <IconLucideExternalLink class="overlay-icon" />
            </span>
          </button>

          <div class="meta-col">
            <div class="track-title large-title">{{ titleText }}</div>
            <div class="track-artist">{{ artistText }}</div>
            <div v-if="track?.album?.name" class="track-album">{{ track.album.name }}</div>
          </div>

          <div class="utility-col widget-interactive">
            <button
              type="button"
              class="mini-btn"
              :class="{ active: config.locked }"
              @click="toggleLock"
            >
              <IconLucideLock v-if="config.locked" class="mini-icon" />
              <IconLucideUnlock v-else class="mini-icon" />
            </button>
            <button type="button" class="mini-btn" @click="openContextMenu">
              <IconLucideMoreHorizontal class="mini-icon" />
            </button>
          </div>
        </div>

        <div class="large-lyrics">
          <template v-if="largeLyricRows.length > 0">
            <div
              v-for="row in largeLyricRows"
              :key="row.key"
              class="lyric-row"
              :class="{ active: row.active }"
            >
              {{ row.text }}
            </div>
          </template>
          <div v-else class="lyric-empty">
            {{ track ? artistText : "SPlayer-Nexts" }}
          </div>
        </div>

        <div class="progress-block widget-interactive">
          <div
            ref="progressTrackRef"
            class="progress-bar"
            @pointerdown="onProgressPointerDown"
            @pointermove="onProgressPointerMove"
            @pointerup="onProgressPointerUp"
            @pointercancel="onProgressPointerUp"
          >
            <div class="progress-track">
              <div class="progress-fill" :style="{ width: `${progressPercent}%` }" />
            </div>
          </div>
          <div class="time-row">
            <span>{{ formatTime(displayPositionMs) }}</span>
            <span>{{ formatTime(durationMs) }}</span>
          </div>
        </div>

        <div class="transport-row large-transport widget-interactive">
          <button
            type="button"
            class="icon-btn"
            :class="{ liked }"
            :disabled="!track"
            @click="dispatchPlayer('toggleLike')"
          >
            <IconLucideHeart class="ctrl-icon" :class="{ 'heart-filled': liked }" />
          </button>
          <button type="button" class="icon-btn" @click="dispatchPlayer('prev')">
            <IconLucideSkipBack class="ctrl-icon" />
          </button>
          <button type="button" class="play-btn large-play" @click="togglePlay">
            <IconLucidePause v-if="playing" class="ctrl-icon" />
            <IconLucidePlay v-else class="ctrl-icon play-offset" />
          </button>
          <button type="button" class="icon-btn" @click="dispatchPlayer('next')">
            <IconLucideSkipForward class="ctrl-icon" />
          </button>
          <span class="volume-badge">
            <IconLucideVolumeX v-if="volumePercent === 0" class="mini-icon" />
            <IconLucideVolume1 v-else-if="volumePercent < 50" class="mini-icon" />
            <IconLucideVolume2 v-else class="mini-icon" />
          </span>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.widget-shell {
  position: relative;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid var(--widget-border);
  background: var(--widget-bg);
  color: var(--widget-fg);
  cursor: grab;
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease;
}

.widget-shell:active:not(.locked) {
  cursor: grabbing;
}

.widget-shell.locked {
  cursor: default;
}

.cover-backdrop {
  position: absolute;
  inset: -16px;
  width: calc(100% + 32px);
  height: calc(100% + 32px);
  object-fit: cover;
  filter: blur(22px) saturate(1.35);
  transform: scale(1.08);
  opacity: 0.7;
  pointer-events: none;
}

.widget-surface {
  position: relative;
  z-index: 1;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  backdrop-filter: blur(20px) saturate(150%);
}

.preset-compact .widget-surface {
  padding: 12px 12px 0;
  justify-content: space-between;
}

.preset-medium .widget-surface {
  padding: 12px 14px 10px;
  justify-content: space-between;
  gap: 6px;
}

.preset-large .widget-surface {
  padding: 16px 16px 14px;
  justify-content: space-between;
  gap: 10px;
}

.volume-hud {
  position: absolute;
  top: 10px;
  right: 10px;
  z-index: 4;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: rgba(0, 0, 0, 0.56);
  color: #ffffff;
  pointer-events: none;
}

.hud-icon {
  width: 12px;
  height: 12px;
}

.compact-body {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.medium-header {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}

.large-header {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.cover-btn {
  position: relative;
  flex: 0 0 auto;
  padding: 0;
  margin: 0;
  border: 0;
  appearance: none;
  background: var(--widget-soft);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
}

.compact-cover {
  width: 52px;
  height: 52px;
}

.medium-cover {
  width: 56px;
  height: 56px;
}

.large-cover {
  width: 72px;
  height: 72px;
  border-radius: 12px;
}

.cover-btn img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 0.2s ease;
}

.cover-btn:hover img {
  transform: scale(1.05);
}

.cover-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.36);
  color: #ffffff;
  opacity: 0;
  transition: opacity 0.16s ease;
}

.cover-btn:hover .cover-overlay {
  opacity: 1;
}

.overlay-icon {
  width: 16px;
  height: 16px;
}

.meta-col {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.track-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.large-title {
  font-size: 15px;
}

.track-artist {
  font-size: 11px;
  line-height: 1.25;
  color: var(--widget-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.track-album {
  font-size: 11px;
  line-height: 1.2;
  color: var(--widget-muted);
  opacity: 0.78;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.lyric-single {
  margin-top: 2px;
  font-size: 11px;
  line-height: 1.25;
  color: var(--widget-fg);
  opacity: 0.88;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.utility-col {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 2px;
}

.mini-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  appearance: none;
  border-radius: 7px;
  background: transparent;
  color: var(--widget-muted);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease;
}

.mini-btn:hover,
.mini-btn.active {
  background: var(--widget-soft);
  color: var(--widget-fg);
}

.mini-icon {
  width: 13px;
  height: 13px;
}

.compact-controls {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 3px;
}

.transport-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
}

.large-transport {
  padding: 0 8px;
}

.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  appearance: none;
  border-radius: 50%;
  background: transparent;
  color: var(--widget-fg);
  cursor: pointer;
  transition:
    background-color 0.15s ease,
    color 0.15s ease,
    transform 0.12s ease;
}

.icon-btn:hover:not(:disabled) {
  background: var(--widget-soft);
}

.icon-btn:active:not(:disabled) {
  transform: scale(0.92);
}

.icon-btn:disabled {
  opacity: 0.4;
  cursor: default;
}

.icon-btn.liked {
  color: var(--widget-accent);
}

.heart-filled {
  fill: currentColor;
}

.play-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  appearance: none;
  border-radius: 50%;
  background: var(--widget-primary-bg);
  color: var(--widget-primary-fg);
  cursor: pointer;
  transition:
    transform 0.12s ease,
    opacity 0.15s ease;
}

.large-play {
  width: 38px;
  height: 38px;
}

.play-btn:hover {
  opacity: 0.92;
}

.play-btn:active {
  transform: scale(0.93);
}

.ctrl-icon {
  width: 15px;
  height: 15px;
}

.play-offset {
  margin-left: 1px;
}

.volume-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  color: var(--widget-muted);
}

.compact-progress {
  position: relative;
  width: 100%;
  height: 8px;
  display: flex;
  align-items: flex-end;
  cursor: pointer;
  margin-bottom: 6px;
}

.compact-progress::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 3px;
  border-radius: 999px;
  background: var(--widget-track);
  pointer-events: none;
}

.compact-progress .progress-fill {
  position: relative;
  height: 3px;
  border-radius: 999px;
  background: var(--widget-fill);
  pointer-events: none;
}

.progress-block {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.progress-bar {
  padding: 5px 0;
  cursor: pointer;
}

.progress-track {
  width: 100%;
  height: 4px;
  border-radius: 999px;
  background: var(--widget-track);
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--widget-fill);
  transition: width 0.12s linear;
}

.time-row {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  color: var(--widget-muted);
}

.large-lyrics {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 8px;
  padding: 6px 4px;
  overflow: hidden;
}

.lyric-row {
  font-size: 12px;
  line-height: 1.35;
  color: var(--widget-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  transition:
    color 0.18s ease,
    font-size 0.18s ease,
    opacity 0.18s ease;
}

.lyric-row.active {
  font-size: 13px;
  font-weight: 600;
  color: var(--widget-fg);
}

.lyric-empty {
  font-size: 12px;
  color: var(--widget-muted);
  text-align: center;
}
</style>
