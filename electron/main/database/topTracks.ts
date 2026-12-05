import type { Track } from "@shared/types/player";
import type { TopTrack } from "@shared/types/stats";

/** 分来源统计后的行；只读取播放历史，不修改历史记录。 */
export interface TopTrackHistoryRow {
  track_json: string;
  plays: number;
  last_played: number;
}

type Group = {
  key: string;
  duration: number | undefined;
  count: number;
  recent: number;
  best: Track | null;
  priority: number;
};

const normalize = (value: string): string =>
  value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/g, " ").trim();

const identity = (track: Track): string => {
  const title = normalize(track.title ?? "");
  const artists = (track.artists ?? [])
    .map((artist) => normalize(artist.name ?? ""))
    .filter(Boolean)
    .sort()
    .join("|");
  return title && artists ? title + "||" + artists : track.source + ":" + track.id;
};

const choosePriority = (track: Track, localExists: (path: string) => boolean): number => {
  if (track.source === "plugin") return Number.POSITIVE_INFINITY;
  if (track.source === "local") {
    const file = track.cueAudioPath ?? track.path;
    return file && localExists(file) ? 0 : Number.POSITIVE_INFINITY;
  }
  switch (track.source) {
    case "netease":
      return 1;
    case "qqmusic":
      return 2;
    case "kugou":
      return 3;
    case "ytmusic":
      return 4;
    default:
      return 5;
  }
};

/** 合并同名同歌手、时长相差不超过两秒的跨来源播放记录；插件历史只计次数，不作为播放入口。 */
export const mergeTopTracks = (
  rows: readonly TopTrackHistoryRow[],
  limit: number,
  localExists: (path: string) => boolean,
): TopTrack[] => {
  if (limit <= 0) return [];
  const groups: Group[] = [];
  for (const row of rows) {
    let track: Track;
    try {
      track = JSON.parse(row.track_json) as Track;
    } catch {
      continue;
    }
    const key = identity(track);
    if (!key) continue;
    const duration =
      typeof track.duration === "number" && Number.isFinite(track.duration) && track.duration > 0
        ? track.duration
        : undefined;
    const group = groups.find(
      (item) =>
        item.key === key &&
        (duration === undefined || item.duration === undefined
          ? duration === item.duration
          : Math.abs(duration - item.duration) <= 2000),
    );
    const score = choosePriority(track, localExists);
    if (group) {
      group.count += row.plays;
      group.recent = Math.max(group.recent, row.last_played);
      if (score < group.priority) {
        group.best = track;
        group.priority = score;
      }
    } else {
      groups.push({
        key,
        duration,
        count: row.plays,
        recent: row.last_played,
        best: Number.isFinite(score) ? track : null,
        priority: score,
      });
    }
  }
  return groups
    .filter((group) => group.best !== null)
    .sort((a, b) => b.count - a.count || b.recent - a.recent)
    .slice(0, limit)
    .map((group) => ({ track: group.best!, playCount: group.count }));
};
