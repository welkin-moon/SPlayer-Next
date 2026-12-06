<script setup lang="ts">
import type { LanLyrics, LanPlayback } from "@shared/types/lan";
import type { PlaybackQueueSnapshot } from "@shared/types/music";
import type { Track } from "@shared/types/player";
import type { LyricLine } from "lyric-kit";
import { formatTime } from "@/utils/time";
import { lanCommand, lanRequest } from "./client";

const props = defineProps<{ tab: "queue" | "lyrics"; state: LanPlayback; connected?: boolean }>();
const { t, locale } = useI18n();
const chinese = computed(() => locale.value === "zh-CN");
const queue = shallowRef<Track[]>([]);
const total = ref(0);
const pageSize = 100;
const offset = ref(0);
const displayedOffset = ref(0);
const lines = shallowRef<LyricLine[]>([]);
const visibility = useDocumentVisibility();
const lyricScroll = ref<HTMLElement>();
const playingLine = computed(() => {
  const current = props.state.positionMs + props.state.lyricOffsetMs;
  return lines.value.findLastIndex((line) => current >= line.startTime);
});
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
let readingQueue = false;

/** 取得当前显示范围内的队列分页 */
const refreshQueue = async (): Promise<void> => {
  if (stopped || readingQueue || visibility.value !== "visible" || props.connected === false)
    return;
  readingQueue = true;
  clearTimeout(timer);
  try {
    const requestedOffset = offset.value;
    const result = await lanRequest<PlaybackQueueSnapshot>(
      "playback/queue?offset=" + requestedOffset,
    );
    if (stopped || requestedOffset !== offset.value) return;
    total.value = result.total;
    displayedOffset.value = result.offset;
    queue.value = result.tracks;
    if (!result.tracks.length && requestedOffset > 0) {
      offset.value = Math.max(0, Math.floor((result.total - 1) / pageSize) * pageSize);
    }
  } catch {
    // 保留最近一份完整快照，下一次刷新自动恢复
  } finally {
    readingQueue = false;
    if (!stopped && visibility.value === "visible") timer = setTimeout(refreshQueue, 1800);
  }
};

watch(
  [() => props.state.lyricVersion, visibility],
  async ([version, visible], _, cleanup) => {
    if (props.tab !== "lyrics" || visible !== "visible") return;
    let stale = false;
    cleanup(() => {
      stale = true;
    });
    try {
      const response = await lanRequest<LanLyrics>("playback/lyrics");
      if (!stale && response.version === version) lines.value = response.lines;
    } catch {
      if (!stale) lines.value = [];
    }
  },
  { immediate: true },
);

watch(
  [visibility, () => props.connected],
  () => {
    clearTimeout(timer);
    if (props.tab === "queue") void refreshQueue();
  },
  { immediate: true },
);
watch(
  playingLine,
  (index) => {
    lyricScroll.value
      ?.querySelector<HTMLElement>('[data-lyric="' + index + '"]')
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  },
  { flush: "post" },
);
onBeforeUnmount(() => {
  stopped = true;
  clearTimeout(timer);
});
</script>

<template>
  <section
    v-if="tab === 'lyrics'"
    class="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-3 overflow-hidden px-3 py-3 sm:gap-4 sm:px-6 sm:py-5"
  >
    <div
      class="flex min-w-0 shrink-0 items-center gap-3 rounded-2xl border border-outline-variant/60 bg-surface-panel p-3 sm:gap-4 sm:p-4"
    >
      <SImg :src="state.track?.cover" class="size-17 shrink-0 rounded-xl sm:size-20" />
      <div class="min-w-0 flex-1">
        <p class="mb-1 text-xs font-semibold text-primary">
          {{ chinese ? "正在播放" : "Now playing" }}
        </p>
        <h2 class="truncate text-lg font-bold sm:text-xl">
          {{ state.track?.title ?? (chinese ? "尚未播放" : "Nothing playing") }}
        </h2>
        <p class="mt-1 truncate text-xs text-on-surface-variant sm:text-sm">
          {{ state.track?.artists.map((artist) => artist.name).join(" / ") }}
        </p>
      </div>
      <button
        class="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary disabled:opacity-45"
        type="button"
        :disabled="connected === false"
        :aria-label="chinese ? '下一首' : 'Next track'"
        @click="lanCommand('next')"
      >
        <IconLucideSkipForward class="size-5" aria-hidden="true" />
      </button>
    </div>
    <div
      ref="lyricScroll"
      class="min-h-0 flex-1 overflow-y-auto rounded-2xl bg-surface-panel/65 px-3 py-6 text-center sm:px-6 sm:py-9"
      aria-label="Lyrics"
    >
      <p
        v-if="!lines.length"
        class="grid min-h-40 place-items-center text-sm text-on-surface-variant"
      >
        {{ chinese ? "暂无歌词" : "No lyrics available" }}
      </p>
      <button
        v-for="(line, index) in lines"
        :key="index"
        :data-lyric="index"
        class="my-1 block min-h-10 w-full rounded-xl px-2 py-2 text-center text-lg font-semibold leading-relaxed transition-colors sm:text-xl"
        :class="
          index === playingLine
            ? 'bg-primary/10 text-primary'
            : 'text-on-surface-variant/65 hover:text-on-surface'
        "
        :disabled="connected === false"
        @click="
          lanCommand('seek', { positionMs: Math.max(0, line.startTime - state.lyricOffsetMs) })
        "
      >
        {{ line.words.map((word) => word.word).join("") }}
      </button>
    </div>
    <div
      class="shrink-0 space-y-3 rounded-2xl border border-outline-variant/60 bg-surface-panel p-4"
    >
      <label class="flex min-w-0 items-center gap-3 text-xs text-on-surface-variant">
        <span class="w-11 text-right font-mono">{{ formatTime(state.positionMs) }}</span>
        <input
          class="min-w-0 flex-1 accent-primary"
          type="range"
          min="0"
          :max="Math.max(state.durationMs, 1)"
          :value="state.positionMs"
          :disabled="connected === false"
          :aria-label="chinese ? '播放进度' : 'Playback position'"
          @change="
            lanCommand('seek', { positionMs: Number(($event.target as HTMLInputElement).value) })
          "
        />
        <span class="w-11 font-mono">{{ formatTime(state.durationMs) }}</span>
      </label>
      <label class="flex min-w-0 items-center gap-3 text-xs text-on-surface-variant">
        <IconLucideVolume2 class="size-5 shrink-0" aria-hidden="true" />
        <input
          class="min-w-0 flex-1 accent-primary"
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="state.volume"
          :disabled="connected === false"
          :aria-label="chinese ? '音量' : 'Volume'"
          @change="
            lanCommand('volume', { volume: Number(($event.target as HTMLInputElement).value) })
          "
        />
        <span class="w-10 text-right font-mono">{{ Math.round(state.volume * 100) }}%</span>
      </label>
    </div>
  </section>
  <section
    v-else
    class="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col overflow-hidden px-3 py-3 sm:px-6 sm:py-5"
  >
    <div class="mb-3 flex shrink-0 items-center justify-between gap-3 px-2">
      <h2 class="text-xl font-bold">{{ chinese ? "播放队列" : "Play queue" }}</h2>
      <span class="rounded-full bg-primary/10 px-3 py-1 text-xs font-semibold text-primary">
        {{ total }} {{ chinese ? "首" : "tracks" }}
      </span>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto">
      <div
        v-if="!queue.length"
        class="grid min-h-48 place-items-center rounded-2xl bg-surface-panel p-5 text-center text-sm text-on-surface-variant"
      >
        {{ chinese ? "队列里还没有歌曲" : "Your queue is empty" }}
      </div>
      <ul class="space-y-2">
        <li
          v-for="(track, index) in queue"
          :key="track.source + ':' + track.id + ':' + index"
          class="flex min-w-0 items-center gap-2 rounded-2xl border border-outline-variant/40 bg-surface-panel p-2 transition-colors hover:bg-primary/5"
          :class="
            displayedOffset + index === state.currentIndex ? 'border-primary/50 bg-primary/10' : ''
          "
        >
          <button
            class="flex min-h-12 min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left disabled:opacity-50"
            :disabled="connected === false"
            @click="lanCommand('play-index', { index: displayedOffset + index, id: track.id })"
          >
            <SImg :src="track.cover" class="size-11 shrink-0 rounded-lg" />
            <span class="min-w-0 flex-1">
              <strong class="block truncate text-sm">{{ track.title }}</strong>
              <span class="mt-0.5 block truncate text-xs text-on-surface-variant">
                {{ track.artists.map((artist) => artist.name).join(" / ") }}
              </span>
            </span>
            <IconLucideVolume2
              v-if="displayedOffset + index === state.currentIndex"
              class="size-4 shrink-0 text-primary"
              aria-hidden="true"
            />
          </button>
          <button
            class="grid size-11 shrink-0 place-items-center rounded-xl text-on-surface-variant hover:bg-primary/10 hover:text-primary disabled:opacity-50"
            type="button"
            :disabled="connected === false"
            :aria-label="t('common.remove')"
            @click="lanCommand('remove-index', { index: displayedOffset + index, id: track.id })"
          >
            <IconLucideX class="size-4" aria-hidden="true" />
          </button>
        </li>
      </ul>
      <nav v-if="total > pageSize" class="my-4 flex items-center justify-between gap-3">
        <button
          class="min-h-10 rounded-xl border border-outline-variant px-4 text-sm disabled:opacity-40"
          :disabled="offset === 0 || connected === false"
          @click="
            offset -= pageSize;
            refreshQueue();
          "
        >
          {{ chinese ? "上一页" : "Previous" }}
        </button>
        <span class="text-xs text-on-surface-variant">
          {{ Math.floor(displayedOffset / pageSize) + 1 }} / {{ Math.ceil(total / pageSize) }}
        </span>
        <button
          class="min-h-10 rounded-xl border border-outline-variant px-4 text-sm disabled:opacity-40"
          :disabled="offset + pageSize >= total || connected === false"
          @click="
            offset += pageSize;
            refreshQueue();
          "
        >
          {{ chinese ? "下一页" : "Next" }}
        </button>
      </nav>
    </div>
  </section>
</template>
