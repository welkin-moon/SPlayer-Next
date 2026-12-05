<script setup lang="ts">
import type { LanPlayback } from "@shared/types/lan";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";
import { useUserStore } from "@/stores/user";
import { useSettingsStore } from "@/stores/settings";
import { setCurrentTime, setDuration, setPlaying, setSpeed } from "@/services/playback";
import { lanCommand, lanError, lanRequest, lanSession } from "./client";
import LanNowPlaying from "./LanNowPlaying.vue";

const { t, locale } = useI18n();
const router = useRouter();
const route = useRoute();
const chinese = computed(() => locale.value === "zh-CN");
const state = shallowRef<LanPlayback | null>(null);
const tab = ref<"queue" | "lyrics" | null>(null);
const search = ref(typeof route.query.q === "string" ? route.query.q : "");
const media = useMediaStore();
const status = useStatusStore();
const settings = useSettingsStore();
settings.system.download.enabled = false;
const user = useUserStore();
const visibility = useDocumentVisibility();
let timer: ReturnType<typeof setTimeout> | undefined;
let active = true;
let syncing = false;

const pages = computed(() => [
  { name: "home", label: chinese.value ? "首頁" : "Home" },
  { name: "library", label: t("library.title") },
  { name: "lan-playlists", label: t("favorites.tabs.playlist") },
  { name: "favorites", label: t("favorites.title") },
  { name: "liked", label: t("liked.title") },
  { name: "daily", label: t("nav.daily") },
]);

/** 搜寻沿用现有页面的查询参数 */
const submitSearch = (): void => {
  const value = search.value.trim();
  if (!value) return;
  tab.value = null;
  void router.push({ name: "search", query: { q: value } });
};

/** 定时读取主机播放锚点，仅在页面可见时刷新 */
const sync = async (): Promise<void> => {
  if (!active || syncing || visibility.value !== "visible" || !lanSession.value) return;
  syncing = true;
  try {
    const next = await lanRequest<LanPlayback>("playback/state");
    if (!active) return;
    const changed =
      state.value?.track?.id !== next.track?.id ||
      state.value?.track?.source !== next.track?.source;
    state.value = next;
    if (next.track && changed) media.setTrack(next.track);
    else if (next.track && media.track?.cover !== next.track.cover) media.track = next.track;
    else if (!next.track && media.track) media.clear();
    status.state = next.state;
    status.duration = next.durationMs;
    status.volume = next.volume;
    status.repeatMode = next.repeat;
    status.shuffleMode = next.shuffle;
    setDuration(next.durationMs);
    setPlaying(next.state === "playing");
    setSpeed(next.speed);
    status.position = setCurrentTime(next.positionMs, {
      force: changed || next.state !== "playing",
    });
    if (lanError.value === "connection") lanError.value = "";
  } catch {
    if (active) lanError.value = "connection";
  } finally {
    syncing = false;
    if (active && visibility.value === "visible" && lanSession.value) timer = setTimeout(sync, 500);
  }
};

watch(
  visibility,
  () => {
    clearTimeout(timer);
    void sync();
  },
  { immediate: true },
);
onMounted(() => {
  void user.fetchStatus();
});
onBeforeUnmount(() => {
  active = false;
  clearTimeout(timer);
  media.clear();
  setPlaying(false);
});

/** 注销浏览器会话并回到配对入口 */
const disconnect = async (): Promise<void> => {
  await lanRequest("logout", {}).catch(() => {});
  lanSession.value = false;
};
</script>

<template>
  <div class="lan-shell h-dvh min-h-0 flex flex-col bg-app text-on-surface">
    <header class="shrink-0 flex items-center gap-2 px-3 pt-3">
      <RouterLink :to="{ name: 'home' }" aria-label="SPlayer Next" @click="tab = null">
        <img src="/icons/logo.svg" alt="" class="size-9" />
      </RouterLink>
      <form
        class="flex flex-1 min-w-0 items-center gap-2"
        role="search"
        @submit.prevent="submitSearch"
      >
        <input
          v-model="search"
          :aria-label="chinese ? '搜尋音樂' : 'Search music'"
          :placeholder="chinese ? '搜尋音樂' : 'Search music'"
          class="min-w-0 flex-1 rounded-xl bg-surface-panel px-3 py-2.5"
          type="search"
        />
        <button class="size-11" :aria-label="chinese ? '搜尋' : 'Search'">
          <IconLucideSearch />
        </button>
      </form>
      <button class="size-11" :aria-label="chinese ? '解除配對' : 'Disconnect'" @click="disconnect">
        <IconLucideLogOut />
      </button>
    </header>
    <nav class="shrink-0 flex gap-2 overflow-x-auto px-3 py-2 whitespace-nowrap">
      <RouterLink
        v-for="page in pages"
        :key="page.name"
        :to="{ name: page.name }"
        class="rounded-full px-3 py-2 text-sm"
        exact-active-class="bg-primary text-on-primary"
        @click="tab = null"
      >
        {{ page.label }}
      </RouterLink>
      <button
        class="rounded-full px-3 py-2 text-sm"
        :class="tab === 'queue' ? 'bg-primary text-on-primary' : ''"
        @click="tab = tab === 'queue' ? null : 'queue'"
      >
        {{ chinese ? "佇列" : "Queue" }}
      </button>
    </nav>
    <main v-if="!tab" class="lan-content min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
      <RouterView v-slot="{ Component }">
        <component :is="Component" :key="route.path" />
      </RouterView>
    </main>
    <LanNowPlaying v-else-if="state" :key="tab" :tab="tab" :state="state" />
    <footer
      v-if="state?.track"
      class="shrink-0 flex items-center gap-2 border-t border-primary/15 bg-surface-panel px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
    >
      <button
        class="min-w-0 flex flex-1 items-center gap-2 text-left"
        @click="tab = tab === 'lyrics' ? null : 'lyrics'"
      >
        <SImg :src="state.track.cover" class="size-11 shrink-0 rounded-lg" />
        <span class="flex min-w-0 flex-col">
          <strong class="truncate text-sm">{{ state.track.title }}</strong>
          <span class="truncate text-xs text-on-surface-variant">
            {{ state.track.artists.map((artist) => artist.name).join(" / ") }}
          </span>
        </span>
      </button>
      <button class="size-11" aria-label="Previous" @click="lanCommand('prev')">
        <IconLucideSkipBack />
      </button>
      <button
        class="size-11"
        :aria-label="state.state === 'playing' ? 'Pause' : 'Play'"
        @click="lanCommand(state.state === 'playing' ? 'pause' : 'play')"
      >
        <IconLucidePause v-if="state.state === 'playing'" />
        <IconLucidePlay v-else />
      </button>
      <button class="size-11" aria-label="Queue" @click="tab = tab === 'queue' ? null : 'queue'">
        <IconLucideListMusic />
      </button>
    </footer>
  </div>
</template>

<style scoped>
.lan-content :deep([data-song-item]) {
  touch-action: pan-y;
}
.lan-shell :deep(button > svg) {
  margin-inline: auto;
}
</style>
