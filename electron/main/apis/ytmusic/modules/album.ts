import type { YTMArtistRef, YTMSong } from "@shared/types/platform/ytmusic";
import {
  asArray,
  asRecord,
  extractBrowseSections,
  extractHeaderThumbnails,
  extractRuns,
  extractText,
  parseSongRenderer,
} from "../core/parser";
import { requestInnerTube } from "../core/request";
import type { YTMParams } from "../core/types";

/**
 * 解析 InnerTube 专辑 browse 响应体
 * @param data - InnerTube browse 原始响应
 * @param id - 请求的专辑 browseId
 * @returns 归一化专辑详情与歌曲列表
 */
export const parseAlbumBrowseResponse = (data: unknown, id: string): Record<string, unknown> => {
  const root = asRecord(data);
  const header = asRecord(root?.header);
  const detailHeader =
    asRecord(header?.musicDetailHeaderRenderer) ?? asRecord(header?.musicResponsiveHeaderRenderer);

  const sections = extractBrowseSections(data);
  let responsiveHeader = detailHeader;
  if (!responsiveHeader) {
    for (const sec of sections) {
      const candidate = asRecord(sec.musicResponsiveHeaderRenderer);
      if (candidate) {
        responsiveHeader = candidate;
        break;
      }
    }
  }

  const name = extractText(responsiveHeader?.title);
  const descShelf = asRecord(
    asRecord(responsiveHeader?.description)?.musicDescriptionShelfRenderer,
  );
  const description =
    extractText(descShelf?.description) || extractText(responsiveHeader?.description);

  const { cover, coverOriginal } = extractHeaderThumbnails(responsiveHeader);

  const straplineRuns = extractRuns(responsiveHeader?.straplineTextOne);
  const subtitleRuns = extractRuns(responsiveHeader?.subtitle);
  const artists: YTMArtistRef[] = [];
  let publishTime: string | undefined;

  for (const run of [...straplineRuns, ...subtitleRuns]) {
    const text = typeof run.text === "string" ? run.text.trim() : "";
    if (!text || text === "•" || text === "·") continue;
    if (/^\d{4}$/.test(text)) {
      publishTime = text;
      continue;
    }
    const pageType =
      run.navigationEndpoint?.browseEndpoint?.browseEndpointContextSupportedConfigs
        ?.browseEndpointContextMusicConfig?.pageType;
    if (
      pageType === "MUSIC_PAGE_TYPE_ARTIST" ||
      pageType === "MUSIC_PAGE_TYPE_USER_CHANNEL" ||
      straplineRuns.includes(run)
    ) {
      if (!artists.some((a) => a.name === text)) {
        artists.push({
          id: run.navigationEndpoint?.browseEndpoint?.browseId,
          name: text,
        });
      }
    }
  }

  const songs: YTMSong[] = [];
  for (const sec of sections) {
    const shelf = asRecord(sec.musicShelfRenderer);
    if (!shelf) continue;
    for (const entry of asArray(shelf.contents)) {
      const renderer = asRecord(asRecord(entry)?.musicResponsiveListItemRenderer);
      if (!renderer) continue;
      const song = parseSongRenderer(renderer, {
        album: name || undefined,
        albumId: id,
        cover,
        coverOriginal,
        artists,
      });
      if (song) songs.push(song);
    }
  }

  if (!responsiveHeader && songs.length === 0) {
    return { code: 404, message: "album not found" };
  }

  return {
    code: 200,
    id,
    name,
    cover,
    coverOriginal,
    artist: artists.map((a) => a.name).join(" / "),
    publishTime,
    description: description || undefined,
    total: songs.length,
    songs,
  };
};

/**
 * 获取 YouTube Music 专辑详情与曲目列表
 * @param params - 包含专辑 browseId（id）
 * @returns 专辑详情与歌曲列表
 */
export const album = async (params: YTMParams): Promise<Record<string, unknown>> => {
  const id = String(params.id ?? "").trim();
  if (!id) return { code: 400, message: "missing album id" };

  const data = await requestInnerTube("browse", { browseId: id });
  return parseAlbumBrowseResponse(data, id);
};
