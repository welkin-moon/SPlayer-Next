import type { Album, Track } from "@shared/types/player";
import { ytmusic as ytmApi } from "@/apis/ytmusic";
import { ytmSongsToTracks } from "@/utils/format/ytmusic";

/**
 * 获取 YouTube Music 专辑详情与歌曲列表
 * @param id - 专辑 browseId
 * @param fallbackName - 兜底名称
 * @returns 专辑元数据与 Track 列表
 */
export const fetchYTMusicAlbum = async (
  id: string,
  fallbackName: string,
): Promise<{ album: Album; tracks: Track[]; description?: string }> => {
  const body = await ytmApi.album({ id });
  if (body.code !== 200) throw new Error(body.message || `YTM 专辑请求失败: ${body.code}`);

  const tracks = ytmSongsToTracks(body.songs);
  const first = tracks[0];
  const yearNum = body.publishTime ? parseInt(body.publishTime.slice(0, 4), 10) : undefined;

  return {
    album: {
      id: String(body.id ?? id),
      name: body.name || first?.album?.name || fallbackName,
      cover: body.cover || first?.cover,
      artist: body.artist || first?.artists.map((a) => a.name).join(" / "),
      trackCount: body.total ?? tracks.length,
      year: Number.isFinite(yearNum) ? yearNum : undefined,
    },
    description: body.description,
    tracks,
  };
};
