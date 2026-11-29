import type { Playlist, Track } from "@shared/types/player";
import { ytmusic as ytmApi } from "@/apis/ytmusic";
import { ytmSongsToTracks } from "@/utils/format/ytmusic";

/**
 * 获取 YouTube Music 歌单详情与歌曲列表
 * @param id - 歌单 ID
 * @param fallbackName - 兜底名称
 * @returns 歌单元数据与 Track 列表
 */
export const fetchYTMusicPlaylist = async (
  id: string,
  fallbackName: string,
): Promise<{ playlist: Playlist; tracks: Track[] }> => {
  const body = await ytmApi.playlist({ id });
  if (body.code !== 200) throw new Error(body.message || `YTM 歌单请求失败: ${body.code}`);

  const tracks = ytmSongsToTracks(body.songs);

  return {
    playlist: {
      id: String(body.id ?? id),
      name: body.name || fallbackName,
      cover: body.cover || tracks[0]?.cover,
      description: body.description,
      owner: body.creator,
      trackCount: body.total ?? tracks.length,
    },
    tracks,
  };
};
