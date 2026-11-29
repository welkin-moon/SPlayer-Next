import type { YTMPlaylistDetailResponse, YTMSong } from "@shared/types/platform/ytmusic";
import { coreLog } from "@main/utils/logger";
import {
  asArray,
  asRecord,
  extractBrowseSections,
  extractContinuationToken,
  extractHeaderThumbnails,
  extractText,
  parseCountFromText,
  parseSongRenderer,
} from "../core/parser";
import { requestInnerTube } from "../core/request";
import { getYTMusicSessionSnapshot } from "../core/session";
import type { YTMParams } from "../core/types";

/** 歌单续页抓取上限，防止超大歌单阻塞或无限循环 */
const MAX_PLAYLIST_CONTINUATIONS = 5;
const MAX_PLAYLIST_TRACKS = 500;

/**
 * 仅对裸 playlistId（PL / OLAK5uy_ / UU / LL）补齐 InnerTube browseId 所需的 VL 前缀
 * 已有 VL / MPREb_ / FEmusic_ / RDCLAK 等前缀的 browseId 保持原样
 * @param id - 原始 playlistId 或 browseId
 * @returns 合法的 browseId
 */
export const normalizePlaylistBrowseId = (id: string): string => {
  if (/^(PL|OLAK5uy_|UU|LL)/.test(id)) return `VL${id}`;
  return id;
};

/**
 * 从歌单 continuation 响应中提取新增歌曲与下一页 token
 * @param data - InnerTube browse continuation 响应体
 * @returns 新增歌曲数组及下一页 token
 */
export const parsePlaylistContinuation = (
  data: unknown,
): { songs: YTMSong[]; continuation?: string } => {
  const root = asRecord(data);
  const contShelf =
    asRecord(asRecord(root?.continuationContents)?.musicPlaylistShelfContinuation) ??
    asRecord(asRecord(root?.continuationContents)?.musicShelfContinuation);

  const songs: YTMSong[] = [];
  for (const entry of asArray(contShelf?.contents)) {
    const renderer = asRecord(asRecord(entry)?.musicResponsiveListItemRenderer);
    if (!renderer) continue;
    const song = parseSongRenderer(renderer);
    if (song) songs.push(song);
  }

  for (const action of asArray(root?.onResponseReceivedActions)) {
    const append = asRecord(asRecord(action)?.appendContinuationItemsAction);
    for (const item of asArray(append?.continuationItems)) {
      const renderer = asRecord(asRecord(item)?.musicResponsiveListItemRenderer);
      if (!renderer) continue;
      const song = parseSongRenderer(renderer);
      if (song) songs.push(song);
    }
  }

  let continuation = extractContinuationToken(contShelf) ?? extractContinuationToken(root);
  if (!continuation) {
    for (const action of asArray(root?.onResponseReceivedActions)) {
      const append = asRecord(asRecord(action)?.appendContinuationItemsAction);
      const token = extractContinuationToken({ contents: append?.continuationItems });
      if (token) {
        continuation = token;
        break;
      }
    }
  }

  return { songs, continuation };
};

/**
 * 解析 InnerTube 歌单 browse 响应体（含 continuation token 与声明曲目总数提取）
 * @param data - InnerTube browse 原始响应
 * @param id - 原始歌单 ID
 * @returns 归一化歌单详情、歌曲列表与可选 continuation
 */
export const parsePlaylistBrowseResponse = (
  data: unknown,
  id: string,
): YTMPlaylistDetailResponse & { continuation?: string; declaredTotal?: number } => {
  const root = asRecord(data);
  const header = asRecord(root?.header);
  const sections = extractBrowseSections(data);

  let detailHeader =
    asRecord(header?.musicDetailHeaderRenderer) ??
    asRecord(header?.musicEditablePlaylistDetailHeaderRenderer) ??
    asRecord(header?.musicResponsiveHeaderRenderer);

  if (!detailHeader) {
    for (const sec of sections) {
      const candidate = asRecord(sec.musicResponsiveHeaderRenderer);
      if (candidate) {
        detailHeader = candidate;
        break;
      }
    }
  }

  const innerHeader =
    asRecord(asRecord(detailHeader?.header)?.musicDetailHeaderRenderer) ?? detailHeader;
  const name = extractText(innerHeader?.title);
  const description = extractText(innerHeader?.description);
  const creator = extractText(innerHeader?.straplineTextOne) || extractText(innerHeader?.subtitle);
  const declaredTotal = parseCountFromText(
    extractText(innerHeader?.secondSubtitle) || extractText(innerHeader?.subtitle),
  );
  const { cover, coverOriginal } = extractHeaderThumbnails(innerHeader);

  const songs: YTMSong[] = [];
  let continuation: string | undefined;
  for (const sec of sections) {
    const shelf = asRecord(sec.musicPlaylistShelfRenderer) ?? asRecord(sec.musicShelfRenderer);
    if (!shelf) continue;
    for (const entry of asArray(shelf.contents)) {
      const renderer = asRecord(asRecord(entry)?.musicResponsiveListItemRenderer);
      if (!renderer) continue;
      const song = parseSongRenderer(renderer);
      if (song) songs.push(song);
    }
    continuation ??= extractContinuationToken(shelf);
  }

  if (!innerHeader && songs.length === 0) {
    return { code: 404, message: "playlist not found" };
  }

  return {
    code: 200,
    id,
    name,
    description: description || undefined,
    creator: creator || undefined,
    cover,
    coverOriginal,
    total: declaredTotal ?? songs.length,
    songs,
    ...(declaredTotal !== undefined ? { declaredTotal } : {}),
    ...(continuation ? { continuation } : {}),
  };
};

/**
 * 获取 YouTube Music 歌单详情与曲目列表（绑定会话快照，续页异常时保留已获取曲目并标记 truncated）
 * @param params - 包含歌单 ID（id）
 * @returns 歌单详情与歌曲列表
 */
export const playlist = async (params: YTMParams): Promise<YTMPlaylistDetailResponse> => {
  const id = String(params.id ?? "").trim();
  if (!id) return { code: 400, message: "missing playlist id" };

  const snapshot = getYTMusicSessionSnapshot();
  const data = await requestInnerTube(
    "browse",
    { browseId: normalizePlaylistBrowseId(id) },
    { clientId: "WEB_REMIX", cookies: snapshot.cookies },
  );
  const parsed = parsePlaylistBrowseResponse(data, id);
  if (parsed.code !== 200) return parsed;

  const songs = [...(parsed.songs ?? [])];
  let token = parsed.continuation;
  let truncated = false;
  const seenTokens = new Set<string>();

  for (
    let hop = 0;
    hop < MAX_PLAYLIST_CONTINUATIONS && token && songs.length < MAX_PLAYLIST_TRACKS;
    hop++
  ) {
    if (seenTokens.has(token)) break;
    seenTokens.add(token);
    try {
      const nextData = await requestInnerTube(
        "browse",
        { continuation: token },
        { clientId: "WEB_REMIX", cookies: snapshot.cookies },
      );
      const next = parsePlaylistContinuation(nextData);
      if (next.songs.length === 0) {
        token = undefined;
        break;
      }
      songs.push(...next.songs.slice(0, MAX_PLAYLIST_TRACKS - songs.length));
      token = next.continuation;
    } catch (error) {
      coreLog.warn(`[ytmusic] playlist(${id}) continuation hop ${hop + 1} failed:`, error);
      truncated = true;
      break;
    }
  }

  if (token) truncated = true;

  const { continuation: _c, declaredTotal, ...rest } = parsed;
  void _c;
  return {
    ...rest,
    songs,
    total: declaredTotal !== undefined ? Math.max(declaredTotal, songs.length) : songs.length,
    ...(truncated ? { truncated: true } : {}),
  };
};
