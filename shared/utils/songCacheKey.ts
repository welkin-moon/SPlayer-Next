import type { Track } from "@shared/types/player";
import { normalizeYTMusicQuality } from "./ytmusicTrack";
import { isPlatform } from "@shared/types/platform";
import type { OnlineQualityLevel } from "@shared/types/plugin";

/**
 * 派生歌曲播放缓存键
 * 在线平台将音质档位并入键，避免不同音质的同一首歌互相覆盖
 * @param track - 目标曲目
 * @param qualityLevel - 音质档位
 * @param verified - 该档位由取址结果证实，使用独立键空间隔离历史缓存
 * @returns 缓存键；不参与歌曲缓存的来源返回 null
 */
export const buildSongCacheKey = (
  track: Track,
  qualityLevel: OnlineQualityLevel,
  verified = false,
): string | null => {
  if (track.source === "streaming" && track.serverId && track.originalId) {
    return `s:${track.serverId}:${track.originalId}:${track.serverRevision ? `r${track.serverRevision}` : ""}`;
  }
  const prefix = verified ? "verified:o" : "o";
  if (track.source === "kugou" && track.id) {
    return `${prefix}:kugou:${track.id}:${track.extId ?? ""}:${qualityLevel}`;
  }
  if (isPlatform(track.source) && track.id) {
    const level = track.source === "ytmusic" ? normalizeYTMusicQuality(qualityLevel) : qualityLevel;
    return `${prefix}:${track.source}:${track.id}:${level}`;
  }
  return null;
};
