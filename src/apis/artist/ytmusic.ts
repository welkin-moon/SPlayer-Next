import type { ArtistProfile } from "@/types/artist";
import { ytmusic as ytmApi } from "@/apis/ytmusic";
import { ytmAlbumToCoverItem, ytmSongsToTracks } from "@/utils/format/ytmusic";

/**
 * 获取 YouTube Music 歌手详情、热门单曲与专辑
 * @param id - 歌手 channelId
 * @param fallbackName - 兜底名称
 * @returns 歌手资料 profile
 */
export const fetchYTMusicArtist = async (
  id: string,
  fallbackName: string,
): Promise<ArtistProfile> => {
  const body = await ytmApi.artist({ id });
  if (body.code !== 200) throw new Error(body.message || `YTM 歌手请求失败: ${body.code}`);

  const tracks = ytmSongsToTracks(body.songs);
  const albums = (body.albums ?? []).map(ytmAlbumToCoverItem);
  const artistId = String(body.artist?.id ?? id);

  return {
    id: artistId,
    name: body.artist?.name || fallbackName,
    avatar: body.artist?.cover,
    source: "ytmusic",
    tracks,
    albums,
    trackCount: tracks.length,
    albumCount: albums.length,
  };
};
