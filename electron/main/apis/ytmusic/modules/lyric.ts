import type { YTMLyricResponse } from "@shared/types/platform/ytmusic";
import { asArray, asRecord, extractBrowseSections, extractText } from "../core/parser";
import { requestInnerTube } from "../core/request";
import { getYTMusicSessionSnapshot } from "../core/session";
import type { YTMParams } from "../core/types";

const formatLrcTimestamp = (ms: number): string => {
  const safeMs = Math.floor(ms);
  const minutes = Math.floor(safeMs / 60_000);
  const seconds = Math.floor((safeMs % 60_000) / 1000);
  const centis = Math.floor((safeMs % 1000) / 10);
  return `[${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}]`;
};

/**
 * 严格解析歌词行起始时间，仅接受数字或数字字符串并拒绝布尔值、空串与负数
 * @param raw - 原始时间戳字段
 * @returns 合法非负毫秒数，无效返回 null
 */
const parseValidStartMs = (raw: unknown): number | null => {
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return null;
  return value;
};

/**
 * 从 InnerTube next 响应中提取歌词标签页的 browseId（如 MPLYt_...）
 * @param data - InnerTube next 原始响应
 * @returns 歌词 browseId，不存在时返回 null
 */
export const extractLyricsBrowseId = (data: unknown): string | null => {
  const root = asRecord(data);
  const tabbed = asRecord(
    asRecord(asRecord(root?.contents)?.singleColumnMusicWatchNextResultsRenderer)?.tabbedRenderer,
  );
  const tabs = asArray(asRecord(tabbed?.watchNextTabbedResultsRenderer)?.tabs);

  for (const tab of tabs) {
    const tabRenderer = asRecord(asRecord(tab)?.tabRenderer);
    const browseId = asRecord(asRecord(tabRenderer?.endpoint)?.browseEndpoint)?.browseId;
    if (typeof browseId === "string" && browseId.startsWith("MPLYt_")) {
      return browseId;
    }
  }
  return null;
};

/**
 * 从 InnerTube 歌词 browse 响应中提取逐行同步 LRC（全局优先）或纯文本歌词
 * @param data - InnerTube browse 原始响应
 * @returns 包含 lrc、synced 与 source 的歌词对象，无歌词返回 null
 */
export const parseLyricsBrowseResponse = (
  data: unknown,
): { lrc: string; synced: boolean; source?: string } | null => {
  const sections = extractBrowseSections(data);
  let plainFallback: { lrc: string; synced: false; source?: string } | null = null;

  for (const sec of sections) {
    const timed = asRecord(sec.timedLyricsRenderer);
    const timedData = asArray(
      asRecord(timed?.timedLyricsContent)?.timedLyricsData ?? timed?.timedLyricsData,
    );
    if (timedData.length > 0) {
      const lines: string[] = [];
      for (const item of timedData) {
        const rec = asRecord(item);
        const lineText = typeof rec?.lyricLine === "string" ? rec.lyricLine.trim() : "";
        const startMs = parseValidStartMs(asRecord(rec?.cueRange)?.startTimeMilliseconds);
        if (lineText && startMs !== null) {
          lines.push(`${formatLrcTimestamp(startMs)}${lineText}`);
        }
      }
      if (lines.length > 0) {
        const source = extractText(timed?.footer) || undefined;
        return { lrc: lines.join("\n"), synced: true, source };
      }
    }

    if (!plainFallback) {
      const descShelf = asRecord(sec.musicDescriptionShelfRenderer);
      if (descShelf) {
        const text = extractText(descShelf.description);
        if (text) {
          const source = extractText(descShelf.footer) || undefined;
          plainFallback = { lrc: text, synced: false, source };
        }
      }
    }
  }

  return plainFallback;
};

/**
 * 获取 YouTube Music 歌曲歌词（绑定会话快照执行 next -> browse）
 * @param params - 包含 id（videoId）
 * @returns 歌词响应对象
 */
export const lyric = async (params: YTMParams): Promise<YTMLyricResponse> => {
  const videoId = String(params.id ?? "").trim();
  if (!videoId) return { code: 400, message: "missing videoId" };

  const snapshot = getYTMusicSessionSnapshot();
  const nextData = await requestInnerTube(
    "next",
    { videoId, isAudioOnly: true },
    { clientId: "WEB_REMIX", cookies: snapshot.cookies },
  );
  const browseId = extractLyricsBrowseId(nextData);
  if (!browseId) {
    return { code: 200, lrc: "" };
  }

  const browseData = await requestInnerTube(
    "browse",
    { browseId },
    { clientId: "WEB_REMIX", cookies: snapshot.cookies },
  );
  const parsed = parseLyricsBrowseResponse(browseData);
  if (!parsed) {
    return { code: 200, lrc: "" };
  }

  return {
    code: 200,
    lrc: parsed.lrc,
    synced: parsed.synced,
    source: parsed.source,
  };
};
