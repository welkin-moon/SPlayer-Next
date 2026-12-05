<script setup lang="ts">
import { usePlaylistStore } from "@/stores/playlist";
import { useUserStore } from "@/stores/user";

const { t, locale } = useI18n();
const playlist = usePlaylistStore();
const user = useUserStore();
onMounted(() => {
  void playlist.load();
});
</script>

<template>
  <div class="p-4">
    <h1 class="mb-4 text-2xl font-bold">{{ t("favorites.tabs.playlist") }}</h1>
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <RouterLink
        v-for="item in playlist.playlists"
        :key="item.id"
        :to="{ name: 'collection', params: { source: 'local', type: 'playlist', id: item.id } }"
        class="flex min-w-0 flex-col gap-2"
      >
        <SImg :src="item.cover" class="aspect-square w-full rounded-xl" />
        <strong class="truncate">{{ item.title }}</strong>
        <span class="text-sm text-on-surface-variant">
          {{ t("common.totalSongs", { count: item.trackCount }) }}
        </span>
      </RouterLink>
      <RouterLink
        v-for="item in user.playlists"
        :key="item.id"
        :to="{ name: 'collection', params: { source: 'netease', type: 'playlist', id: item.id } }"
        class="flex min-w-0 flex-col gap-2"
      >
        <SImg :src="item.cover" class="aspect-square w-full rounded-xl" />
        <strong class="truncate">{{ item.name }}</strong>
        <span class="text-sm text-on-surface-variant">
          {{ t("common.totalSongs", { count: item.trackCount ?? 0 }) }}
        </span>
      </RouterLink>
    </div>
    <p
      v-if="playlist.initialized && playlist.playlists.length + user.playlists.length === 0"
      class="text-on-surface-variant"
    >
      {{ locale === "zh-CN" ? "電腦上沒有歌單" : "No playlists on the computer" }}
    </p>
  </div>
</template>
