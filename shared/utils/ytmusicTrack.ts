import type { Track } from "@shared/types/player";
import type { YTMSong } from "@shared/types/platform/ytmusic";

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
