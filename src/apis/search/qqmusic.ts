import type {
  QMAlbumItem,
  QMArtistItem,
  QMPlaylistItem,
  QMSong,
} from "@shared/types/platform/qqmusic";
import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import { qqmusic as qmApi } from "@/apis/qqmusic";
import {
  qqAlbumToCoverItem,
  qqArtistToCoverItem,
  qqPlaylistToCoverItem,
  qqSongToTrack,
} from "@/utils/format/qqmusic";
import type { SearchPageOptions, SearchResult } from "./index";

/**
 * 用服务端页宽与总数判定是否还有下一页
 * @param items - 本页展示条目
 * @param total - 服务端总数
 * @param page - 请求页码
 * @param limit - 实际请求页宽
 * @returns 分页结果
 */
const result = <T>(items: T[], total: number, page: number, limit: number): SearchResult<T> => ({
  items,
  total,
  hasMore: items.length > 0 && page * limit < total,
});

/**
 * 搜索单曲
 * @param keyword - 关键词
 * @param offset - 旧调用方的偏移量
 * @param limit - 每页条数
 * @param options - 显式页码
 * @returns 单曲分页结果
 */
export const songs = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<Track>> => {
  const page = options?.page ?? Math.floor(offset / limit) + 1;
  const body = await qmApi.search<{ total?: number; songs?: QMSong[] }>({
    keywords: keyword,
    type: 0,
    page,
    limit,
  });
  const items = (body.songs ?? []).map(qqSongToTrack);
  return result(items, body.total ?? items.length, page, limit);
};

/**
 * 搜索专辑
 * @param keyword - 关键词
 * @param offset - 旧调用方的偏移量
 * @param limit - 每页条数
 * @param options - 显式页码
 * @returns 专辑分页结果
 */
export const albums = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  const page = options?.page ?? Math.floor(offset / limit) + 1;
  const body = await qmApi.search<{ total?: number; albums?: QMAlbumItem[] }>({
    keywords: keyword,
    type: 8,
    page,
    limit,
  });
  const items = (body.albums ?? []).map(qqAlbumToCoverItem);
  return result(items, body.total ?? items.length, page, limit);
};

/**
 * 搜索歌手
 * @param keyword - 关键词
 * @param offset - 旧调用方的偏移量
 * @param limit - 每页条数
 * @param options - 显式页码
 * @returns 歌手分页结果
 */
export const artists = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  // QM 歌手搜索的 n 超过 30 时会直接返回空结果，需要按接口上限换算分页。
  const requestLimit = Math.min(limit, 30);
  const page = options?.page ?? Math.floor(offset / requestLimit) + 1;
  const body = await qmApi.search<{ total?: number; artists?: QMArtistItem[] }>({
    keywords: keyword,
    type: 9,
    page,
    limit: requestLimit,
  });
  const items = (body.artists ?? []).map(qqArtistToCoverItem);
  return result(items, body.total ?? items.length, page, requestLimit);
};

/**
 * 搜索歌单
 * @param keyword - 关键词
 * @param offset - 旧调用方的偏移量
 * @param limit - 每页条数
 * @param options - 显式页码
 * @returns 歌单分页结果
 */
export const playlists = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  const page = options?.page ?? Math.floor(offset / limit) + 1;
  const body = await qmApi.search<{ total?: number; playlists?: QMPlaylistItem[] }>({
    keywords: keyword,
    type: 2,
    page,
    limit,
  });
  const items = (body.playlists ?? []).map(qqPlaylistToCoverItem);
  return result(items, body.total ?? items.length, page, limit);
};
