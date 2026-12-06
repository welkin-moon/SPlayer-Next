import { randomUUID } from "node:crypto";
import { coreLog } from "@main/utils/logger";
import { resolveYTMusicProxyRoute } from "@main/utils/proxy";
import type { YTMSearchResponse } from "@shared/types/platform/ytmusic";
import { YTM_SEARCH_PARAMS } from "../core/config";
import {
  extractSearchBatch,
  parseAlbumRenderer,
  parseArtistRenderer,
  parsePlaylistRenderer,
  parseSongRenderer,
} from "../core/parser";
import { requestInnerTube } from "../core/request";
import {
  getYTMusicSessionSnapshot,
  isYTMusicSessionCurrent,
  onYTMusicSessionInvalidated,
} from "../core/session";
import type { YTMParams } from "../core/types";

type SearchCategory = keyof typeof YTM_SEARCH_PARAMS;

/** 单次分页查询最多追随的 continuation 跳数 */
const MAX_CONTINUATION_HOPS = 6;

/** 同时保留有限的页尾和上游游标，重试时可再次使用原游标 */
const MAX_SEARCH_CURSORS = 64;
/** 限制同一游标链的历史与追随次数，避免异常上游无止境分页 */
const MAX_SEARCH_CHAIN = 96;

interface SearchCursor {
  keywords: string;
  category: SearchCategory;
  limit: number;
  generation: number;
  offset: number;
  items: unknown[];
  nextToken?: string;
  seenTokens: ReadonlySet<string>;
}

const cursors = new Map<string, SearchCursor>();
onYTMusicSessionInvalidated(() => cursors.clear());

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
  const { renderers, nextToken } = extractSearchBatch(data);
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
 * 执行搜索 POST 并保留可定位传输故障的脱敏信息
 * @param payload - 搜索词或上游续页 token
 * @param cookies - 当前搜索所用的会话快照
 * @returns InnerTube 搜索响应
 */
const requestSearchBatch = async (
  payload: Record<string, unknown>,
  cookies: Record<string, string>,
): Promise<unknown> => {
  const route = resolveYTMusicProxyRoute();
  const mode = route.ok
    ? `${route.dedicated ? "dedicated" : "global"}/${route.url ? new URL(route.url).protocol.slice(0, -1) : "direct"}`
    : "invalid";
  try {
    return await requestInnerTube("search", payload, { clientId: "WEB_REMIX", cookies });
  } catch (error) {
    const err = error as {
      name?: string;
      message?: string;
      code?: unknown;
      cause?: { code?: unknown };
    };
    const status = /^YTMusic InnerTube search \(WEB_REMIX\) HTTP (\d{3})$/.exec(
      err?.message ?? "",
    )?.[1];
    const code = err?.cause?.code ?? err?.code;
    const reason = status
      ? `HTTP ${status}`
      : typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code)
        ? code
        : err?.name === "TimeoutError"
          ? "timeout"
          : mode === "invalid"
            ? "invalid proxy configuration"
            : "request failed";
    throw new Error(`YTMusic search (${mode}): ${reason}`);
  }
};

/**
 * 搜索单曲、专辑、歌手或歌单，并保留批次余项和上游续页进度
 * @param params - 关键词、分类、页宽及搜索游标，兼容旧页码调用
 * @returns 当前结果批次与下一页游标
 */
export const search = async (params: YTMParams): Promise<YTMSearchResponse> => {
  const keywords = String(params.keywords ?? "").trim();
  const category = normalizeCategory(params.type);
  const limit = Math.max(1, Math.min(Math.floor(Number(params.limit) || 30), 100));
  const page = Math.max(1, Math.floor(Number(params.page) || 1));

  if (!keywords) {
    return { code: 200, total: 0, hasMore: false, [category]: [] };
  }

  const snapshot = getYTMusicSessionSnapshot();
  const id = typeof params.continuation === "string" ? params.continuation : undefined;
  const cursor = id ? cursors.get(id) : undefined;
  if (
    id &&
    (!cursor ||
      cursor.keywords !== keywords ||
      cursor.category !== category ||
      cursor.limit !== limit ||
      cursor.generation !== snapshot.generation)
  ) {
    return { code: 410, total: 0, hasMore: false, message: "YTMusic search continuation expired" };
  }

  const offset = cursor?.offset ?? (page - 1) * limit;
  const skip = cursor ? 0 : offset;
  const initial =
    cursor ??
    parseBatch(
      await requestSearchBatch(
        { query: keywords, params: YTM_SEARCH_PARAMS[category] },
        snapshot.cookies,
      ),
      category,
    );
  const accumulated = [...initial.items];
  let nextToken = initial.nextToken;
  const seenTokens = new Set(cursor?.seenTokens);
  let hops = 0;

  while (accumulated.length < skip + limit && nextToken && hops < MAX_CONTINUATION_HOPS) {
    if (seenTokens.has(nextToken) || seenTokens.size >= MAX_SEARCH_CHAIN) break;
    seenTokens.add(nextToken);
    hops++;
    const batch = parseBatch(
      await requestSearchBatch({ continuation: nextToken }, snapshot.cookies),
      category,
    );
    accumulated.push(...batch.items);
    nextToken = batch.nextToken;
  }

  if (!isYTMusicSessionCurrent(snapshot.generation)) {
    return { code: 410, total: 0, hasMore: false, message: "YTMusic search session changed" };
  }

  if (nextToken && (seenTokens.has(nextToken) || seenTokens.size >= MAX_SEARCH_CHAIN)) {
    coreLog.warn(
      `[ytmusic] search continuation stopped: ${seenTokens.has(nextToken) ? "repeated token" : "chain limit"}`,
    );
    nextToken = undefined;
  }

  if (!cursor && page > 1 && nextToken && accumulated.length <= skip) {
    throw new Error("YTMusic search: use continuation to reach this page");
  }

  const pageItems = accumulated.slice(skip, skip + limit);
  const remaining = accumulated.slice(skip + limit);
  const hasMore = remaining.length > 0 || Boolean(nextToken);
  const end = offset + pageItems.length;
  const total = hasMore ? end + limit : cursor ? end : accumulated.length;
  let nextContinuation: string | undefined;

  if (hasMore) {
    nextContinuation = randomUUID();
    cursors.set(nextContinuation, {
      keywords,
      category,
      limit,
      generation: snapshot.generation,
      offset: end,
      items: remaining,
      nextToken,
      seenTokens,
    });
    if (cursors.size > MAX_SEARCH_CURSORS) cursors.delete(cursors.keys().next().value!);
  }

  return { code: 200, total, hasMore, nextContinuation, [category]: pageItems };
};
