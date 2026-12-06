/**
 * 在线平台搜索分发
 * 对外暴露 searchSongs / searchAlbums / searchArtists / searchPlaylists
 */

import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import type { Platform } from "@shared/types/platform";
import * as netease from "./netease";
import * as qqmusic from "./qqmusic";
import * as kugou from "./kugou";
import * as ytmusic from "./ytmusic";

/** 搜索结果通用 */
export interface SearchResult<T> {
  items: T[];
  total: number;
  hasMore: boolean;
  /** 服务端实际消耗的记录位置 */
  nextOffset?: number;
  /** YTM 下一页的搜索游标 */
  nextContinuation?: string;
  /** 可在列表展示后再验证网易云母带 */
  enrichTracks?: () => Promise<Track[]>;
}

/** 搜索界面的分页参数，原有调用方可继续传 offset */
export interface SearchPageOptions {
  page?: number;
  continuation?: string;
  deferNeteaseMaster?: boolean;
}

const unsupported = (platform: Platform, category: string): never => {
  throw new Error(`Search not yet supported: ${platform}.${category}`);
};

/**
 * 搜索单曲
 * @param platform - 音乐平台
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 单页条数
 * @param options - 显式页码或续页游标
 * @returns 单曲搜索结果
 */
export const searchSongs = (
  platform: Platform,
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<Track>> => {
  if (platform === "netease")
    return netease.songs(keyword, offset, limit, options?.deferNeteaseMaster);
  if (platform === "qqmusic") return qqmusic.songs(keyword, offset, limit, options);
  if (platform === "kugou") return kugou.songs(keyword, offset, limit, options);
  if (platform === "ytmusic") return ytmusic.songs(keyword, offset, limit, options);
  return unsupported(platform, "songs");
};

/**
 * 搜索专辑
 * @param platform - 音乐平台
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 单页条数
 * @param options - 显式页码或续页游标
 * @returns 专辑搜索结果
 */
export const searchAlbums = (
  platform: Platform,
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  if (platform === "netease") return netease.albums(keyword, offset, limit);
  if (platform === "qqmusic") return qqmusic.albums(keyword, offset, limit, options);
  if (platform === "kugou") return kugou.albums(keyword, offset, limit, options);
  if (platform === "ytmusic") return ytmusic.albums(keyword, offset, limit, options);
  return unsupported(platform, "albums");
};

/**
 * 搜索歌手
 * @param platform - 音乐平台
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 单页条数
 * @param options - 显式页码或续页游标
 * @returns 歌手搜索结果
 */
export const searchArtists = (
  platform: Platform,
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  if (platform === "netease") return netease.artists(keyword, offset, limit);
  if (platform === "qqmusic") return qqmusic.artists(keyword, offset, limit, options);
  if (platform === "kugou") return kugou.artists(keyword, offset, limit, options);
  if (platform === "ytmusic") return ytmusic.artists(keyword, offset, limit, options);
  return unsupported(platform, "artists");
};

/**
 * 搜索歌单
 * @param platform - 音乐平台
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 单页条数
 * @param options - 显式页码或续页游标
 * @returns 歌单搜索结果
 */
export const searchPlaylists = (
  platform: Platform,
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  if (platform === "netease") return netease.playlists(keyword, offset, limit);
  if (platform === "qqmusic") return qqmusic.playlists(keyword, offset, limit, options);
  if (platform === "kugou") return kugou.playlists(keyword, offset, limit, options);
  if (platform === "ytmusic") return ytmusic.playlists(keyword, offset, limit, options);
  return unsupported(platform, "playlists");
};

export * from "./aggregate";
