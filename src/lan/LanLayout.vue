<script setup lang="ts">
import type { LanPlayback } from "@shared/types/lan";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";
import { useUserStore } from "@/stores/user";
import { useSettingsStore } from "@/stores/settings";
import { setCurrentTime, setDuration, setPlaying, setSpeed } from "@/services/playback";
import { lanCommand, lanError, lanPasswordProtected, lanRequest, lanSession } from "./client";
import LanNowPlaying from "./LanNowPlaying.vue";

const { t, locale } = useI18n();
const router = useRouter();
const route = useRoute();
const chinese = computed(() => locale.value === "zh-CN");
const state = shallowRef<LanPlayback | null>(null);
const connection = ref<"checking" | "connected" | "offline">("checking");
const view = ref<"queue" | "lyrics" | null>(null);
const search = ref(typeof route.query.q === "string" ? route.query.q : "");
const endingSession = ref(false);
const logoutFailed = ref(false);
const media = useMediaStore();
const status = useStatusStore();
const settings = useSettingsStore();
settings.system.download.enabled = false;
const user = useUserStore();
const visibility = useDocumentVisibility();
const main = ref<HTMLElement>();
let timer: ReturnType<typeof setTimeout> | undefined;
let request: AbortController | undefined;
let active = true;

const pages = computed(() => [
  { name: "home", label: chinese.value ? "首页" : "Home" },
  { name: "library", label: t("library.title") },
  { name: "lan-playlists", label: t("favorites.tabs.playlist") },
  { name: "favorites", label: t("favorites.title") },
  { name: "liked", label: t("liked.title") },
  { name: "daily", label: chinese.value ? "每日推荐" : "Daily picks" },
]);

const connectionLabel = computed(() => {
  if (connection.value === "connected") return chinese.value ? "已连接" : "Connected";
  if (connection.value === "offline") return chinese.value ? "连接中断" : "Disconnected";
  return chinese.value ? "正在连接…" : "Connecting…";
});
const operationError = computed(() => {
  if (logoutFailed.value) {
    return chinese.value
      ? "无法结束浏览器会话，请恢复连接后再试"
      : "Could not end this browser session. Reconnect and try again.";
  }
  if (lanError.value === "command") {
    return chinese.value
      ? "电脑未能完成此操作，请重试"
      : "The desktop player could not complete that action. Try again.";
  }
  return "";
});
const track = computed(() => state.value?.track);
const artists = computed(() => track.value?.artists.map((artist) => artist.name).join(" / "));
const playing = computed(() => state.value?.state === "playing");
const queueLabel = computed(() => (chinese.value ? "播放队列" : "Play queue"));
const playerLabel = computed(() => (chinese.value ? "正在播放" : "Now playing"));

/** 搜索沿用现有页面的查询参数 */
const submitSearch = (): void => {
  const value = search.value.trim();
  if (!value) return;
  view.value = null;
  void router.push({ name: "search", query: { q: value } });
};

/** 切换队列或播放详情并将键盘焦点移到内容区 */
const toggleView = (next: "queue" | "lyrics"): void => {
  view.value = view.value === next ? null : next;
  if (view.value) main.value?.focus();
};

/** 可见时同步主机播放锚点并从断线自动恢复 */
const sync = async (): Promise<void> => {
  if (!active || request || visibility.value !== "visible" || !lanSession.value) return;
  clearTimeout(timer);
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await fetch("/lan-api/playback/state", { signal: controller.signal });
    if (!active || !lanSession.value) return;
    if (response.status === 401) {
      lanSession.value = false;
      return;
    }
    if (!response.ok) throw new Error();
    const next = (await response.json()) as LanPlayback;
    if (!active || !lanSession.value) return;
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
    connection.value = "connected";
  } catch {
    if (active) {
      connection.value = "offline";
      setPlaying(false);
    }
  } finally {
    clearTimeout(timeout);
    request = undefined;
    if (active && visibility.value === "visible" && lanSession.value) {
      timer = setTimeout(sync, connection.value === "offline" ? 2_500 : 500);
    }
  }
};

/** 结束当前浏览器会话并在失败时保留可重试状态 */
const disconnect = async (): Promise<void> => {
  endingSession.value = true;
  logoutFailed.value = false;
  try {
    await lanRequest("logout", {});
    lanSession.value = false;
  } catch {
    logoutFailed.value = lanSession.value;
  } finally {
    endingSession.value = false;
  }
};

/** 关闭当前操作提示 */
const dismissError = (): void => {
  logoutFailed.value = false;
  lanError.value = "";
};

watch(
  visibility,
  () => {
    clearTimeout(timer);
    if (visibility.value === "visible") void sync();
  },
  { immediate: true },
);
watch(
  () => route.fullPath,
  () => {
    view.value = null;
    if (typeof route.query.q === "string") search.value = route.query.q;
  },
);
onMounted(() => {
  void user.fetchStatus();
});
onBeforeUnmount(() => {
  active = false;
  request?.abort();
  clearTimeout(timer);
  media.clear();
  setPlaying(false);
});
</script>

<template>
  <div class="lan-shell bg-app text-on-surface">
    <header class="lan-header flex min-w-0 items-center gap-2 border-b border-outline-variant/60">
      <RouterLink
        :to="{ name: 'home' }"
        aria-label="SPlayer-Nexts"
        class="brand min-h-11 shrink-0 flex items-center gap-2 rounded-xl font-semibold"
        @click="view = null"
      >
        <img src="/icons/logo.svg" alt="" class="size-9" />
        <span class="brand-name hidden">SPlayer-Nexts</span>
      </RouterLink>
      <form
        class="lan-search flex min-w-0 flex-1 items-center"
        role="search"
        @submit.prevent="submitSearch"
      >
        <input
          v-model="search"
          :aria-label="chinese ? '搜索音乐' : 'Search music'"
          :placeholder="chinese ? '搜索音乐' : 'Search music'"
          class="min-w-0 flex-1 border-none bg-transparent px-3"
          type="search"
        />
        <button
          class="lan-icon !rounded-l-none"
          type="submit"
          :aria-label="chinese ? '搜索' : 'Search'"
        >
          <IconLucideSearch class="size-5" aria-hidden="true" />
        </button>
      </form>
      <div class="connection flex shrink-0 items-center gap-1.5 text-xs font-medium" role="status">
        <IconLucideWifi
          v-if="connection === 'connected'"
          class="size-4 text-primary"
          aria-hidden="true"
        />
        <IconLucideWifiOff v-else-if="connection === 'offline'" class="size-4" aria-hidden="true" />
        <IconLucideLink v-else class="size-4" aria-hidden="true" />
        <span class="connection-label">{{ connectionLabel }}</span>
      </div>
      <button
        v-if="lanPasswordProtected"
        class="lan-icon"
        type="button"
        :aria-label="chinese ? '断开浏览器会话' : 'Disconnect browser session'"
        :title="chinese ? '断开浏览器会话' : 'Disconnect browser session'"
        :disabled="endingSession"
        @click="disconnect"
      >
        <IconLucideLogOut class="size-5" aria-hidden="true" />
      </button>
    </header>

    <nav
      class="lan-nav border-outline-variant/60"
      :aria-label="chinese ? '音乐导航' : 'Music navigation'"
    >
      <RouterLink
        v-for="page in pages"
        :key="page.name"
        :to="{ name: page.name }"
        class="nav-link"
        :class="{ 'nav-current': !view && route.name === page.name }"
        :aria-current-value="view ? 'false' : 'page'"
        @click="view = null"
      >
        {{ page.label }}
      </RouterLink>
    </nav>

    <main ref="main" class="lan-main min-h-0 min-w-0 flex flex-col" tabindex="-1">
      <div v-if="connection === 'offline' || operationError" class="lan-feedback">
        <div v-if="connection === 'offline'" class="notice" role="alert">
          <IconLucideWifiOff class="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <p class="flex-1">
            {{
              chinese
                ? "无法连接电脑。请确认两台设备在同一 Wi-Fi，且电脑上的局域网网页仍开启"
                : "Could not reach the computer. Check that both devices are on the same Wi-Fi and the LAN web player is still running."
            }}
          </p>
          <button class="notice-action" type="button" @click="sync">
            {{ chinese ? "重试" : "Retry" }}
          </button>
        </div>
        <div v-if="operationError" class="notice" role="alert">
          <IconLucideCircleAlert class="mt-0.5 size-5 shrink-0" aria-hidden="true" />
          <p class="flex-1">{{ operationError }}</p>
          <button class="notice-action" type="button" @click="dismissError">
            {{ chinese ? "关闭" : "Dismiss" }}
          </button>
        </div>
      </div>

      <div v-show="!view" class="lan-content min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="route.path" />
        </RouterView>
      </div>
      <LanNowPlaying
        v-if="view && state"
        :key="view"
        :tab="view"
        :state="state"
        :connected="connection === 'connected'"
      />
    </main>

    <footer class="lan-footer border-t border-outline-variant/60 bg-surface-panel">
      <div class="lan-footer-inner">
        <button
          class="track-button"
          type="button"
          :aria-label="playerLabel"
          :aria-pressed="view === 'lyrics'"
          @click="toggleView('lyrics')"
        >
          <SImg v-if="track" :src="track.cover" class="size-11 shrink-0 rounded-lg" />
          <span
            v-else
            class="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/12 text-primary"
          >
            <IconLucideMusic class="size-5" aria-hidden="true" />
          </span>
          <span class="min-w-0 flex flex-col gap-0.5">
            <strong class="truncate text-sm">
              {{ track?.title ?? (chinese ? "尚未播放" : "Nothing playing") }}
            </strong>
            <span v-if="artists" class="truncate text-xs text-on-surface-variant">
              {{ artists }}
            </span>
          </span>
        </button>
        <div class="transport flex shrink-0 items-center">
          <button
            class="lan-icon"
            type="button"
            :aria-label="chinese ? '上一首' : 'Previous track'"
            :disabled="connection !== 'connected' || !track"
            @click="lanCommand('prev')"
          >
            <IconLucideSkipBack class="size-5" aria-hidden="true" />
          </button>
          <button
            class="lan-icon transport-play"
            type="button"
            :aria-label="playing ? (chinese ? '暂停' : 'Pause') : chinese ? '播放' : 'Play'"
            :disabled="connection !== 'connected' || !track"
            @click="lanCommand(playing ? 'pause' : 'play')"
          >
            <IconLucidePause v-if="playing" class="size-5" aria-hidden="true" />
            <IconLucidePlay v-else class="size-5" aria-hidden="true" />
          </button>
          <button
            class="lan-icon"
            type="button"
            :aria-label="chinese ? '下一首' : 'Next track'"
            :disabled="connection !== 'connected' || !track"
            @click="lanCommand('next')"
          >
            <IconLucideSkipForward class="size-5" aria-hidden="true" />
          </button>
        </div>
        <button
          class="lan-icon"
          type="button"
          :aria-label="queueLabel"
          :title="queueLabel"
          :aria-pressed="view === 'queue'"
          @click="toggleView('queue')"
        >
          <IconLucideListMusic class="size-5" aria-hidden="true" />
        </button>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.lan-shell {
  --left-edge: max(clamp(0.75rem, 2.6vw, 2rem), env(safe-area-inset-left));
  --right-edge: max(clamp(0.75rem, 2.6vw, 2rem), env(safe-area-inset-right));
  display: grid;
  grid-template:
    "header" auto
    "nav" auto
    "main" minmax(0, 1fr)
    "footer" auto
    / minmax(0, 1fr);
  height: 100%;
  min-height: 0;
}

.lan-header {
  grid-area: header;
  padding: max(0.5rem, env(safe-area-inset-top)) var(--right-edge) 0.5rem var(--left-edge);
}

.lan-search {
  min-height: 2.75rem;
  max-width: 34rem;
  margin-inline: auto;
  border: 1px solid rgb(var(--s-outline-variant) / 0.7);
  border-radius: 0.8rem;
  background: rgb(var(--s-surface-panel));
}

.lan-search input {
  min-height: 2.75rem;
  font-size: 1rem;
}

.connection {
  color: rgb(var(--s-on-surface-variant));
}

.connection-label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.lan-nav {
  grid-area: nav;
  display: flex;
  gap: 0.25rem;
  overflow-x: auto;
  padding: 0.35rem var(--right-edge) 0.35rem var(--left-edge);
  border-bottom-width: 1px;
}

.nav-link,
.lan-icon,
.track-button,
.notice-action {
  border: 0;
  border-radius: 0.75rem;
  background: transparent;
  color: inherit;
}

.nav-link {
  display: flex;
  min-height: 2.75rem;
  align-items: center;
  padding-inline: 0.8rem;
  color: rgb(var(--s-on-surface-variant));
  font-size: 0.875rem;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
}

.lan-main {
  grid-area: main;
}

.lan-content {
  overscroll-behavior: contain;
  padding-inline: env(safe-area-inset-left) env(safe-area-inset-right);
}

.lan-content :deep([data-song-item]) {
  touch-action: pan-y;
}

.lan-feedback {
  display: grid;
  flex-shrink: 0;
  gap: 0.25rem;
  padding: 0.25rem var(--right-edge) 0 var(--left-edge);
}

.notice {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.25rem 0.5rem 0.25rem 0.75rem;
  border-radius: 0.75rem;
  background: rgb(var(--s-primary-container));
  color: rgb(var(--s-on-primary-container));
  font-size: 0.875rem;
  line-height: 1.35;
}

.notice-action {
  flex-shrink: 0;
  min-height: 2.75rem;
  padding-inline: 0.5rem;
  font-weight: 700;
}

.lan-footer {
  grid-area: footer;
  padding: 0.5rem var(--right-edge) max(0.5rem, env(safe-area-inset-bottom)) var(--left-edge);
}

.lan-footer-inner {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  align-items: center;
  gap: clamp(0.125rem, 1vw, 0.75rem);
  max-width: 90rem;
  margin-inline: auto;
}

.track-button {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  min-height: 2.75rem;
  text-align: start;
}

.lan-icon {
  display: grid;
  width: 2.75rem;
  height: 2.75rem;
  flex-shrink: 0;
  place-items: center;
}

.lan-icon:disabled {
  opacity: 0.45;
}

.nav-current,
.lan-icon[aria-pressed="true"],
.track-button[aria-pressed="true"] {
  background: rgb(var(--s-primary) / 0.14);
  color: rgb(var(--s-primary));
}

.transport-play {
  border-radius: 50%;
  background: rgb(var(--s-primary));
  color: rgb(var(--s-on-primary));
}

.lan-shell :deep(:is(button, a, input, select, [tabindex]):focus-visible) {
  outline: 2px solid rgb(var(--s-primary));
  outline-offset: -2px;
}

@media (hover: hover) {
  :is(.nav-link, .lan-icon, .track-button, .notice-action):not(:disabled):hover {
    background-color: rgb(var(--s-on-surface) / 0.09);
  }

  .transport-play:not(:disabled):hover {
    background-color: rgb(var(--s-primary) / 0.88);
  }
}

@media (min-width: 36rem) {
  .brand-name {
    display: inline;
  }

  .connection-label {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
  }

  .lan-footer-inner {
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
  }

  .lan-footer-inner > .lan-icon {
    justify-self: end;
  }
}

@media (min-width: 62rem) {
  .lan-shell {
    grid-template:
      "header header" auto
      "nav main" minmax(0, 1fr)
      "footer footer" auto
      / clamp(10rem, 17vw, 14rem) minmax(0, 1fr);
  }

  .lan-nav {
    flex-direction: column;
    overflow-y: auto;
    border-right-width: 1px;
    border-bottom: 0;
    padding: 0.75rem 0.75rem 0.75rem var(--left-edge);
  }
}
</style>
