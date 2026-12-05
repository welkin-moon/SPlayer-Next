import type { Track } from "@shared/types/player";

export const coverNamePattern = /^[a-z0-9_-]{1,128}\.(?:jpg|jpeg|png|webp)$/i;

/**
 * 将可信的公开图床和本地缓存封面转换为浏览器地址
 * @param value - 曲目或歌单的封面
 * @returns 浏览器可用的地址
 */
export const lanCover = (value: string | undefined): string | undefined => {
  if (!value) return undefined;
  const name = /^cache:\/\/covers\/([^?]+)(?:\?.*)?$/.exec(value)?.[1];
  if (name && coverNamePattern.test(name)) return "/lan-api/cover/" + name;

  const url = URL.parse(value);
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    !/(?:^|\.)(?:music\.126\.net|gtimg\.cn|kugou\.com|kgimg\.com|ytimg\.com|googleusercontent\.com)$/i.test(
      url.hostname,
    )
  )
    return undefined;
  url.protocol = "https:";
  const dimensions = url.searchParams.get("param");
  url.search = dimensions && /^\d{1,4}y\d{1,4}$/.test(dimensions) ? "?param=" + dimensions : "";
  url.hash = "";
  return url.href;
};

/**
 * 从桌面曲目提取可传给浏览器的目录字段
 * @param track - 主进程或桌面播放器返回的曲目
 * @returns 轻量曲目展示信息
 */
export const lanTrack = (track: Track): Track => ({
  id: track.id,
  extId: track.extId,
  mediaId: track.mediaId,
  source: track.source,
  title: track.title,
  comment: track.comment,
  artists: track.artists.map(({ id, name, avatar }) => ({ id, name, avatar: lanCover(avatar) })),
  album: track.album && {
    id: track.album.id,
    name: track.album.name,
    cover: lanCover(track.album.cover),
    artist: track.album.artist,
  },
  disc: track.disc,
  discTitle: track.discTitle,
  track: track.track,
  duration: track.duration,
  cover: lanCover(track.cover),
  fileSize: track.fileSize,
  quality: track.quality,
  fee: track.fee,
  explicit: track.explicit,
  favorite: track.favorite,
});
