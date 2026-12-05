import type { Track } from "@shared/types/player";
import type { YTMSong } from "@shared/types/platform/ytmusic";

/**
 * 将全局音质偏好映射成 YouTube Music 的三档有损音质
 * @param level - 用户选择的档位
 * @returns 此音源实际支持的偏好
 */
export const normalizeYTMusicQuality = (level: unknown): "lq" | "sq" | "hq" =>
  level === "lq" || level === "sq" ? level : "hq";

/**
 * 将 YouTube Music 歌曲转换为主进程与渲染层共用的统一 Track 对象
 * @param song - YouTube Music 归一化歌曲对象
 * @returns 统一 Track 实例
 */
export const ytmSongToTrack = (song: YTMSong): Track => {
  const artists = song.artists.length
    ? song.artists.map((artist) => ({
        id: artist.id || undefined,
        name: artist.name,
      }))
    : song.artist
      ? [{ name: song.artist }]
      : [];

  return {
    id: song.id,
    source: "ytmusic",
    title: song.name,
    artists,
    album:
      song.album || song.albumId
        ? {
            id: song.albumId,
            name: song.album ?? "",
            cover: song.cover,
          }
        : undefined,
    duration: song.duration ?? 0,
    explicit: song.explicit || undefined,
    cover: song.cover,
    coverOriginal: song.coverOriginal,
  };
};
