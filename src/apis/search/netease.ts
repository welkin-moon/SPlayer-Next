import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import type { NeteaseSong } from "@shared/types/platform/netease";
import { netease as neteaseApi } from "@/apis/netease";
import { songsToTracks, withPicSize } from "@/utils/format/netease";
import { withVerifiedNeteaseMaster } from "@/apis/song/neteaseMaster";
import type { SearchResult } from "./index";

interface NeteaseAlbum {
  id: number;
  name: string;
  picUrl: string;
  artists: { id: number; name: string }[];
  size: number;
}
interface NeteaseArtist {
  id: number;
  name: string;
  picUrl?: string;
  img1v1Url?: string;
  albumSize?: number;
}
interface NeteasePlaylist {
  id: number;
  name: string;
  coverImgUrl: string;
  creator?: { nickname: string };
  trackCount: number;
}

interface CloudSearchBody {
  code?: number;
  result?: {
    songs?: NeteaseSong[];
    albums?: NeteaseAlbum[];
    artists?: NeteaseArtist[];
    playlists?: NeteasePlaylist[];
    songCount?: number;
    albumCount?: number;
    artistCount?: number;
    playlistCount?: number;
  };
}

/** cloudsearch type 编码 */
const TYPE = { songs: 1, albums: 10, artists: 100, playlists: 1000 } as const;

/**
 * 请求云搜索并校验业务状态
 * @param type - 搜索分类
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 每页条数
 * @returns 云搜索业务响应
 */
const call = async (
  type: keyof typeof TYPE,
  keyword: string,
  offset: number,
  limit: number,
): Promise<CloudSearchBody> => {
  const body = await neteaseApi.cloudsearch<CloudSearchBody>({
    keywords: keyword,
    type: TYPE[type],
    offset,
    limit,
  });
  if (body?.code !== 200) {
    throw new Error(
      body?.code == null ? "NCM search: invalid response" : `NCM search: code ${body.code}`,
    );
  }
  return body;
};

const albumToCover = (album: NeteaseAlbum): CoverItem => ({
  id: String(album.id),
  title: album.name,
  cover: withPicSize(album.picUrl),
  subtitle: (album.artists ?? []).map((artist) => artist.name).join(" / "),
  trackCount: album.size ?? 0,
});

const artistToCover = (artist: NeteaseArtist): CoverItem => ({
  id: String(artist.id),
  title: artist.name,
  cover: withPicSize(artist.img1v1Url ?? artist.picUrl),
  subtitle: "",
  trackCount: artist.albumSize ?? 0,
});

const playlistToCover = (playlist: NeteasePlaylist): CoverItem => ({
  id: String(playlist.id),
  title: playlist.name,
  cover: withPicSize(playlist.coverImgUrl),
  subtitle: playlist.creator?.nickname ?? "",
  trackCount: playlist.trackCount ?? 0,
});

/**
 * 搜索单曲并按服务端消耗条数推进偏移
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 每页条数
 * @param deferMasterProbe - 是否在展示目录结果后再验证母带
 * @returns 单曲分页结果
 */
export const songs = async (
  keyword: string,
  offset: number,
  limit: number,
  deferMasterProbe = false,
): Promise<SearchResult<Track>> => {
  const body = await call("songs", keyword, offset, limit);
  const songs = body.result?.songs ?? [];
  const items = songsToTracks(songs);
  const total = body.result?.songCount ?? items.length;
  const nextOffset = offset + songs.length;
  const result = { items, total, hasMore: nextOffset > offset && nextOffset < total, nextOffset };
  if (!items.length) return result;
  if (deferMasterProbe) return { ...result, enrichTracks: () => withVerifiedNeteaseMaster(items) };
  return { ...result, items: await withVerifiedNeteaseMaster(items) };
};

/**
 * 搜索专辑并按服务端消耗条数推进偏移
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 每页条数
 * @returns 专辑分页结果
 */
export const albums = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await call("albums", keyword, offset, limit);
  const items = (body?.result?.albums ?? []).map(albumToCover);
  const total = body?.result?.albumCount ?? items.length;
  const nextOffset = offset + items.length;
  return { items, total, hasMore: nextOffset > offset && nextOffset < total, nextOffset };
};

/**
 * 搜索歌手并按服务端消耗条数推进偏移
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 每页条数
 * @returns 歌手分页结果
 */
export const artists = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await call("artists", keyword, offset, limit);
  const items = (body?.result?.artists ?? []).map(artistToCover);
  const total = body?.result?.artistCount ?? items.length;
  const nextOffset = offset + items.length;
  return { items, total, hasMore: nextOffset > offset && nextOffset < total, nextOffset };
};

/**
 * 搜索歌单并按服务端消耗条数推进偏移
 * @param keyword - 关键词
 * @param offset - 服务端偏移量
 * @param limit - 每页条数
 * @returns 歌单分页结果
 */
export const playlists = async (
  keyword: string,
  offset: number,
  limit: number,
): Promise<SearchResult<CoverItem>> => {
  const body = await call("playlists", keyword, offset, limit);
  const items = (body?.result?.playlists ?? []).map(playlistToCover);
  const total = body?.result?.playlistCount ?? items.length;
  const nextOffset = offset + items.length;
  return { items, total, hasMore: nextOffset > offset && nextOffset < total, nextOffset };
};
