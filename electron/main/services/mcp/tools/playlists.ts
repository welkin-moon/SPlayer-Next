import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import {
  addPlaylistTracks,
  createPlaylist,
  deletePlaylist,
  getPlaylist,
  getPlaylists,
  removePlaylistTracks,
  updatePlaylist,
} from "@main/database/playlists";
import { getPlaylists as getStreamingPlaylists } from "@main/database/streaming/playlists";
import { getStreamingConfig } from "@main/services/streaming/config";
import { withStreamingAdapter } from "@main/services/streaming/connection";
import { callNetease } from "@main/apis/netease";
import { callQQMusic } from "@main/apis/qqmusic";
import { callKugou } from "@main/apis/kugou";
import { kugouToTrack, neteaseToTrack, qqMusicToTrack } from "@main/services/music/onlineSearch";
import { playerControl } from "@main/services/playerControl";
import { sendToMain } from "@main/utils/broadcast";
import type { PlaybackContext, Track } from "@shared/types/player";
import type { Platform } from "@shared/types/platform";
import type { NeteaseSong } from "@shared/types/platform/netease";
import type { QMSong } from "@shared/types/platform/qqmusic";
import type { KGSong } from "@shared/types/platform/kugou";
import { jsonContent, jsonResource, requireMainWindow } from "../helpers";

const PLAYLIST_SCOPE = z.enum(["local", "streaming", "online"]);
const ONLINE_PLATFORM = z.enum(["netease", "qqmusic", "kugou"]);
const SONG_DETAIL_BATCH = 500;

interface PlaylistSummaryView {
  id: string;
  scope: "local" | "streaming" | "online";
  title: string;
  description?: string;
  cover?: string;
  trackCount: number;
  owner?: string;
  serverId?: string;
  serverName?: string;
  platform?: Platform;
  createTime?: number;
  updateTime?: number;
}

interface NeteaseRawPlaylist {
  id: number | string;
  name?: string;
  description?: string | null;
  coverImgUrl?: string;
  trackCount?: number;
  creator?: { nickname?: string };
  tracks?: NeteaseSong[];
  trackIds?: Array<{ id: number }>;
}

/** 通知主窗口刷新本地歌单列表 */
const notifyLocalPlaylistsChanged = (): void => {
  sendToMain("playlist:changed");
};

/**
 * 列出指定或全部流媒体服务器已同步的歌单摘要
 * @param serverId - 可选流媒体服务器 ID
 * @returns 流媒体歌单摘要列表
 */
const listStreamingPlaylists = (serverId?: string): PlaylistSummaryView[] => {
  const { servers } = getStreamingConfig();
  const targets = serverId ? servers.filter((server) => server.id === serverId) : servers;
  if (serverId && targets.length === 0) {
    throw new Error(`找不到流媒体服务器: ${serverId}`);
  }
  return targets.flatMap((server) =>
    getStreamingPlaylists(server.id).map((playlist) => ({
      id: playlist.id ?? "",
      scope: "streaming" as const,
      title: playlist.name,
      description: playlist.description,
      cover: playlist.cover,
      trackCount: playlist.trackCount ?? 0,
      owner: playlist.owner,
      serverId: server.id,
      serverName: server.name,
    })),
  );
};

/**
 * 列出在线平台的个人歌单摘要
 * @param platform - 在线平台，默认 netease
 * @returns 在线歌单摘要列表
 */
const listOnlinePlaylists = async (platform: Platform): Promise<PlaylistSummaryView[]> => {
  if (platform !== "netease") {
    throw new Error(
      `平台 ${platform} 暂不支持列出个人歌单列表，请直接通过 get_playlist 或 play_playlist 传入歌单 ID`,
    );
  }
  const statusRes = await callNetease("login_status", {});
  const data = statusRes.body?.data as
    { account?: { id?: number | string }; profile?: { userId?: number | string } } | undefined;
  const uid = data?.account?.id ?? data?.profile?.userId;
  if (!uid) {
    throw new Error("未登录网易云音乐账号，无法读取在线歌单列表");
  }
  const { body } = await callNetease("user_playlist", { uid, limit: 1000, offset: 0 });
  if (body?.code !== 200) {
    throw new Error(body?.message ?? body?.msg ?? "读取网易云音乐歌单列表失败");
  }
  const list = (body?.playlist ?? []) as NeteaseRawPlaylist[];
  return list.map((item) => ({
    id: String(item.id),
    scope: "online" as const,
    platform: "netease",
    title: item.name ?? "",
    description: item.description ?? undefined,
    cover: item.coverImgUrl,
    trackCount: item.trackCount ?? 0,
    owner: item.creator?.nickname,
  }));
};

/**
 * 按需补齐网易云歌单中缺失详情的歌曲切片
 * @param raw - 网易云 playlist_detail 原始歌单对象
 * @param start - 切片起始下标
 * @param end - 切片结束下标（不含）
 * @returns 指定范围内的 Track 列表与总数
 */
const loadNeteasePlaylistWindow = async (
  raw: NeteaseRawPlaylist,
  start: number,
  end?: number,
): Promise<{ total: number; tracks: Track[] }> => {
  const inlineTracks = (raw.tracks ?? []).map(neteaseToTrack);
  const trackIds = (raw.trackIds ?? []).map((item) => String(item.id));
  if (trackIds.length === 0) {
    return { total: inlineTracks.length, tracks: inlineTracks.slice(start, end) };
  }
  const byId = new Map(inlineTracks.map((track) => [track.id, track]));
  const wantedIds = trackIds.slice(start, end);
  const missingIds = wantedIds.filter((id) => !byId.has(id));
  for (let i = 0; i < missingIds.length; i += SONG_DETAIL_BATCH) {
    const chunk = missingIds.slice(i, i + SONG_DETAIL_BATCH);
    const { body } = await callNetease("song_detail", { ids: chunk.join(",") });
    if (body?.code !== 200) {
      throw new Error(body?.message ?? body?.msg ?? "获取网易云歌曲详情失败");
    }
    const songs = (body?.songs ?? []) as NeteaseSong[];
    for (const track of songs.map(neteaseToTrack)) {
      byId.set(track.id, track);
    }
  }
  const resolved = wantedIds.flatMap((id) => {
    const track = byId.get(id);
    return track ? [track] : [];
  });
  return { total: trackIds.length, tracks: resolved };
};

/**
 * 读取任意来源歌单的摘要与目标范围曲目
 * @param options - 歌单来源、ID、平台/服务器与曲目窗口
 * @returns 歌单摘要、曲目总数、目标范围曲目与播放上下文
 */
const loadPlaylistTracks = async (options: {
  scope: "local" | "streaming" | "online";
  id: string;
  platform?: Platform;
  serverId?: string;
  offset: number;
  limit?: number;
}): Promise<{
  summary: PlaylistSummaryView;
  total: number;
  tracks: Track[];
  context: PlaybackContext;
}> => {
  const { scope, id, offset, limit } = options;
  const sliceTracks = (all: Track[]): Track[] =>
    limit === undefined ? all.slice(offset) : all.slice(offset, offset + limit);

  if (scope === "local") {
    const detail = getPlaylist(id);
    if (!detail) throw new Error(`本地歌单不存在: ${id}`);
    return {
      summary: {
        id: detail.id,
        scope: "local",
        title: detail.title,
        description: detail.description,
        cover: detail.cover,
        trackCount: detail.tracks.length,
        createTime: detail.createTime,
        updateTime: detail.updateTime,
      },
      total: detail.tracks.length,
      tracks: sliceTracks(detail.tracks),
      context: {
        provider: "local",
        originId: detail.id,
        originType: "playlist",
        originName: detail.title,
      },
    };
  }

  if (scope === "streaming") {
    const { servers, activeServerId } = getStreamingConfig();
    const serverId = options.serverId ?? activeServerId ?? undefined;
    if (!serverId) throw new Error("未指定流媒体服务器 ID 且当前无激活服务器");
    const server = servers.find((item) => item.id === serverId);
    if (!server) throw new Error(`找不到流媒体服务器: ${serverId}`);
    const cached = getStreamingPlaylists(serverId).find((item) => item.id === id);
    const tracks = await withStreamingAdapter(serverId, (config, adapter) =>
      adapter.getPlaylistSongs(config, id),
    );
    const title = cached?.name ?? id;
    return {
      summary: {
        id,
        scope: "streaming",
        title,
        description: cached?.description,
        cover: cached?.cover,
        trackCount: tracks.length,
        owner: cached?.owner,
        serverId,
        serverName: server.name,
      },
      total: tracks.length,
      tracks: sliceTracks(tracks),
      context: {
        provider: "streaming",
        originId: id,
        originType: "playlist",
        originName: title,
      },
    };
  }

  const platform: Platform = options.platform ?? "netease";
  if (platform === "netease") {
    const { body } = await callNetease("playlist_detail", { id });
    if (body?.code !== 200 || !body?.playlist) {
      throw new Error(body?.message ?? body?.msg ?? "读取网易云歌单失败");
    }
    const raw = body.playlist as NeteaseRawPlaylist;
    const end = limit === undefined ? undefined : offset + limit;
    const { total, tracks } = await loadNeteasePlaylistWindow(raw, offset, end);
    const title = raw.name ?? id;
    return {
      summary: {
        id: String(raw.id ?? id),
        scope: "online",
        platform: "netease",
        title,
        description: raw.description ?? undefined,
        cover: raw.coverImgUrl,
        trackCount: raw.trackCount ?? total,
        owner: raw.creator?.nickname,
      },
      total,
      tracks,
      context: {
        provider: "netease",
        originId: String(raw.id ?? id),
        originType: "playlist",
        originName: title,
      },
    };
  }

  if (platform === "qqmusic") {
    const body = (await callQQMusic("song_list", { id })) as {
      code?: number;
      message?: string;
      id?: string | number;
      name?: string;
      description?: string;
      creator?: string;
      cover?: string;
      total?: number;
      songs?: QMSong[];
    };
    if (body.code !== 200) {
      throw new Error(body.message ?? "读取 QQ 音乐歌单失败");
    }
    const allTracks = (body.songs ?? []).map(qqMusicToTrack);
    const title = body.name || id;
    return {
      summary: {
        id: String(body.id ?? id),
        scope: "online",
        platform: "qqmusic",
        title,
        description: body.description,
        cover: body.cover,
        trackCount: body.total ?? allTracks.length,
        owner: body.creator,
      },
      total: allTracks.length,
      tracks: sliceTracks(allTracks),
      context: {
        provider: "qqmusic",
        originId: String(body.id ?? id),
        originType: "playlist",
        originName: title,
      },
    };
  }

  const body = (await callKugou("playlist", { id })) as {
    code?: number;
    message?: string;
    id?: string | number;
    name?: string;
    description?: string;
    creator?: string;
    cover?: string;
    total?: number;
    songs?: KGSong[];
  };
  if (body.code !== 200) {
    throw new Error(body.message ?? "读取酷狗音乐歌单失败");
  }
  const allTracks = (body.songs ?? []).map(kugouToTrack);
  const title = body.name || id;
  return {
    summary: {
      id: String(body.id ?? id),
      scope: "online",
      platform: "kugou",
      title,
      description: body.description,
      cover: body.cover,
      trackCount: body.total ?? allTracks.length,
      owner: body.creator,
    },
    total: allTracks.length,
    tracks: sliceTracks(allTracks),
    context: {
      provider: "kugou",
      originId: String(body.id ?? id),
      originType: "playlist",
      originName: title,
    },
  };
};

/**
 * 注册歌单查询、管理与播放 MCP 工具及资源
 * @param server - MCP 服务实例
 */
export const registerPlaylistTools = (server: McpServer): void => {
  server.registerTool(
    "list_playlists",
    {
      title: "列出歌单",
      description:
        "按来源列出歌单摘要。scope 支持 local（本地歌单）、streaming（已同步流媒体歌单）和 online（在线平台个人歌单，当前支持 netease）",
      inputSchema: {
        scope: PLAYLIST_SCOPE.default("local"),
        platform: ONLINE_PLATFORM.optional(),
        serverId: z.string().trim().min(1).optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ scope, platform, serverId }) => {
      if (scope === "local") {
        const playlists: PlaylistSummaryView[] = getPlaylists().map((item) => ({
          id: item.id,
          scope: "local",
          title: item.title,
          description: item.description,
          cover: item.cover,
          trackCount: item.trackCount,
          createTime: item.createTime,
          updateTime: item.updateTime,
        }));
        return jsonContent({ scope, total: playlists.length, playlists });
      }
      if (scope === "streaming") {
        const playlists = listStreamingPlaylists(serverId);
        return jsonContent({ scope, total: playlists.length, playlists });
      }
      const resolvedPlatform = platform ?? "netease";
      const playlists = await listOnlinePlaylists(resolvedPlatform);
      return jsonContent({
        scope,
        platform: resolvedPlatform,
        total: playlists.length,
        playlists,
      });
    },
  );

  server.registerTool(
    "get_playlist",
    {
      title: "获取歌单详情",
      description:
        "获取指定歌单的摘要与分页曲目列表。scope 支持 local/streaming/online；online 模式需指定 platform（默认 netease）；streaming 模式可传 serverId（省略时使用当前激活服务器）",
      inputSchema: {
        scope: PLAYLIST_SCOPE.default("local"),
        id: z.string().trim().min(1),
        platform: ONLINE_PLATFORM.optional(),
        serverId: z.string().trim().min(1).optional(),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ scope, id, platform, serverId, offset, limit }) => {
      const { summary, total, tracks } = await loadPlaylistTracks({
        scope,
        id,
        platform,
        serverId,
        offset,
        limit,
      });
      return jsonContent({ scope, playlist: summary, total, offset, limit, tracks });
    },
  );

  server.registerTool(
    "create_local_playlist",
    {
      title: "创建本地歌单",
      description: "在本地曲库数据库中新建一个本地歌单并同步刷新应用界面",
      inputSchema: {
        title: z.string().trim().min(1).max(100),
        description: z.string().max(500).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    ({ title, description }) => {
      const playlist = createPlaylist({ type: "local", title, description });
      notifyLocalPlaylistsChanged();
      return jsonContent({ ok: true, playlist });
    },
  );

  server.registerTool(
    "update_local_playlist",
    {
      title: "更新本地歌单",
      description: "修改本地歌单的名称或简介，并同步刷新应用界面",
      inputSchema: {
        id: z.string().trim().min(1),
        title: z.string().trim().min(1).max(100).optional(),
        description: z.string().max(500).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ id, title, description }) => {
      if (title === undefined && description === undefined) {
        throw new Error("至少需要提供 title 或 description 之一");
      }
      const playlist = updatePlaylist(id, { title, description });
      if (!playlist) throw new Error(`本地歌单不存在: ${id}`);
      notifyLocalPlaylistsChanged();
      return jsonContent({ ok: true, playlist });
    },
  );

  server.registerTool(
    "delete_local_playlist",
    {
      title: "删除本地歌单",
      description: "永久删除指定的本地歌单及其曲目关联（不会删除磁盘上的音频文件）",
      inputSchema: {
        id: z.string().trim().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    ({ id }) => {
      const exists = getPlaylists().some((item) => item.id === id);
      if (!exists) throw new Error(`本地歌单不存在: ${id}`);
      deletePlaylist(id);
      notifyLocalPlaylistsChanged();
      return jsonContent({ ok: true, id });
    },
  );

  server.registerTool(
    "add_tracks_to_playlist",
    {
      title: "添加曲目到歌单",
      description:
        "向本地歌单或网易云在线歌单批量添加曲目 ID（每次最多 100 首）。本地歌单仅接受本地曲库中已存在的 trackId",
      inputSchema: {
        scope: z.enum(["local", "online"]).default("local"),
        playlistId: z.string().trim().min(1),
        trackIds: z.array(z.string().trim().min(1)).min(1).max(100),
        platform: z.enum(["netease"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ scope, playlistId, trackIds }) => {
      if (scope === "local") {
        const exists = getPlaylists().some((item) => item.id === playlistId);
        if (!exists) throw new Error(`本地歌单不存在: ${playlistId}`);
        const added = addPlaylistTracks(playlistId, trackIds);
        if (added > 0) notifyLocalPlaylistsChanged();
        return jsonContent({ ok: true, scope, playlistId, added });
      }
      const { body } = await callNetease("playlist_tracks", {
        op: "add",
        pid: playlistId,
        tracks: trackIds.join(","),
      });
      if (body?.code !== 200) {
        throw new Error(body?.message ?? body?.msg ?? "添加歌曲到网易云歌单失败");
      }
      const added = typeof body.count === "number" ? body.count : trackIds.length;
      return jsonContent({ ok: true, scope, platform: "netease", playlistId, added });
    },
  );

  server.registerTool(
    "remove_tracks_from_playlist",
    {
      title: "从歌单移除曲目",
      description: "从本地歌单或网易云在线歌单批量移除指定曲目 ID（每次最多 100 首）",
      inputSchema: {
        scope: z.enum(["local", "online"]).default("local"),
        playlistId: z.string().trim().min(1),
        trackIds: z.array(z.string().trim().min(1)).min(1).max(100),
        platform: z.enum(["netease"]).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ scope, playlistId, trackIds }) => {
      if (scope === "local") {
        const exists = getPlaylists().some((item) => item.id === playlistId);
        if (!exists) throw new Error(`本地歌单不存在: ${playlistId}`);
        const removed = removePlaylistTracks(playlistId, trackIds);
        if (removed > 0) notifyLocalPlaylistsChanged();
        return jsonContent({ ok: true, scope, playlistId, removed });
      }
      const { body } = await callNetease("playlist_tracks", {
        op: "del",
        pid: playlistId,
        tracks: trackIds.join(","),
      });
      if (body?.code !== 200) {
        throw new Error(body?.message ?? body?.msg ?? "从网易云歌单移除歌曲失败");
      }
      return jsonContent({
        ok: true,
        scope,
        platform: "netease",
        playlistId,
        removed: trackIds.length,
      });
    },
  );

  server.registerTool(
    "play_playlist",
    {
      title: "播放歌单",
      description:
        "加载指定歌单的全部曲目替换播放队列并立即开始播放。可通过 startIndex 指定起始曲目下标（从 0 开始）",
      inputSchema: {
        scope: PLAYLIST_SCOPE.default("local"),
        id: z.string().trim().min(1),
        platform: ONLINE_PLATFORM.optional(),
        serverId: z.string().trim().min(1).optional(),
        startIndex: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ scope, id, platform, serverId, startIndex }) => {
      requireMainWindow();
      const { summary, tracks, context } = await loadPlaylistTracks({
        scope,
        id,
        platform,
        serverId,
        offset: 0,
      });
      if (tracks.length === 0) {
        throw new Error("歌单为空，无法播放");
      }
      const clampedIndex =
        startIndex === undefined ? undefined : Math.min(startIndex, tracks.length - 1);
      playerControl.playTracks(tracks, clampedIndex, context);
      return jsonContent({
        ok: true,
        scope,
        id: summary.id,
        title: summary.title,
        count: tracks.length,
        startIndex: clampedIndex ?? 0,
      });
    },
  );

  server.registerResource(
    "playlists",
    "splayer://playlists",
    {
      title: "SPlayer 歌单列表",
      description: "本地歌单与已同步流媒体歌单的摘要列表",
      mimeType: "application/json",
    },
    (uri) => {
      const local: PlaylistSummaryView[] = getPlaylists().map((item) => ({
        id: item.id,
        scope: "local",
        title: item.title,
        description: item.description,
        cover: item.cover,
        trackCount: item.trackCount,
        createTime: item.createTime,
        updateTime: item.updateTime,
      }));
      const streaming = listStreamingPlaylists();
      return jsonResource(uri, { local, streaming });
    },
  );
};
