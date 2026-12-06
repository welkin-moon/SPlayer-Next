import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { EQUALIZER_PRESETS } from "@shared/constants/equalizer";
import type { DownloadTask } from "@shared/types/download";
import type { RendererPlaybackSettings } from "@shared/types/music";
import type { Track } from "@shared/types/player";
import type { PlaylistDetail, PlaylistSummary } from "@shared/types/playlist";
import type { SystemConfig } from "@shared/types/settings";
import { getByPath, setByPath } from "@shared/utils/path";

const state = vi.hoisted(() => ({
  windowAvailable: true,
  config: null as unknown as SystemConfig,
  rendererSettings: {
    songLevel: "hq",
    allowTrialPlay: false,
    preloadNextTrack: true,
    transitionMode: "crossfade",
    transitionPreference: "standard",
    pauseOnDeviceSwitch: false,
    rememberDeviceVolume: true,
    layout: "classic",
  } as RendererPlaybackSettings,
  speed: 1,
  pitch: 0,
  pitchSync: true,
  selectedDeviceId: null as string | null,
  currentTrack: null as Track | null,
  localPlaylists: [] as PlaylistDetail[],
  downloadTasks: [] as DownloadTask[],
}));

const mocks = vi.hoisted(() => ({
  sendToMain: vi.fn(),
  broadcast: vi.fn(),
  setConfigValue: vi.fn(),
  cancelPendingReinit: vi.fn(),
  mediaSetRate: vi.fn(),
  nowPlayingOnSpeedChange: vi.fn(),
  playerControl: {
    getStatus: vi.fn(),
    getQueue: vi.fn(),
    getRendererSettings: vi.fn(),
    updateRendererSettings: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    next: vi.fn(),
    prev: vi.fn(),
    seek: vi.fn(),
    setVolume: vi.fn(),
    playTrack: vi.fn(),
    playTracks: vi.fn(),
    addToQueue: vi.fn(),
    setRepeat: vi.fn(),
    setShuffle: vi.fn(),
    toggleLike: vi.fn(),
    syncOutputDevice: vi.fn(),
  },
  enginePlayer: {
    getStatus: vi.fn(),
    getOutputDevices: vi.fn(),
    getDefaultDeviceName: vi.fn(),
    getSelectedDeviceName: vi.fn(),
    setOutputDevice: vi.fn(),
    pauseImmediately: vi.fn(),
    setSpeed: vi.fn(),
    getSpeed: vi.fn(),
    setPitch: vi.fn(),
    getPitch: vi.fn(),
    setPitchSync: vi.fn(),
    getPitchSync: vi.fn(),
  },
  downloadManager: {
    list: vi.fn(),
    enqueue: vi.fn(),
    enqueueMany: vi.fn(),
    cancel: vi.fn(),
    remove: vi.fn(),
    clearFinished: vi.fn(),
    lookupDownloadedFile: vi.fn(),
  },
  callNetease: vi.fn(),
  callQQMusic: vi.fn(),
  callKugou: vi.fn(),
  callYTMusic: vi.fn(),
  getStreamingConfig: vi.fn(),
  getStreamingPlaylists: vi.fn(),
  withStreamingAdapter: vi.fn(),
}));

vi.mock("@main/utils/config", () => ({ appVersion: "1.2.1" }));
vi.mock("@main/window", () => ({
  getMainWindow: () =>
    state.windowAvailable
      ? {
          isDestroyed: () => false,
          webContents: { isDestroyed: () => false },
        }
      : null,
}));
vi.mock("@main/utils/broadcast", () => ({
  sendToMain: mocks.sendToMain,
  broadcast: mocks.broadcast,
}));
vi.mock("@main/store", () => ({
  store: {
    get store() {
      return state.config;
    },
    get: (keyPath: string) => getByPath(state.config, keyPath),
    set: (keyPath: string, value: unknown) => {
      setByPath(state.config, keyPath, value);
    },
  },
}));
vi.mock("@main/store/applyChange", () => ({
  setConfigValue: (keyPath: string, value: unknown) => {
    mocks.setConfigValue(keyPath, value);
    setByPath(state.config, keyPath, value);
  },
}));
vi.mock("@main/services/playerControl", () => ({
  playerControl: mocks.playerControl,
}));
vi.mock("@main/services/nowPlaying", () => ({
  lightSnapshot: () => ({
    track: state.currentTrack,
    position: 1000,
    state: "playing",
    playing: true,
    speed: state.speed,
    lyricOffsetMs: 0,
    lyricAvailable: false,
    lyricLineCount: 0,
    sendTimestamp: 1000,
  }),
  onSpeedChange: mocks.nowPlayingOnSpeedChange,
}));
vi.mock("@main/services/engine", () => ({
  getPlayer: () => mocks.enginePlayer,
}));
vi.mock("@main/services/device", () => ({
  cancelPendingReinit: mocks.cancelPendingReinit,
}));
vi.mock("@main/services/media", () => ({
  setRate: mocks.mediaSetRate,
}));
vi.mock("@main/database", () => ({
  getAlbumList: () => [],
  getArtistList: () => [],
  getRandomTracks: () => [],
  getTrackCount: () => 0,
  searchTracks: () => [],
}));
vi.mock("@main/database/playlists", () => ({
  getPlaylists: (): PlaylistSummary[] =>
    state.localPlaylists.map(({ tracks: _tracks, ...summary }) => summary),
  getPlaylist: (id: string): PlaylistDetail | null =>
    state.localPlaylists.find((item) => item.id === id) ?? null,
  createPlaylist: (input: { type: "local"; title: string; description?: string }) => {
    const created: PlaylistDetail = {
      id: `pl_${state.localPlaylists.length + 1}`,
      type: "local",
      title: input.title,
      description: input.description,
      trackCount: 0,
      createTime: 100,
      updateTime: 100,
      tracks: [],
    };
    state.localPlaylists.unshift(created);
    const { tracks: _tracks, ...summary } = created;
    return summary;
  },
  updatePlaylist: (id: string, input: { title?: string; description?: string }) => {
    const target = state.localPlaylists.find((item) => item.id === id);
    if (!target) return null;
    if (input.title !== undefined) target.title = input.title;
    if (input.description !== undefined) target.description = input.description;
    target.updateTime = 200;
    const { tracks: _tracks, ...summary } = target;
    return summary;
  },
  deletePlaylist: (id: string) => {
    state.localPlaylists = state.localPlaylists.filter((item) => item.id !== id);
  },
  addPlaylistTracks: (id: string, trackIds: string[]) => {
    const target = state.localPlaylists.find((item) => item.id === id);
    if (!target) return 0;
    const existing = new Set(target.tracks.map((track) => track.id));
    let added = 0;
    for (const trackId of trackIds) {
      if (existing.has(trackId)) continue;
      target.tracks.push(sampleTrack(trackId, "local"));
      existing.add(trackId);
      added++;
    }
    target.trackCount = target.tracks.length;
    return added;
  },
  removePlaylistTracks: (id: string, trackIds: string[]) => {
    const target = state.localPlaylists.find((item) => item.id === id);
    if (!target) return 0;
    const before = target.tracks.length;
    const removeSet = new Set(trackIds);
    target.tracks = target.tracks.filter((track) => !removeSet.has(track.id));
    target.trackCount = target.tracks.length;
    return before - target.tracks.length;
  },
}));
vi.mock("@main/database/streaming/playlists", () => ({
  getPlaylists: mocks.getStreamingPlaylists,
}));
vi.mock("@main/services/streaming/config", () => ({
  getStreamingConfig: mocks.getStreamingConfig,
}));
vi.mock("@main/services/streaming/connection", () => ({
  withStreamingAdapter: mocks.withStreamingAdapter,
}));
vi.mock("@main/apis/netease", () => ({
  callNetease: mocks.callNetease,
}));
vi.mock("@main/apis/qqmusic", () => ({
  callQQMusic: mocks.callQQMusic,
}));
vi.mock("@main/apis/kugou", () => ({
  callKugou: mocks.callKugou,
}));
vi.mock("@main/apis/ytmusic", () => ({
  callYTMusic: mocks.callYTMusic,
}));
vi.mock("@main/services/downloadManager", () => mocks.downloadManager);

const sampleTrack = (id: string, source: Track["source"] = "netease"): Track => ({
  id,
  source,
  title: `Track ${id}`,
  artists: [{ name: "Artist A" }],
  album: { name: "Album A" },
  duration: 210_000,
});

const parseToolJson = (result: Awaited<ReturnType<Client["callTool"]>>) => {
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(result.isError).not.toBe(true);
  return JSON.parse(content[0]?.text ?? "null");
};

const getErrorText = (result: Awaited<ReturnType<Client["callTool"]>>): string => {
  const content = result.content as Array<{ type: string; text?: string }>;
  expect(result.isError).toBe(true);
  return content[0]?.text ?? "";
};

describe("MCP Server 工具与资源扩展", () => {
  let client: Client;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    vi.clearAllMocks();
    state.windowAvailable = true;
    state.config = structuredClone(defaultSystemConfig);
    state.config.mcp.accessKey = "super-secret-mcp-key";
    state.config.download.dir = "C:\\Private\\Downloads";
    state.config.cache.dir = "C:\\Private\\Cache";
    state.config.library.scanDirs = ["C:\\Private\\Music"];
    state.config.localLyric.repoDirs = ["C:\\Private\\Lyrics"];
    state.config.system.networkProxy = {
      protocol: "http",
      host: "user:pass@127.0.0.1",
      port: 7890,
    };
    state.rendererSettings = {
      songLevel: "hq",
      allowTrialPlay: false,
      preloadNextTrack: true,
      transitionMode: "crossfade",
      transitionPreference: "standard",
      pauseOnDeviceSwitch: false,
      rememberDeviceVolume: true,
      layout: "classic",
    };
    state.speed = 1;
    state.pitch = 0;
    state.pitchSync = true;
    state.selectedDeviceId = null;
    state.currentTrack = sampleTrack("now-1", "netease");
    state.localPlaylists = [
      {
        id: "pl_init",
        type: "local",
        title: "初始歌单",
        description: "简介",
        trackCount: 2,
        createTime: 10,
        updateTime: 20,
        tracks: [sampleTrack("loc-1", "local"), sampleTrack("loc-2", "local")],
      },
    ];
    state.downloadTasks = [
      {
        taskId: "dl-done",
        status: "done",
        track: sampleTrack("s1", "netease"),
        qualityLevel: "lossless",
        received: 1000,
        total: 1000,
        filePath: "C:\\Music\\s1.flac",
        createdAt: 200,
        finishedAt: 250,
      },
      {
        taskId: "dl-failed",
        status: "failed",
        track: sampleTrack("s2", "qqmusic"),
        qualityLevel: "hq",
        received: 0,
        total: 0,
        errorCode: "UNKNOWN",
        createdAt: 100,
        finishedAt: 120,
      },
    ];

    mocks.playerControl.getStatus.mockReturnValue({
      state: "playing",
      positionMs: 1000,
      durationMs: 210_000,
      volume: 0.8,
      isFinished: false,
      currentIndex: 0,
      repeat: "list",
      shuffle: "off",
    });
    mocks.playerControl.getRendererSettings.mockImplementation(async () => {
      if (!state.windowAvailable) throw new Error("Playback window is unavailable");
      return { ...state.rendererSettings };
    });
    mocks.playerControl.updateRendererSettings.mockImplementation(
      async (patch: Partial<RendererPlaybackSettings>) => {
        if (!state.windowAvailable) throw new Error("Playback window is unavailable");
        Object.assign(state.rendererSettings, patch);
        return { ...state.rendererSettings };
      },
    );

    mocks.enginePlayer.getStatus.mockReturnValue({
      state: "playing",
      position: 1,
      duration: 210,
      volume: 0.8,
      isFinished: false,
    });
    mocks.enginePlayer.getOutputDevices.mockReturnValue([
      { id: "dev-1", name: "Speakers", isDefault: true },
      { id: "dev-2", name: "Headphones", isDefault: false },
    ]);
    mocks.enginePlayer.getDefaultDeviceName.mockReturnValue("Speakers");
    mocks.enginePlayer.getSelectedDeviceName.mockImplementation(() => state.selectedDeviceId);
    mocks.enginePlayer.setOutputDevice.mockImplementation(async (id?: string) => {
      state.selectedDeviceId = id ?? null;
    });
    mocks.enginePlayer.setSpeed.mockImplementation((speed: number) => {
      state.speed = speed;
    });
    mocks.enginePlayer.getSpeed.mockImplementation(() => state.speed);
    mocks.enginePlayer.setPitch.mockImplementation((pitch: number) => {
      state.pitch = pitch;
    });
    mocks.enginePlayer.getPitch.mockImplementation(() => state.pitch);
    mocks.enginePlayer.setPitchSync.mockImplementation((sync: boolean) => {
      state.pitchSync = sync;
    });
    mocks.enginePlayer.getPitchSync.mockImplementation(() => state.pitchSync);

    mocks.downloadManager.list.mockImplementation(() => [...state.downloadTasks]);
    mocks.downloadManager.enqueue.mockReturnValue({ ok: true });
    mocks.downloadManager.enqueueMany.mockImplementation((reqs: unknown[]) =>
      reqs.map(() => ({ ok: true })),
    );
    mocks.downloadManager.lookupDownloadedFile.mockResolvedValue("C:\\Music\\s1.flac");

    mocks.getStreamingConfig.mockReturnValue({
      servers: [{ id: "srv-1", name: "Navidrome" }],
      activeServerId: "srv-1",
    });
    mocks.getStreamingPlaylists.mockReturnValue([
      { id: "sp-1", name: "Stream Mix", trackCount: 1, owner: "admin" },
    ]);
    mocks.withStreamingAdapter.mockResolvedValue([sampleTrack("st-1", "streaming")]);

    const { createMcpServer } = await import("./server");
    const server = createMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    closeServer = async () => {
      await client.close();
      await server.close();
    };
  });

  afterEach(async () => {
    await closeServer();
  });

  it("注册全部既有与新增工具及资源，并保持正确注解", async () => {
    const { tools } = await client.listTools();
    const toolMap = new Map(tools.map((tool) => [tool.name, tool]));

    // 保留全部 18 个既有播放与曲库工具
    for (const legacy of [
      "get_playback_status",
      "get_now_playing",
      "get_queue",
      "play",
      "pause",
      "stop",
      "next_track",
      "previous_track",
      "seek",
      "set_volume",
      "play_track",
      "set_play_mode",
      "add_to_queue",
      "search_library",
      "search_online_songs",
      "get_random_tracks",
      "list_albums",
      "list_artists",
    ]) {
      expect(toolMap.has(legacy)).toBe(true);
    }

    // 新增 24 个歌单 / 下载 / 配置工具
    for (const added of [
      "list_playlists",
      "get_playlist",
      "create_local_playlist",
      "update_local_playlist",
      "delete_local_playlist",
      "add_tracks_to_playlist",
      "remove_tracks_from_playlist",
      "play_playlist",
      "get_download_settings_and_status",
      "list_downloads",
      "start_download",
      "cancel_download",
      "retry_download",
      "remove_download",
      "clear_finished_downloads",
      "lookup_downloaded_track",
      "get_audio_devices",
      "set_output_device",
      "set_playback_speed_pitch",
      "get_equalizer",
      "set_equalizer",
      "toggle_like",
      "get_settings",
      "update_settings",
    ]) {
      expect(toolMap.has(added)).toBe(true);
    }

    expect(toolMap.get("delete_local_playlist")?.annotations?.destructiveHint).toBe(true);
    expect(toolMap.get("remove_download")?.annotations?.destructiveHint).toBe(true);
    expect(toolMap.get("get_settings")?.annotations?.readOnlyHint).toBe(true);

    const { resources } = await client.listResources();
    expect(resources.map((item) => item.uri).sort()).toEqual([
      "splayer://downloads/summary",
      "splayer://library/summary",
      "splayer://now-playing",
      "splayer://playlists",
      "splayer://settings/playback",
    ]);
  });

  it("支持本地歌单 CRUD、曲目增删、事件广播与播放歌单", async () => {
    const created = parseToolJson(
      await client.callTool({
        name: "create_local_playlist",
        arguments: { title: "夜间工作", description: "专注列表" },
      }),
    );
    expect(created.ok).toBe(true);
    const playlistId = created.playlist.id as string;
    expect(mocks.sendToMain).toHaveBeenCalledWith("playlist:changed");

    const updated = parseToolJson(
      await client.callTool({
        name: "update_local_playlist",
        arguments: { id: playlistId, title: "夜间专注" },
      }),
    );
    expect(updated.playlist.title).toBe("夜间专注");

    const added = parseToolJson(
      await client.callTool({
        name: "add_tracks_to_playlist",
        arguments: { playlistId, trackIds: ["t-1", "t-2", "t-3"] },
      }),
    );
    expect(added.added).toBe(3);

    const detail = parseToolJson(
      await client.callTool({
        name: "get_playlist",
        arguments: { scope: "local", id: playlistId, offset: 1, limit: 1 },
      }),
    );
    expect(detail.total).toBe(3);
    expect(detail.tracks).toHaveLength(1);
    expect(detail.tracks[0].id).toBe("t-2");

    const played = parseToolJson(
      await client.callTool({
        name: "play_playlist",
        arguments: { scope: "local", id: playlistId, startIndex: 1 },
      }),
    );
    expect(played).toMatchObject({ ok: true, id: playlistId, count: 3, startIndex: 1 });
    expect(mocks.playerControl.playTracks).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ id: "t-1" })]),
      1,
      expect.objectContaining({ originId: playlistId, originType: "playlist" }),
    );

    const removed = parseToolJson(
      await client.callTool({
        name: "remove_tracks_from_playlist",
        arguments: { playlistId, trackIds: ["t-2"] },
      }),
    );
    expect(removed.removed).toBe(1);

    const deleted = parseToolJson(
      await client.callTool({
        name: "delete_local_playlist",
        arguments: { id: playlistId },
      }),
    );
    expect(deleted).toEqual({ ok: true, id: playlistId });
  });

  it("支持流媒体与在线歌单查询及 splayer://playlists 资源", async () => {
    const streaming = parseToolJson(
      await client.callTool({ name: "list_playlists", arguments: { scope: "streaming" } }),
    );
    expect(streaming.total).toBe(1);
    expect(streaming.playlists[0].serverId).toBe("srv-1");

    mocks.callNetease.mockImplementation(async (name: string) => {
      if (name === "login_status") {
        return { body: { data: { account: { id: 42 } } } };
      }
      if (name === "user_playlist") {
        return {
          body: {
            code: 200,
            playlist: [{ id: 1001, name: "云端收藏", trackCount: 12 }],
          },
        };
      }
      return { body: { code: 200 } };
    });

    const online = parseToolJson(
      await client.callTool({
        name: "list_playlists",
        arguments: { scope: "online", platform: "netease" },
      }),
    );
    expect(online.playlists[0]).toMatchObject({ id: "1001", title: "云端收藏" });

    const resource = await client.readResource({ uri: "splayer://playlists" });
    const parsed = JSON.parse((resource.contents[0] as { text: string }).text);
    expect(parsed.local).toHaveLength(1);
    expect(parsed.streaming).toHaveLength(1);
  });

  it("支持下载状态摘要、筛选分页、入队、取消、重试、删除与查询，且不泄露下载路径", async () => {
    const status = parseToolJson(
      await client.callTool({ name: "get_download_settings_and_status", arguments: {} }),
    );
    expect(status.hasCustomDir).toBe(true);
    expect(status.counts).toMatchObject({ total: 2, done: 1, failed: 1 });
    expect("dir" in status).toBe(false);
    expect(JSON.stringify(status)).not.toContain("C:\\\\Private\\\\Downloads");

    const filtered = parseToolJson(
      await client.callTool({
        name: "list_downloads",
        arguments: { status: "failed", offset: 0, limit: 10 },
      }),
    );
    expect(filtered.total).toBe(1);
    expect(filtered.tasks[0].taskId).toBe("dl-failed");

    const started = parseToolJson(
      await client.callTool({
        name: "start_download",
        arguments: {
          tracks: [sampleTrack("n1", "netease"), sampleTrack("l1", "local")],
          quality: "hi-res",
        },
      }),
    );
    expect(mocks.downloadManager.enqueueMany).toHaveBeenCalledOnce();
    expect(started.results).toEqual([
      expect.objectContaining({ trackId: "n1", ok: true }),
      expect.objectContaining({ trackId: "l1", ok: false, reason: "local" }),
    ]);

    const retried = parseToolJson(
      await client.callTool({
        name: "retry_download",
        arguments: { taskId: "dl-failed", quality: "lossless" },
      }),
    );
    expect(retried).toEqual({ ok: true, taskId: "dl-failed" });
    expect(mocks.downloadManager.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: "dl-failed", qualityLevel: "lossless" }),
    );

    parseToolJson(
      await client.callTool({ name: "cancel_download", arguments: { taskId: "dl-failed" } }),
    );
    expect(mocks.downloadManager.cancel).toHaveBeenCalledWith("dl-failed");

    parseToolJson(
      await client.callTool({ name: "remove_download", arguments: { taskId: "dl-done" } }),
    );
    expect(mocks.downloadManager.remove).toHaveBeenCalledWith("dl-done");

    parseToolJson(await client.callTool({ name: "clear_finished_downloads", arguments: {} }));
    expect(mocks.downloadManager.clearFinished).toHaveBeenCalledOnce();

    const lookup = parseToolJson(
      await client.callTool({
        name: "lookup_downloaded_track",
        arguments: { source: "netease", id: "s1" },
      }),
    );
    expect(lookup).toEqual({ found: true, filePath: "C:\\Music\\s1.flac" });

    // 主窗口不可用时拒绝发起下载
    state.windowAvailable = false;
    const blocked = await client.callTool({
      name: "start_download",
      arguments: { tracks: [sampleTrack("n2", "netease")] },
    });
    expect(getErrorText(blocked)).toContain("Playback window is unavailable");
  });

  it("支持音频设备切换、倍速变调、均衡器与喜欢切换", async () => {
    const devices = parseToolJson(
      await client.callTool({ name: "get_audio_devices", arguments: {} }),
    );
    expect(devices.devices).toHaveLength(2);

    const switched = parseToolJson(
      await client.callTool({
        name: "set_output_device",
        arguments: { deviceId: "dev-2", pauseBeforeSwitch: true },
      }),
    );
    expect(switched).toEqual({ ok: true, deviceId: "dev-2" });
    expect(mocks.cancelPendingReinit).toHaveBeenCalledOnce();
    expect(mocks.enginePlayer.pauseImmediately).toHaveBeenCalledOnce();
    expect(mocks.enginePlayer.setOutputDevice).toHaveBeenCalledWith("dev-2");
    expect(mocks.setConfigValue).toHaveBeenCalledWith("player.outputDevice", "dev-2");
    expect(mocks.playerControl.syncOutputDevice).toHaveBeenCalledWith("dev-2");

    const invalidDevice = await client.callTool({
      name: "set_output_device",
      arguments: { deviceId: "missing-dev" },
    });
    expect(getErrorText(invalidDevice)).toContain("未找到音频输出设备");

    const tempo = parseToolJson(
      await client.callTool({
        name: "set_playback_speed_pitch",
        arguments: { speed: 1.25, pitch: 2, pitchSync: false },
      }),
    );
    expect(tempo).toEqual({ ok: true, speed: 1.25, pitch: 2, pitchSync: false });
    expect(mocks.mediaSetRate).toHaveBeenCalledWith(1.25);
    expect(mocks.nowPlayingOnSpeedChange).toHaveBeenCalledWith(1.25);

    const eqUpdated = parseToolJson(
      await client.callTool({
        name: "set_equalizer",
        arguments: { enabled: true, preset: "rock", preamp: 3 },
      }),
    );
    expect(eqUpdated.equalizer).toMatchObject({
      enabled: true,
      preset: "rock",
      bands: [...EQUALIZER_PRESETS.rock],
      preamp: 3,
    });

    const eqRead = parseToolJson(await client.callTool({ name: "get_equalizer", arguments: {} }));
    expect(eqRead.frequencies).toHaveLength(10);
    expect(eqRead.preset).toBe("rock");

    const liked = parseToolJson(await client.callTool({ name: "toggle_like", arguments: {} }));
    expect(liked).toMatchObject({ ok: true, track: { id: "now-1" } });
    expect(mocks.playerControl.toggleLike).toHaveBeenCalledOnce();
  });

  it("按白名单读写主进程与渲染端配置，严格脱敏并拒绝敏感与路径键", async () => {
    const allSettings = parseToolJson(
      await client.callTool({ name: "get_settings", arguments: {} }),
    );
    const serialized = JSON.stringify(allSettings);
    expect(serialized).not.toContain("super-secret-mcp-key");
    expect(serialized).not.toContain("user:pass@");
    expect(serialized).not.toContain("C:\\\\Private\\\\Downloads");
    expect(serialized).not.toContain("C:\\\\Private\\\\Cache");
    expect(serialized).not.toContain("C:\\\\Private\\\\Music");
    expect(serialized).not.toContain("C:\\\\Private\\\\Lyrics");
    expect(allSettings.proxy.networkProxy.host).toBe("127.0.0.1");
    expect(allSettings.playback.songLevel).toBe("hq");

    const updated = parseToolJson(
      await client.callTool({
        name: "update_settings",
        arguments: {
          changes: {
            "player.autoPlay": true,
            "player.fadeDuration": 350,
            "player.songLevel": "lossless",
            "player.transitionMode": "automix",
            "download.quality": "hi-res",
            "cache.songCache.enabled": true,
          },
        },
      }),
    );
    expect(updated.ok).toBe(true);
    expect(state.config.player.autoPlay).toBe(true);
    expect(state.config.player.fadeDuration).toBe(350);
    expect(state.config.download.quality).toBe("hi-res");
    expect(state.config.cache.songCache.enabled).toBe(true);
    expect(state.rendererSettings.songLevel).toBe("lossless");
    expect(state.rendererSettings.transitionMode).toBe("automix");

    // 严格拒绝敏感键、路径键，且整批原子拒绝不写入合法键
    for (const forbiddenKey of [
      "mcp.accessKey",
      "mcp.enabled",
      "mcp.port",
      "externalApi.enabled",
      "update.channel",
      "download.dir",
      "cache.dir",
      "library.scanDirs",
      "localLyric.repoDir",
    ]) {
      mocks.setConfigValue.mockClear();
      const rejected = await client.callTool({
        name: "update_settings",
        arguments: {
          changes: {
            "player.autoPlay": false,
            [forbiddenKey]: "tampered",
          },
        },
      });
      expect(getErrorText(rejected)).toContain(forbiddenKey);
      expect(mocks.setConfigValue).not.toHaveBeenCalled();
    }

    // 拒绝含路径穿越的下载文件名模板
    const badTemplate = await client.callTool({
      name: "update_settings",
      arguments: { changes: { "download.fileTemplate": "../evil/{title}" } },
    });
    expect(getErrorText(badTemplate)).toContain("文件名模板不能包含路径分隔符");

    // 读取 splayer://settings/playback 资源
    const resource = await client.readResource({ uri: "splayer://settings/playback" });
    const parsed = JSON.parse((resource.contents[0] as { text: string }).text);
    expect(parsed.playback.songLevel).toBe("lossless");
    expect(parsed.audio.volume).toBe(1);
  });
});
