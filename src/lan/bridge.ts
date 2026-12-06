import type { Track } from "@shared/types/player";
import type { ApiCallResponse } from "@shared/types/apis";
import { enableLanClient, lanRequest } from "./client";

type Api = Window["api"];
type Library = Api["library"];
type Playlist = Api["playlist"];
type Stats = Api["stats"];

/** 为共享 Vue 页面绑定精确限定的浏览器 API */
export const installLanBridge = (): void => {
  enableLanClient();
  const library = {
    getTracks: () => lanRequest<Awaited<ReturnType<Library["getTracks"]>>>("catalog/tracks"),
    getTrackCount: () => lanRequest<Awaited<ReturnType<Library["getTrackCount"]>>>("catalog/count"),
    getRandomTrack: async () => ({
      success: true,
      data: (await lanRequest<Track[]>("catalog/random"))[0] ?? null,
    }),
    getRandomTracks: async (limit: number) => ({
      success: true,
      data: await lanRequest<Track[]>("catalog/random?limit=" + limit),
    }),
    getAlbumTracks: (name: string) =>
      lanRequest<Awaited<ReturnType<Library["getAlbumTracks"]>>>(
        "catalog/album?name=" + encodeURIComponent(name),
      ),
    getArtistTracks: (name: string) =>
      lanRequest<Awaited<ReturnType<Library["getArtistTracks"]>>>(
        "catalog/artist?name=" + encodeURIComponent(name),
      ),
    getScanDirs: async () => ({ success: true, data: [] }),
    getArtists: async () => ({ success: true, data: [] }),
    onScanProgress: () => () => {},
  };
  const playlist = {
    list: () => lanRequest<Awaited<ReturnType<Playlist["list"]>>>("catalog/playlists"),
    get: (id: string) =>
      lanRequest<Awaited<ReturnType<Playlist["get"]>>>(
        "catalog/playlists/" + encodeURIComponent(id),
      ),
  };
  const stats = {
    getStatsSummary: () =>
      lanRequest<Awaited<ReturnType<Stats["getStatsSummary"]>>>("catalog/stats"),
    getTopTracks: () => lanRequest<Awaited<ReturnType<Stats["getTopTracks"]>>>("catalog/top"),
    getRecentTracks: () =>
      lanRequest<Awaited<ReturnType<Stats["getRecentTracks"]>>>("catalog/recent"),
  };
  const bridge = {
    library,
    playlist,
    stats,
    apis: {
      call: (...[platform, name, params]: Parameters<Api["apis"]["call"]>) =>
        lanRequest<ApiCallResponse>("provider", { platform, name, params }),
      clearSession: async () => {},
    },
    nowPlaying: { update: () => {} },
    // 网页复用的设置界面依赖这些订阅，桌面窗口状态在浏览器本地保持关闭
    desktopLyric: { onConfigChange: () => () => {} },
    dynamicIsland: { onConfigChange: () => () => {} },
    desktopWidget: { onConfigChange: () => () => {} },
    window: {
      onDesktopLyricVisibilityChange: () => () => {},
      onDynamicIslandVisibilityChange: () => () => {},
      onTaskbarLyricVisibilityChange: () => () => {},
      onDesktopWidgetVisibilityChange: () => () => {},
      isDesktopWidgetOpen: async () => false,
      isDesktopLyricOpen: async () => false,
      isDynamicIslandOpen: async () => false,
      isTaskbarLyricOpen: async () => false,
    },
    // 网页设置使用本地默认值，主机配置通过桌面界面管理
    config: { getAll: async () => ({}), set: async () => {} },
    player: { setFadeDuration: async () => {} },
  };
  window.api = bridge as unknown as Api;
};
