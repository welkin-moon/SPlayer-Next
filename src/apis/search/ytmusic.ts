import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import { ytmusic as ytmApi } from "@/apis/ytmusic";
import {
  ytmAlbumToCoverItem,
  ytmArtistToCoverItem,
  ytmPlaylistToCoverItem,
  ytmSongToTrack,
} from "@/utils/format/ytmusic";
import type { SearchResult } from "./index";

const result = <T>(
  items: T[],
  total: number,
  offset: number,
  hasMore?: boolean,
): SearchResult<T> => ({
  items,
  total,
  hasMore: hasMore ?? offset + items.length < total,
});

/**
 * 搜索 YouTube Music 单曲
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @returns 单曲分页结果
 */
export const songs = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<Track>> => {
  const body = await ytmApi.search({
    keywords: keyword,
    type: "songs",
    page: Math.floor(offset / limit) + 1,
    limit,
  });
  const items = (body.songs ?? []).map(ytmSongToTrack);
  return result(items, body.total ?? items.length, offset, body.hasMore);
};

/**
 * 搜索 YouTube Music 专辑
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @returns 专辑分页结果
 */
export const albums = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await ytmApi.search({
    keywords: keyword,
    type: "albums",
    page: Math.floor(offset / limit) + 1,
    limit,
  });
  const items = (body.albums ?? []).map(ytmAlbumToCoverItem);
  return result(items, body.total ?? items.length, offset, body.hasMore);
};

/**
 * 搜索 YouTube Music 歌手
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @returns 歌手分页结果
 */
export const artists = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await ytmApi.search({
    keywords: keyword,
    type: "artists",
    page: Math.floor(offset / limit) + 1,
    limit,
  });
  const items = (body.artists ?? []).map(ytmArtistToCoverItem);
  return result(items, body.total ?? items.length, offset, body.hasMore);
};

/**
 * 搜索 YouTube Music 歌单
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @returns 歌单分页结果
 */
export const playlists = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await ytmApi.search({
    keywords: keyword,
    type: "playlists",
    page: Math.floor(offset / limit) + 1,
    limit,
  });
  const items = (body.playlists ?? []).map(ytmPlaylistToCoverItem);
  return result(items, body.total ?? items.length, offset, body.hasMore);
};
