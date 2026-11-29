/**
 * YouTube Music 歌词匹配
 *
 * - getByPlatformId(videoId) 按 videoId 直取歌词
 * - getByQuery(track)        按元数据搜索候选并仅在拿到非空歌词后缓存匹配 ID
 */

import { callYTMusic } from "@main/apis/ytmusic";
import type { YTMSong } from "@shared/types/platform/ytmusic";
import { withLyricCache } from "@main/database/lyricCache";
import { buildFingerprint, getMatchedId, setMatchedId } from "@main/database/lyricMatchCache";
import { coreLog } from "@main/utils/logger";
import type { LyricMatchResult } from "@shared/types/lyrics";
import type { Track } from "@shared/types/player";
import { buildLyricSearchKeyword, pickBestCandidate, type LyricCandidate } from "./utils";

interface YTMLyricResponse {
  code: number;
  lrc?: string;
  synced?: boolean;
  source?: string;
  message?: string;
}

interface YTMSearchResponse {
  code: number;
  total: number;
  songs?: YTMSong[];
}

/**
 * 按 videoId 请求并缓存 YouTube Music 歌词
 * @param videoId - YouTube videoId
 * @returns 歌词匹配结果，无歌词返回 null
 */
const fetchLyric = async (videoId: string): Promise<LyricMatchResult | null> => {
  return withLyricCache("ytmusic", videoId, async () => {
    try {
      const body = await callYTMusic<YTMLyricResponse>("lyric", { id: videoId });
      if (body.code !== 200) {
        coreLog.warn(
          `[lyric:ytmusic] fetchLyric(${videoId}) code=${body.code}: ${body.message ?? "no message"}`,
        );
        return null;
      }

      const content = body.lrc?.trim();
      if (!content) return null;

      return {
        platform: "ytmusic",
        format: "lrc",
        content,
      };
    } catch (err) {
      coreLog.warn(`[lyric:ytmusic] fetchLyric(${videoId}) failed:`, err);
      return null;
    }
  });
};

/**
 * 按 YouTube Music videoId 直取歌词
 * @param videoId - 歌曲 videoId
 * @returns 歌词匹配结果
 */
export const getByPlatformId = (videoId: string): Promise<LyricMatchResult | null> =>
  fetchLyric(videoId);

/**
 * 搜索歌词候选
 * @param keyword - 搜索关键词
 * @returns 归一化后的候选列表
 */
export const searchCandidates = async (
  keyword: string,
): Promise<LyricCandidate<{ id: string }>[]> => {
  const body = await callYTMusic<YTMSearchResponse>("search", {
    keywords: keyword,
    type: "songs",
    limit: 20,
  });
  if (body.code !== 200) throw new Error(`search code=${body.code}`);
  return (body.songs ?? []).map((song) => ({
    name: song.name,
    artist: song.artist,
    album: song.album ?? "",
    duration: song.duration,
    extra: { id: song.id },
  }));
};

/**
 * 按 Track 元数据模糊搜索 YouTube Music 歌词，仅在命中非空歌词后持久化匹配 ID
 * @param track - 曲目元数据
 * @returns 歌词匹配结果
 */
export const getByQuery = async (track: Track): Promise<LyricMatchResult | null> => {
  const fingerprint = buildFingerprint(track);
  const cached = getMatchedId(fingerprint, "ytmusic");
  if (cached) {
    return fetchLyric(cached.platformId);
  }

  const keyword = buildLyricSearchKeyword(track);
  if (!keyword) return null;

  let candidates: LyricCandidate<{ id: string }>[];
  try {
    candidates = await searchCandidates(keyword);
  } catch (err) {
    coreLog.warn(`[lyric:ytmusic] search("${keyword}") failed:`, err);
    return null;
  }

  const remaining = [...candidates];
  let attempts = 0;
  while (remaining.length > 0 && attempts < 3) {
    const best = pickBestCandidate(remaining, track);
    if (!best) break;
    attempts++;
    const idx = remaining.indexOf(best);
    if (idx >= 0) remaining.splice(idx, 1);

    const lyric = await fetchLyric(best.extra.id);
    if (lyric) {
      coreLog.info(
        `[lyric:ytmusic] fuzzy "${keyword}" → ${candidates.length} hits, matched=${best.name}`,
      );
      setMatchedId(fingerprint, "ytmusic", best.extra.id);
      return lyric;
    }
  }

  return null;
};
