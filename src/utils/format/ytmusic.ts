import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import type {
  YTMAlbumItem,
  YTMArtistItem,
  YTMPlaylistItem,
  YTMSong,
} from "@shared/types/platform/ytmusic";
import { ytmSongToTrack } from "@shared/utils/ytmusicTrack";

export { ytmSongToTrack };

/**
 * 将 YouTube Music 歌曲列表批量转换为统一 Track 列表
 * @param songs - YouTube Music 歌曲数组
 * @returns Track 数组
 */
export const ytmSongsToTracks = (songs: YTMSong[] | undefined): Track[] =>
  songs?.map(ytmSongToTrack) ?? [];

/**
 * 将 YouTube Music 专辑转换为 CoverItem
 * @param album - YouTube Music 专辑
 * @returns CoverItem
 */
export const ytmAlbumToCoverItem = (album: YTMAlbumItem): CoverItem => ({
  id: album.id,
  title: album.name,
  cover: album.cover,
  subtitle: [album.artist, album.year].filter(Boolean).join(" · "),
  trackCount: album.trackCount ?? 0,
});

/**
 * 将 YouTube Music 歌手转换为 CoverItem
 * @param artist - YouTube Music 歌手
 * @returns CoverItem
 */
export const ytmArtistToCoverItem = (artist: YTMArtistItem): CoverItem => ({
  id: artist.id,
  title: artist.name,
  cover: artist.cover,
  subtitle: artist.subscribers ?? "",
  trackCount: 0,
});

/**
 * 将 YouTube Music 歌单转换为 CoverItem
 * @param playlist - YouTube Music 歌单
 * @returns CoverItem
 */
export const ytmPlaylistToCoverItem = (playlist: YTMPlaylistItem): CoverItem => ({
  id: playlist.id,
  title: playlist.name,
  cover: playlist.cover,
  subtitle: playlist.creator ?? "",
  trackCount: playlist.trackCount ?? 0,
});
