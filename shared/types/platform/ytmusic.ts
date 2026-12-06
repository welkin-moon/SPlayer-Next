import type { PlatformProfile } from "./index";

/** YouTube Music 接口归一化后供主进程与渲染层共用的数据结构 */

export interface YTMArtistRef {
  id?: string;
  name: string;
}

export interface YTMSong {
  /** YouTube videoId */
  id: string;
  name: string;
  artist: string;
  artists: YTMArtistRef[];
  album?: string;
  albumId?: string;
  cover?: string;
  coverOriginal?: string;
  /** 歌曲时长，单位为毫秒 */
  duration: number;
  /** 是否为 Explicit（脏标）版本 */
  explicit?: boolean;
}

export interface YTMAlbumItem {
  /** InnerTube browseId，如 MPREb_... */
  id: string;
  name: string;
  cover?: string;
  coverOriginal?: string;
  artist: string;
  artistId?: string;
  year?: string;
  trackCount?: number;
}

export interface YTMArtistItem {
  /** InnerTube channelId，如 UC... */
  id: string;
  name: string;
  cover?: string;
  coverOriginal?: string;
  subscribers?: string;
}

export interface YTMPlaylistItem {
  /** InnerTube playlistId 或 browseId（如 VLPL... / RDCLAK...） */
  id: string;
  name: string;
  cover?: string;
  coverOriginal?: string;
  creator: string;
  trackCount?: number;
}

export interface YTMSearchResponse {
  code: number;
  message?: string;
  total: number;
  hasMore: boolean;
  /** 搜索模块签发的下一页游标 */
  nextContinuation?: string;
  songs?: YTMSong[];
  albums?: YTMAlbumItem[];
  artists?: YTMArtistItem[];
  playlists?: YTMPlaylistItem[];
}

export interface YTMSongUrlData {
  url: string;
  itag?: number;
  mimeType: string;
  bitrate: number;
  contentLength?: number;
  audioSampleRate?: number;
  audioChannels?: number;
  codec: string;
  ext: string;
  expiresAt?: number;
  fallbacks?: string[];
  client: string;
}

/** 当前已解析音频表示的编码及比特率，比特率单位为 bps */
export type YTMPlaybackFormat = Pick<YTMSongUrlData, "itag" | "codec" | "bitrate">;

export interface YTMSongUrlResponse {
  code: number;
  message?: string;
  networkError?: boolean;
  streamLimit?: boolean;
  data?: YTMSongUrlData;
  playbackFormat?: YTMPlaybackFormat;
}

export interface YTMAlbumDetailResponse {
  code: number;
  message?: string;
  id?: string;
  name?: string;
  cover?: string;
  coverOriginal?: string;
  artist?: string;
  publishTime?: string;
  description?: string;
  total?: number;
  songs?: YTMSong[];
}

export interface YTMArtistDetailResponse {
  code: number;
  message?: string;
  artist?: YTMArtistItem & { intro?: string };
  songs?: YTMSong[];
  albums?: YTMAlbumItem[];
}

export interface YTMPlaylistDetailResponse {
  code: number;
  message?: string;
  id?: string;
  name?: string;
  description?: string;
  creator?: string;
  cover?: string;
  coverOriginal?: string;
  total?: number;
  truncated?: boolean;
  songs?: YTMSong[];
}

export interface YTMLyricResponse {
  code: number;
  message?: string;
  lrc?: string;
  synced?: boolean;
  source?: string;
}

export interface YTMUserDetailResponse {
  code: number;
  loggedIn: boolean;
  networkError?: boolean;
  message?: string;
  profile?: PlatformProfile;
}

/** 主进程与渲染层共用的 YouTube Music 强类型接口契约 */
export interface YTMusicApiMap {
  search: {
    params: {
      keywords: string;
      type?: "songs" | "albums" | "artists" | "playlists" | number;
      page?: number;
      limit?: number;
      continuation?: string;
    };
    response: YTMSearchResponse;
  };
  song_url: {
    params: {
      id: string;
      level?: string;
      preferContainer?: "m4a" | "auto";
      /** 查询已解析直链的格式，不重新取址 */
      playbackUrl?: string;
    };
    response: YTMSongUrlResponse;
  };
  album: {
    params: { id: string };
    response: YTMAlbumDetailResponse;
  };
  artist: {
    params: { id: string };
    response: YTMArtistDetailResponse;
  };
  playlist: {
    params: { id: string };
    response: YTMPlaylistDetailResponse;
  };
  lyric: {
    params: { id: string };
    response: YTMLyricResponse;
  };
  user_detail: {
    params: Record<string, never>;
    response: YTMUserDetailResponse;
  };
}

export type YTMusicApiName = keyof YTMusicApiMap;
