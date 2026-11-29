import type { YTMSearchResponse } from "@shared/types/platform/ytmusic";
import { YTM_SEARCH_PARAMS } from "../core/config";
import {
  extractContinuationToken,
  extractSearchItemRenderers,
  parseAlbumRenderer,
  parseArtistRenderer,
  parsePlaylistRenderer,
  parseSongRenderer,
} from "../core/parser";
import { requestInnerTube } from "../core/request";
import { getYTMusicSessionSnapshot } from "../core/session";
import type { YTMParams } from "../core/types";

type SearchCategory = keyof typeof YTM_SEARCH_PARAMS;

/** 单次分页查询最多追随的 continuation 跳数 */
const MAX_CONTINUATION_HOPS = 6;

const normalizeCategory = (raw: unknown): SearchCategory => {
  if (raw === "albums" || raw === 8) return "albums";
  if (raw === "artists" || raw === 9) return "artists";
  if (raw === "playlists" || raw === 2) return "playlists";
  return "songs";
};

/**
 * 解析单批搜索响应中的所有合法条目
 * @param data - InnerTube search 原始响应
 * @param category - 搜索分类
 * @returns 合法条目与下一页 token
 */
const parseBatch = (
  data: unknown,
  category: SearchCategory,
): { items: unknown[]; nextToken?: string } => {
  const renderers = extractSearchItemRenderers(data);
  const nextToken = extractContinuationToken(data);
  const items: unknown[] = [];

  for (const renderer of renderers) {
    const parsed =
      category === "albums"
        ? parseAlbumRenderer(renderer)
        : category === "artists"
          ? parseArtistRenderer(renderer)
          : category === "playlists"
            ? parsePlaylistRenderer(renderer)
            : parseSongRenderer(renderer);
    if (parsed) items.push(parsed);
  }

  return { items, nextToken };
};

/**
 * 按分类解析单页搜索结果（供单元测试与单批场景复用）
 * @param data - InnerTube search 原始响应
 * @param category - 搜索分类
 * @param limit - 最大返回条数
 * @param page - 当前页码（从 1 开始）
 * @returns 归一化搜索结果（含 hasMore 与估算 total）
 */
export const parseSearchResponse = (
  data: unknown,
  category: SearchCategory,
  limit: number,
  page = 1,
): YTMSearchResponse => {
  const { items: allItems, nextToken } = parseBatch(data, category);
  const items = allItems.slice(0, limit);
  const hasMore = allItems.length > limit || Boolean(nextToken);
  const offset = Math.max(0, page - 1) * limit;
  const total = offset + items.length + (hasMore ? limit : 0);

  return {
    code: 200,
    total,
    hasMore,
    [category]: items,
  };
};

/**
 * 搜索 YouTube Music 单曲 / 专辑 / 歌手 / 歌单，按连续缓冲区准确分页不丢项不回卷
 * @param params - 包含 keywords、type、page、limit
 * @returns 归一化后的分页搜索结果
 */
export const search = async (params: YTMParams): Promise<YTMSearchResponse> => {
  const keywords = String(params.keywords ?? "").trim();
  const category = normalizeCategory(params.type);
  const limit = Math.max(1, Math.min(Number(params.limit) || 30, 100));
  const page = Math.max(1, Math.floor(Number(params.page) || 1));

  if (!keywords) {
    return { code: 200, total: 0, hasMore: false, [category]: [] };
  }

  const offset = (page - 1) * limit;
  const needed = offset + limit;
  const snapshot = getYTMusicSessionSnapshot();

  const accumulated: unknown[] = [];
  let data = await requestInnerTube(
    "search",
    { query: keywords, params: YTM_SEARCH_PARAMS[category] },
    { clientId: "WEB_REMIX", cookies: snapshot.cookies },
  );
  let batch = parseBatch(data, category);
  accumulated.push(...batch.items);

  const seenTokens = new Set<string>();
  let hops = 0;

  while (accumulated.length <= needed && batch.nextToken && hops < MAX_CONTINUATION_HOPS) {
    if (seenTokens.has(batch.nextToken)) break;
    seenTokens.add(batch.nextToken);
    hops++;
    data = await requestInnerTube(
      "search",
      { continuation: batch.nextToken },
      { clientId: "WEB_REMIX", cookies: snapshot.cookies },
    );
    batch = parseBatch(data, category);
    accumulated.push(...batch.items);
  }

  const pageItems = accumulated.slice(offset, offset + limit);
  const hasMore =
    accumulated.length > offset + pageItems.length ||
    (batch.nextToken !== undefined &&
      hops < MAX_CONTINUATION_HOPS &&
      !seenTokens.has(batch.nextToken));
  const total = hasMore ? offset + pageItems.length + limit : accumulated.length;

  return {
    code: 200,
    total,
    hasMore,
    [category]: pageItems,
  };
};
