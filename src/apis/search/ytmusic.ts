import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import { ytmusic as ytmApi } from "@/apis/ytmusic";
import {
  ytmAlbumToCoverItem,
  ytmArtistToCoverItem,
  ytmPlaylistToCoverItem,
  ytmSongToTrack,
} from "@/utils/format/ytmusic";
import type { SearchPageOptions, SearchResult } from "./index";

/**
 * 搜索各分类并传递主进程签发的续页游标
 * @param keyword - 关键词
 * @param offset - 旧调用方的偏移量
 * @param limit - 每页条数
 * @param type - 搜索分类
 * @param options - 页码与续页游标
 * @returns 主进程搜索响应
 */
const search = async (
  keyword: string,
  offset: number,
  limit: number,
  type: "songs" | "albums" | "artists" | "playlists",
  options?: SearchPageOptions,
) => {
  const body = await ytmApi.search({
    keywords: keyword,
    type,
    page: options?.page ?? Math.floor(offset / limit) + 1,
    limit,
    continuation: options?.continuation,
  });
  if (body.code !== 200)
    throw new YTMusicSearchError(body.message ?? `YTMusic search: code ${body.code}`, body.code);
  return body;
};

/** 搜索游标失效后，搜索页可从该来源的首批结果重新开始 */
export class YTMusicSearchError extends Error {
  /** 记录主进程业务码以区分游标失效与可重试的传输故障 */
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

/**
 * 搜索 YouTube Music 单曲
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @param options - 页码与续页游标
 * @returns 单曲分页结果
 */
export const songs = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<Track>> => {
  const { songs, total, hasMore, nextContinuation } = await search(
    keyword,
    offset,
    limit,
    "songs",
    options,
  );
  return { items: (songs ?? []).map(ytmSongToTrack), total, hasMore, nextContinuation };
};

/**
 * 搜索 YouTube Music 专辑
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @param options - 页码与续页游标
 * @returns 专辑分页结果
 */
export const albums = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  const { albums, total, hasMore, nextContinuation } = await search(
    keyword,
    offset,
    limit,
    "albums",
    options,
  );
  return { items: (albums ?? []).map(ytmAlbumToCoverItem), total, hasMore, nextContinuation };
};

/**
 * 搜索 YouTube Music 歌手
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @param options - 页码与续页游标
 * @returns 歌手分页结果
 */
export const artists = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  const { artists, total, hasMore, nextContinuation } = await search(
    keyword,
    offset,
    limit,
    "artists",
    options,
  );
  return { items: (artists ?? []).map(ytmArtistToCoverItem), total, hasMore, nextContinuation };
};

/**
 * 搜索 YouTube Music 歌单
 * @param keyword - 搜索关键词
 * @param offset - 偏移量
 * @param limit - 每页条数
 * @param options - 页码与续页游标
 * @returns 歌单分页结果
 */
export const playlists = async (
  keyword: string,
  offset: number,
  limit: number,
  options?: SearchPageOptions,
): Promise<SearchResult<CoverItem>> => {
  const { playlists, total, hasMore, nextContinuation } = await search(
    keyword,
    offset,
    limit,
    "playlists",
    options,
  );
  return { items: (playlists ?? []).map(ytmPlaylistToCoverItem), total, hasMore, nextContinuation };
};
