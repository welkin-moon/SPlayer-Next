import type {
  Album,
  Artist,
  AudioQuality,
  Playlist,
  QualityFileSizes,
  Track,
} from "@shared/types/player";
import type { UserSubcount } from "@/types/user";
import type { NeteaseSong } from "@shared/types/platform/netease";
import type { OnlineQualityLevel } from "@shared/types/plugin";

/** NCM mark 位标识中的脏标（1 << 20） */
const NETEASE_EXPLICIT_MARK = 1 << 20;

interface NeteaseError {
  code?: number;
  message?: string;
  msg?: string;
}

/**
 * 校验 NCM 接口响应
 * code !== 200 时抛 Error，message 取自 body.message / body.msg
 */
export const ensureOk = <T>(body: T): T => {
  const meta = body as NeteaseError | null | undefined;
  if (!meta || meta.code !== 200) {
    throw new Error(meta?.message ?? meta?.msg ?? "");
  }
  return body;
};

/**
 * 给封面 URL 拼尺寸
 * @param url - 封面原始 URL
 * @param size - 期望像素边长，默认 300
 */
export const withPicSize = (url: string | undefined, size = 300): string | undefined => {
  if (!url) return undefined;
  if (url.includes("?param=")) return url;
  return `${url}?param=${size}y${size}`;
};

/**
 * 提取 song 各音质档位的文件大小（字节）
 * @param song - 原始 song 对象
 * @returns 各档位文件大小映射，均未知时返回 undefined
 */
const extractQualitySizes = (song: NeteaseSong): QualityFileSizes | undefined => {
  const sizes: QualityFileSizes = {};
  if (song.l?.size && song.l.size > 0) sizes.lq = song.l.size;
  if (song.m?.size && song.m.size > 0) sizes.sq = song.m.size;
  if (song.h?.size && song.h.size > 0) sizes.hq = song.h.size;
  if (song.sq?.size && song.sq.size > 0) sizes.lossless = song.sq.size;
  if (song.hr?.size && song.hr.size > 0) sizes["hi-res"] = song.hr.size;
  return Object.keys(sizes).length > 0 ? sizes : undefined;
};

/** 目录音频元数据只包含码率与采样率，位深、声道留待真实音频解码确认。 */
const extractQualitySpecs = (
  song: NeteaseSong,
): Partial<Record<OnlineQualityLevel, AudioQuality>> | undefined => {
  const entries = [
    ["lq", song.l, "mp3"],
    ["sq", song.m, "mp3"],
    ["hq", song.h, "mp3"],
    ["lossless", song.sq, "flac"],
    ["hi-res", song.hr, "flac"],
  ] as const;
  const specs: Partial<Record<OnlineQualityLevel, AudioQuality>> = {};
  for (const [level, source, codec] of entries) {
    if (!source) continue;
    specs[level] = {
      sampleRate: source.sr ?? 0,
      bitRate: source.br ?? 0,
      bitsPerSample: 0,
      channels: 0,
      codec,
      level,
    };
  }
  return Object.keys(specs).length ? specs : undefined;
};

/**
 * 根据 song 对象选择最佳音质与对应文件大小
 * @param song - 原始 song 对象
 * @returns 最佳音质及文件大小
 */
const pickQuality = (
  song: NeteaseSong,
): { quality: AudioQuality; fileSize?: number } | undefined => {
  if (song.hr) {
    return {
      fileSize: song.hr.size > 0 ? song.hr.size : undefined,
      quality: {
        codec: "flac",
        sampleRate: Math.max(song.hr.sr ?? 0, 96000),
        bitsPerSample: 24,
        bitRate: song.hr.br,
        channels: 2,
      },
    };
  }
  if (song.sq) {
    return {
      fileSize: song.sq.size > 0 ? song.sq.size : undefined,
      quality: {
        codec: "flac",
        sampleRate: song.sq.sr,
        bitsPerSample: 16,
        bitRate: song.sq.br,
        channels: 2,
      },
    };
  }
  const mp3 = song.h ?? song.m ?? song.l;
  if (mp3) {
    return {
      fileSize: mp3.size > 0 ? mp3.size : undefined,
      quality: {
        codec: "mp3",
        sampleRate: mp3.sr,
        bitsPerSample: 16,
        bitRate: mp3.br,
        channels: 2,
      },
    };
  }
  return undefined;
};

/**
 * 解析碟片字段，接口可能返回 "01"、"CD2" 或 "1 碟片名称"
 * @param cd - 原始 cd 字段
 * @returns 碟号与碟片名称
 */
const parseDisc = (cd: string | undefined): Pick<Track, "disc" | "discTitle"> => {
  const match = cd?.trim().match(/^(?:cd|disc)?\s*(\d+)\s*(.*)$/i);
  if (!match) return {};
  return { disc: Number(match[1]) || undefined, discTitle: match[2] || undefined };
};

/**
 * 解析毫秒时间戳对应的发行年份
 * @param publishTime - 发行时间（Unix ms）
 * @returns 有效年份，缺失或无效时返回 undefined
 */
const parsePublishYear = (publishTime: number | undefined): number | undefined => {
  if (!publishTime || !Number.isFinite(publishTime)) return undefined;
  const year = new Date(publishTime).getFullYear();
  return year >= 1800 && year <= 9999 ? year : undefined;
};

/**
 * song → 应用层 Track
 * @param song - 原始 song 对象
 * @returns 统一 Track 对象
 */
export const songToTrack = (song: NeteaseSong): Track => {
  // 兼容旧字段
  const album = song.al ?? song.album;
  const ar = song.ar ?? song.artists ?? [];
  const aliasList = song.alia ?? song.alias;
  const cover = withPicSize(album?.picUrl);
  const coverOriginal = withPicSize(album?.picUrl, 1024);
  const comment = aliasList?.find((s) => s?.trim()) ?? undefined;
  const audio = pickQuality(song);
  const qualitySizes = extractQualitySizes(song);
  const qualitySpecs = extractQualitySpecs(song);
  const year = parsePublishYear(song.publishTime ?? album?.publishTime);
  const track = song.no && song.no > 0 ? song.no : undefined;
  return {
    id: String(song.id),
    source: "netease",
    title: song.name,
    comment,
    artists: ar
      .filter((artist) => artist.name?.trim())
      .map((artist) => ({ id: String(artist.id), name: artist.name.trim() })),
    album: album ? { id: String(album.id), name: album.name, cover, year } : undefined,
    ...parseDisc(song.cd),
    track,
    year,
    duration: song.dt ?? song.duration ?? 0,
    cover,
    coverOriginal,
    fileSize: audio?.fileSize,
    quality: audio?.quality,
    qualitySizes,
    qualitySpecs,
    fee: song.fee,
    explicit: song.mark != null && (song.mark & NETEASE_EXPLICIT_MARK) !== 0 ? true : undefined,
    cloud: song.pc != null ? true : undefined,
  };
};

/**
 *  songs 列表 → Track 列表，空/缺省安全
 * @param songs - 接口返回的 songs 数组
 */
export const songsToTracks = (songs: NeteaseSong[] | undefined | null): Track[] =>
  songs?.map(songToTrack) ?? [];

/**
 * 歌单条目 → 应用层 Playlist
 * 适用 `/user/playlist` 与 `/playlist/detail` 的 playlist 字段
 */
export const toPlaylist = (raw: any): Playlist => ({
  id: String(raw.id),
  name: raw.name,
  cover: withPicSize(raw.coverImgUrl),
  description: raw.description,
  trackCount: raw.trackCount,
  owner: raw.creator?.nickname,
});

/** 收藏专辑（/album/sublist 元素）→ 应用层 Album */
export const toAlbum = (raw: any): Album => ({
  id: String(raw.id),
  name: raw.name,
  cover: withPicSize(raw.picUrl),
  artist: raw.artists?.map((a: { name: string }) => a.name).join(" / ") ?? raw.artist?.name,
  trackCount: raw.size,
  year: raw.publishTime ? new Date(raw.publishTime).getFullYear() : undefined,
});

/** 收藏歌手（/artist/sublist 元素）→ 应用层 Artist */
export const toArtist = (raw: any): Artist => ({
  id: String(raw.id),
  name: raw.name,
  avatar: withPicSize(raw.img1v1Url ?? raw.picUrl),
  albumCount: raw.albumSize,
});

/** 订阅计数（/user/subcount）→ 应用层 UserSubcount */
export const toSubcount = (raw: any): UserSubcount => ({
  createdPlaylistCount: raw.createdPlaylistCount ?? 0,
  subPlaylistCount: raw.subPlaylistCount ?? 0,
  artistCount: raw.artistCount ?? 0,
});
