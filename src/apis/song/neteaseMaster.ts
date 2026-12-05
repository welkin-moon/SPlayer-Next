import type { Track } from "@shared/types/player";
import { netease as neteaseApi } from "@/apis/netease";

/** 每个列表仅用一次受控批量请求，不逐曲取址，也不触发任何下载。 */
const MASTER_PROBE_LIMIT = 50;

/**
 * 明确区分目录标签与正在播放的音频质量。
 * 仅在当前账号的 song/url 接口确实返回非试听的 jymaster 直链时，
 * 标记“母带可选”；上游不可用时不影响正常浏览/播放歌曲列表。
 */
export const withVerifiedNeteaseMaster = async (tracks: Track[]): Promise<Track[]> => {
  const ids = [
    ...new Set(
      tracks
        .filter((track) => track.source === "netease")
        .map((track) => track.id)
        .filter(Boolean),
    ),
  ].slice(0, MASTER_PROBE_LIMIT);
  if (ids.length === 0) return tracks;
  try {
    const body = await neteaseApi.song_url({ id: ids.join(","), level: "jymaster" });
    if (!Array.isArray(body?.data)) return tracks;
    const verified = new Set(
      body.data
        .filter(
          (audio) =>
            audio?.url &&
            audio.level === "jymaster" &&
            audio.freeTrialInfo == null &&
            audio.id != null,
        )
        .map((audio) => String(audio.id)),
    );
    if (verified.size === 0) return tracks;
    return tracks.map((track) =>
      track.source === "netease" && verified.has(track.id)
        ? { ...track, availableMaster: true }
        : track,
    );
  } catch {
    return tracks;
  }
};
