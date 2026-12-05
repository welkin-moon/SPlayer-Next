<script setup lang="ts">
import type { LanLyrics, LanPlayback } from "@shared/types/lan";
import type { PlaybackQueueSnapshot } from "@shared/types/music";
import type { Track } from "@shared/types/player";
import type { LyricLine } from "lyric-kit";
import { formatTime } from "@/utils/time";
import { lanCommand, lanRequest } from "./client";

const props = defineProps<{ tab: "queue" | "lyrics"; state: LanPlayback }>();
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
  if (stopped || readingQueue || visibility.value !== "visible") return;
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
  visibility,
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
    class="mx-auto min-h-0 w-full max-w-3xl flex flex-1 flex-col px-4 py-2"
  >
    <div class="shrink-0 flex items-center gap-3">
      <SImg :src="state.track?.cover" class="size-14 shrink-0 rounded-lg" />
      <h1 class="min-w-0 flex-1 truncate text-xl font-bold">{{ state.track?.title }}</h1>
      <button class="size-11" aria-label="Next" @click="lanCommand('next')">
        <IconLucideSkipForward />
      </button>
    </div>
    <div ref="lyricScroll" class="min-h-0 flex-1 overflow-y-auto py-10">
      <p v-if="!lines.length" class="py-8 text-center text-on-surface-variant">
        {{ chinese ? "沒有歌詞" : "No lyrics" }}
      </p>
      <button
        v-for="(line, index) in lines"
        :key="index"
        :data-lyric="index"
        class="my-2 block w-full py-2 text-left text-xl font-semibold transition-colors"
        :class="index === playingLine ? 'text-primary' : 'text-on-surface-variant/55'"
        @click="
          lanCommand('seek', { positionMs: Math.max(0, line.startTime - state.lyricOffsetMs) })
        "
      >
        {{ line.words.map((word) => word.word).join("") }}
      </button>
    </div>
    <label class="shrink-0 flex items-center gap-2">
      <span>{{ formatTime(state.positionMs) }}</span>
      <input
        class="min-w-0 flex-1 accent-primary"
        type="range"
        min="0"
        :max="state.durationMs"
        :value="state.positionMs"
        aria-label="Position"
        @change="
          lanCommand('seek', { positionMs: Number(($event.target as HTMLInputElement).value) })
        "
      />
      <span>{{ formatTime(state.durationMs) }}</span>
    </label>
    <label class="shrink-0 flex items-center gap-2 py-3">
      <IconLucideVolume2 />
      <input
        class="min-w-0 flex-1 accent-primary"
        type="range"
        min="0"
        max="1"
        step="0.01"
        :value="state.volume"
        aria-label="Volume"
        @change="
          lanCommand('volume', { volume: Number(($event.target as HTMLInputElement).value) })
        "
      />
    </label>
  </section>
  <section v-else class="mx-auto min-h-0 w-full max-w-3xl flex flex-1 flex-col overflow-y-auto p-4">
    <h1 class="text-xl font-bold">{{ chinese ? "播放佇列" : "Play queue" }}</h1>
    <p v-if="!queue.length" class="py-8 text-on-surface-variant">
      {{ chinese ? "佇列是空的" : "The queue is empty" }}
    </p>
    <ul class="mt-3">
      <li v-for="(track, index) in queue" :key="index" class="flex items-center gap-2 py-1.5">
        <button
          class="min-w-0 flex flex-1 items-center gap-3 py-1 text-left"
          :class="displayedOffset + index === state.currentIndex ? 'text-primary' : ''"
          @click="lanCommand('play-index', { index: displayedOffset + index, id: track.id })"
        >
          <SImg :src="track.cover" class="size-10 shrink-0 rounded-md" />
          <span class="min-w-0">
            <strong class="block truncate">{{ track.title }}</strong>
            <span class="block truncate text-xs">
              {{ track.artists.map((artist) => artist.name).join(" / ") }}
            </span>
          </span>
        </button>
        <button
          class="size-11"
          :aria-label="t('common.remove')"
          @click="lanCommand('remove-index', { index: displayedOffset + index, id: track.id })"
        >
          <IconLucideX />
        </button>
      </li>
    </ul>
    <nav v-if="total > pageSize" class="mt-3 flex items-center justify-between gap-2">
      <SButton
        :disabled="offset === 0"
        @click="
          offset -= pageSize;
          refreshQueue();
        "
      >
        {{ chinese ? "上一頁" : "Previous page" }}
      </SButton>
      <span>
        {{ Math.floor(displayedOffset / pageSize) + 1 }} / {{ Math.ceil(total / pageSize) }}
      </span>
      <SButton
        :disabled="offset + pageSize >= total"
        @click="
          offset += pageSize;
          refreshQueue();
        "
      >
        {{ chinese ? "下一頁" : "Next page" }}
      </SButton>
    </nav>
  </section>
</template>
