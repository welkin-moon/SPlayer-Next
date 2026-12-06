import type {
  QMSong,
  QMAlbumItem,
  QMArtistItem,
  QMPlaylistItem,
} from "@shared/types/platform/qqmusic";
import type { AudioQuality, QualityFileSizes, Track, TrackFee } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";

export const qqAlbumCover = (mid: string, size = 300): string =>
  `https://y.gtimg.cn/music/photo_new/T002R${size}x${size}M000${mid}.jpg`;

export const qqArtistCover = (mid: string, size = 300): string =>
  `https://y.gtimg.cn/music/photo_new/T001R${size}x${size}M000${mid}.jpg`;

/**
 * 将 QM 付费标识转换为应用层等级
 * @param song - QM 歌曲
 * @returns 付费等级
 */
const qqTrackFee = (song: QMSong): TrackFee => {
  if (song.pay?.payalbum === 1) return 4;
  if (song.pay?.payplay === 1) return 1;
  return 0;
};

/**
 * 根据 QM 搜索结果选择最高可用音质
 * @param song - QM 歌曲
 * @returns 音质和对应文件大小
 */
const qqTrackQuality = (song: QMSong): { quality: AudioQuality; fileSize: number } | undefined => {
  const create = (
    codec: string,
    fileSize: number,
    bitRate: number,
    level: NonNullable<AudioQuality["level"]>,
    bitsPerSample = 0,
    sampleRate = 0,
  ) => ({
    fileSize,
    quality: {
      codec,
      sampleRate,
      channels: 0,
      bitsPerSample,
      bitRate,
      level,
    },
  });
  if (song.sizeHiRes) {
    return create(
      "flac",
      song.sizeHiRes,
      0,
      "hi-res",
      song.hiResBitDepth || 0,
      song.hiResSampleRate || 0,
    );
  }
  if (song.sizeFlac) return create("flac", song.sizeFlac, 0, "lossless");
  if (song.sizeApe) return create("ape", song.sizeApe, 0, "lossless");
  if (song.size320) return create("mp3", song.size320, 320000, "hq");
  if (song.sizeOgg) return create("ogg", song.sizeOgg, 0, "sq");
  if (song.size128) return create("mp3", song.size128, 128000, "lq");
  return undefined;
};

/**
 * 提取 QM 歌曲各音质档位的文件大小（字节）
 * @param song - QM 歌曲
 * @returns 各档位文件大小映射，均未知时返回 undefined
 */
const extractQQQualitySizes = (song: QMSong): QualityFileSizes | undefined => {
  const sizes: QualityFileSizes = {};
  if (song.size128 && song.size128 > 0) sizes.lq = song.size128;
  if (song.sizeOgg && song.sizeOgg > 0) sizes.sq = song.sizeOgg;
  if (song.size320 && song.size320 > 0) sizes.hq = song.size320;
  const losslessSize = song.sizeFlac || song.sizeApe;
  if (losslessSize && losslessSize > 0) sizes.lossless = losslessSize;
  if (song.sizeHiRes && song.sizeHiRes > 0) sizes["hi-res"] = song.sizeHiRes;
  return Object.keys(sizes).length > 0 ? sizes : undefined;
};

/**
 * 将 QQ 目录歌曲转换为曲目，保留平台声明的档位与已知规格
 * @param song - QQ 目录歌曲
 * @returns 曲目及目录音质信息
 */
export const qqSongToTrack = (song: QMSong): Track => {
  const cover = song.cover || (song.albumMid ? qqAlbumCover(song.albumMid) : undefined);
  const audio = qqTrackQuality(song);
  return {
    id: song.mid || song.id,
    extId: song.mid && song.id !== song.mid ? song.id : undefined,
    mediaId: song.mediaMid || undefined,
    source: "qqmusic",
    title: song.name,
    artists: song.artists?.length
      ? song.artists.map((artist) => ({ id: artist.mid, name: artist.name ?? "" }))
      : song.artist
        ? [{ name: song.artist }]
        : [],
    album: song.album ? { id: song.albumMid, name: song.album, cover, year: song.year } : undefined,
    disc: song.disc,
    track: song.track,
    year: song.year,
    duration: song.duration ?? 0,
    quality: audio?.quality,
    qualitySizes: extractQQQualitySizes(song),
    ...(audio?.quality.level === "hi-res" ? { qualitySpecs: { "hi-res": audio.quality } } : {}),
    fileSize: audio?.fileSize,
    fee: qqTrackFee(song),
    explicit: song.explicit || undefined,
    cover,
    coverOriginal:
      song.coverOriginal || (song.albumMid ? qqAlbumCover(song.albumMid, 800) : undefined),
  };
};

export const qqSongsToTracks = (songs: QMSong[] | undefined): Track[] =>
  songs?.map(qqSongToTrack) ?? [];

export const qqAlbumToCoverItem = (album: QMAlbumItem): CoverItem => ({
  id: album.id,
  title: album.name,
  cover: album.cover,
  subtitle: album.artist ?? "",
  trackCount: album.trackCount ?? 0,
});

export const qqArtistToCoverItem = (artist: QMArtistItem): CoverItem => ({
  id: artist.id,
  title: artist.name,
  cover: artist.cover,
  subtitle: "",
  trackCount: artist.albumCount ?? 0,
});

export const qqPlaylistToCoverItem = (playlist: QMPlaylistItem): CoverItem => ({
  id: playlist.id,
  title: playlist.name,
  cover: playlist.cover,
  subtitle: playlist.creator ?? "",
  trackCount: playlist.trackCount ?? 0,
});
