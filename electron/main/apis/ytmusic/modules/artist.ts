import type { YTMAlbumItem, YTMSong } from "@shared/types/platform/ytmusic";
import {
  asArray,
  asRecord,
  extractBrowseSections,
  extractHeaderThumbnails,
  extractText,
  parseAlbumRenderer,
  parseSongRenderer,
} from "../core/parser";
import { requestInnerTube } from "../core/request";
import type { YTMParams } from "../core/types";

/**
 * 解析 InnerTube 歌手 browse 响应体
 * @param data - InnerTube browse 原始响应
 * @param id - 请求的歌手 channelId
 * @returns 归一化歌手资料、热门单曲与专辑列表
 */
export const parseArtistBrowseResponse = (data: unknown, id: string): Record<string, unknown> => {
  const root = asRecord(data);
  const header = asRecord(root?.header);
  const artistHeader =
    asRecord(header?.musicImmersiveHeaderRenderer) ??
    asRecord(header?.musicVisualHeaderRenderer) ??
    asRecord(header?.musicHeaderRenderer);

  const name = extractText(artistHeader?.title);
  const intro = extractText(artistHeader?.description);
  const { cover, coverOriginal } = extractHeaderThumbnails(artistHeader);

  const songs: YTMSong[] = [];
  const albums: YTMAlbumItem[] = [];
  const seenAlbumIds = new Set<string>();

  for (const sec of extractBrowseSections(data)) {
    const songShelf = asRecord(sec.musicShelfRenderer);
    if (songShelf) {
      for (const entry of asArray(songShelf.contents)) {
        const renderer = asRecord(asRecord(entry)?.musicResponsiveListItemRenderer);
        if (!renderer) continue;
        const song = parseSongRenderer(renderer, {
          artists: name ? [{ id, name }] : undefined,
        });
        if (song) songs.push(song);
      }
    }

    const carousel = asRecord(sec.musicCarouselShelfRenderer);
    if (carousel) {
      for (const entry of asArray(carousel.contents)) {
        const twoRow = asRecord(asRecord(entry)?.musicTwoRowItemRenderer);
        if (!twoRow) continue;
        const item = parseAlbumRenderer(twoRow, name);
        if (item && !seenAlbumIds.has(item.id)) {
          seenAlbumIds.add(item.id);
          albums.push(item);
        }
      }
    }
  }

  if (!artistHeader && songs.length === 0 && albums.length === 0) {
    return { code: 404, message: "artist not found" };
  }

  return {
    code: 200,
    artist: {
      id,
      name,
      cover,
      coverOriginal,
      intro: intro || undefined,
    },
    songs,
    albums,
  };
};

/**
 * 获取 YouTube Music 歌手详情、热门歌曲与专辑列表
 * @param params - 包含歌手 channelId（id）
 * @returns 歌手资料、歌曲与专辑
 */
export const artist = async (params: YTMParams): Promise<Record<string, unknown>> => {
  const id = String(params.id ?? "").trim();
  if (!id) return { code: 400, message: "missing artist id" };

  const data = await requestInnerTube("browse", { browseId: id });
  return parseArtistBrowseResponse(data, id);
};
