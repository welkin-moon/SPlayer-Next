import type {
  YTMAlbumItem,
  YTMArtistItem,
  YTMArtistRef,
  YTMPlaylistItem,
  YTMSong,
} from "@shared/types/platform/ytmusic";
import type { InnerTubeRun, InnerTubeText, InnerTubeThumbnail } from "./types";

type UnknownRecord = Record<string, unknown>;

/**
 * 安全收窄未知值为普通对象
 * @param value - 待判断的值
 * @returns 普通对象或 undefined
 */
export const asRecord = (value: unknown): UnknownRecord | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : undefined;

/**
 * 安全收窄未知值为数组
 * @param value - 待判断的值
 * @returns 数组，非数组返回空数组
 */
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/**
 * 安全提取 InnerTube 文本节点中的有效 runs（过滤 null 与非对象元素）
 * @param node - InnerTubeText 节点
 * @returns 合法的 runs 数组
 */
export const extractRuns = (node: unknown): InnerTubeRun[] => {
  const rec = asRecord(node);
  if (!rec || !Array.isArray(rec.runs)) return [];
  const result: InnerTubeRun[] = [];
  for (const item of rec.runs) {
    const run = asRecord(item);
    if (run) result.push(run as InnerTubeRun);
  }
  return result;
};

/**
 * 将 InnerTube 文本节点安全拼接为纯字符串
 * @param node - InnerTubeText 节点
 * @returns 拼接后的文本
 */
export const extractText = (node: unknown): string => {
  const rec = asRecord(node) as InnerTubeText | undefined;
  if (!rec) return "";
  if (typeof rec.simpleText === "string") return rec.simpleText.trim();
  const runs = extractRuns(rec);
  if (runs.length > 0) {
    return runs
      .map((run) => (typeof run.text === "string" ? run.text : ""))
      .join("")
      .trim();
  }
  return "";
};

/**
 * 将 `mm:ss` 或 `hh:mm:ss` 格式时长解析为毫秒
 * @param text - 时长文本
 * @returns 毫秒时长，无法解析时返回 0
 */
export const parseDurationMs = (text: string): number => {
  const trimmed = text.trim();
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(trimmed)) return 0;
  const parts = trimmed.split(":").map((part) => Number(part));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
};

/**
 * 从描述文本中提取数字计数（如 "15 songs"）
 * @param text - 包含数字的文本
 * @returns 正整数，不存在时返回 undefined
 */
export const parseCountFromText = (text: string): number | undefined => {
  const match = text.replace(/,/g, "").match(/(\d+)\s*(songs?|tracks?|首|曲)/i);
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
};

/**
 * 归一化 YouTube / Google 封面图 URL，生成 300px 列表缩略图与高清原图
 * @param thumbnails - InnerTube 缩略图数组
 * @returns cover 与 coverOriginal
 */
export const pickThumbnails = (thumbnails: unknown): { cover?: string; coverOriginal?: string } => {
  const list = asArray(thumbnails)
    .map((item) => asRecord(item) as InnerTubeThumbnail | undefined)
    .filter(
      (item): item is InnerTubeThumbnail & { url: string } =>
        typeof item?.url === "string" && item.url.trim().length > 0,
    );
  if (list.length === 0) return {};

  const sorted = [...list].sort(
    (a, b) =>
      (typeof b.width === "number" ? b.width : 0) - (typeof a.width === "number" ? a.width : 0),
  );
  const bestUrl = sorted[0]?.url.trim();
  if (!bestUrl) return {};

  const normalized = bestUrl.startsWith("//") ? `https:${bestUrl}` : bestUrl;
  if (normalized.includes("googleusercontent.com")) {
    const cover = normalized
      .replace(/=w\d+-h\d+[^&]*/i, "=w300-h300-l90-rj")
      .replace(/=s\d+[^&]*/i, "=w300-h300-l90-rj");
    const coverOriginal = normalized
      .replace(/=w\d+-h\d+[^&]*/i, "=w1024-h1024-l90-rj")
      .replace(/=s\d+[^&]*/i, "=w1024-h1024-l90-rj");
    return { cover, coverOriginal };
  }

  const medium = sorted.find(
    (item) => typeof item.width === "number" && item.width >= 240 && item.width <= 544,
  )?.url;
  return {
    cover: medium ? (medium.startsWith("//") ? `https:${medium}` : medium) : normalized,
    coverOriginal: normalized,
  };
};

/**
 * 判断条目是否带有 Explicit 脏标
 * @param renderer - InnerTube 渲染节点
 * @returns 是否为脏标曲目
 */
export const isExplicitItem = (renderer: UnknownRecord): boolean => {
  const badges = asArray(renderer.badges);
  return badges.some((badge) => {
    const rec = asRecord(badge);
    const icon = asRecord(asRecord(rec?.musicInlineBadgeRenderer)?.icon);
    return icon?.iconType === "MUSIC_EXPLICIT_BADGE";
  });
};

/**
 * 读取 browseEndpoint 的页面类型
 * @param endpoint - browseEndpoint 对象
 * @returns pageType 字符串
 */
const getBrowseEndpointPageType = (endpoint: unknown): string | undefined => {
  const ep = asRecord(endpoint);
  const configs = asRecord(ep?.browseEndpointContextSupportedConfigs);
  const musicConfig = asRecord(configs?.browseEndpointContextMusicConfig);
  return typeof musicConfig?.pageType === "string" ? musicConfig.pageType : undefined;
};

/**
 * 读取文本片段导航中的页面类型
 * @param run - 文本片段
 * @returns pageType 字符串
 */
const getRunPageType = (run: InnerTubeRun): string | undefined =>
  getBrowseEndpointPageType(run.navigationEndpoint?.browseEndpoint);

/**
 * 提取渲染节点的 browseId 与 pageType
 * @param renderer - InnerTube 渲染节点
 * @returns browseId 与 pageType
 */
const extractBrowseTarget = (renderer: UnknownRecord): { browseId?: string; pageType?: string } => {
  const navEp = asRecord(asRecord(renderer.navigationEndpoint)?.browseEndpoint);
  if (typeof navEp?.browseId === "string" && navEp.browseId) {
    return { browseId: navEp.browseId, pageType: getBrowseEndpointPageType(navEp) };
  }
  for (const run of extractRuns(renderer.title)) {
    const ep = run.navigationEndpoint?.browseEndpoint;
    if (typeof ep?.browseId === "string" && ep.browseId) {
      return { browseId: ep.browseId, pageType: getBrowseEndpointPageType(ep) };
    }
  }
  return {};
};

const isSeparatorText = (text: string): boolean => {
  const t = text.trim();
  return t === "" || t === "•" || t === "·" || t === "," || t === "&" || t === "/";
};

const isMetaLabel = (text: string): boolean => {
  const t = text.trim().toLowerCase();
  return (
    t === "song" ||
    t === "video" ||
    t === "single" ||
    t === "album" ||
    t === "ep" ||
    t === "artist" ||
    t === "playlist" ||
    /^\d{4}$/.test(t) ||
    /^\d+([.,]\d+)?\s*[kmb]?\s*(plays?|views?|listeners?|subscribers?|songs?)/i.test(t)
  );
};

const getFlexColumnTexts = (renderer: UnknownRecord): unknown[] =>
  asArray(renderer.flexColumns).map((col) => {
    const colRec = asRecord(col);
    const item = asRecord(colRec?.musicResponsiveListItemFlexColumnRenderer);
    return item?.text;
  });

const getFixedColumnTexts = (renderer: UnknownRecord): string[] =>
  asArray(renderer.fixedColumns).map((col) => {
    const colRec = asRecord(col);
    const item = asRecord(colRec?.musicResponsiveListItemFixedColumnRenderer);
    return extractText(item?.text);
  });

const extractVideoId = (renderer: UnknownRecord): string | undefined => {
  const playlistItem = asRecord(renderer.playlistItemData);
  if (typeof playlistItem?.videoId === "string" && playlistItem.videoId) {
    return playlistItem.videoId;
  }

  const navWatch = asRecord(asRecord(renderer.navigationEndpoint)?.watchEndpoint);
  if (typeof navWatch?.videoId === "string" && navWatch.videoId) {
    return navWatch.videoId;
  }

  const overlay = asRecord(renderer.overlay);
  const thumbOverlay = asRecord(overlay?.musicItemThumbnailOverlayRenderer);
  const playBtn = asRecord(asRecord(thumbOverlay?.content)?.musicPlayButtonRenderer);
  const watchEp = asRecord(asRecord(playBtn?.playNavigationEndpoint)?.watchEndpoint);
  if (typeof watchEp?.videoId === "string" && watchEp.videoId) {
    return watchEp.videoId;
  }

  for (const run of [
    ...extractRuns(renderer.title),
    ...extractRuns(getFlexColumnTexts(renderer)[0]),
  ]) {
    const vid = run.navigationEndpoint?.watchEndpoint?.videoId;
    if (typeof vid === "string" && vid) return vid;
  }

  return undefined;
};

const extractRendererThumbnails = (renderer: UnknownRecord): unknown => {
  const thumb = asRecord(renderer.thumbnail) ?? asRecord(renderer.thumbnailRenderer);
  const musicThumb = asRecord(thumb?.musicThumbnailRenderer);
  const croppedThumb = asRecord(thumb?.croppedSquareThumbnailRenderer);
  return (
    asRecord(musicThumb?.thumbnail)?.thumbnails ??
    asRecord(croppedThumb?.thumbnail)?.thumbnails ??
    thumb?.thumbnails
  );
};

/**
 * 从专辑/歌手/歌单头部节点统一提取缩略图
 * @param header - InnerTube 头部渲染节点
 * @returns cover 与 coverOriginal
 */
export const extractHeaderThumbnails = (
  header: UnknownRecord | undefined,
): { cover?: string; coverOriginal?: string } => {
  if (!header) return {};
  const thumbNode =
    asRecord(asRecord(header.thumbnail)?.musicThumbnailRenderer)?.thumbnail ??
    asRecord(asRecord(header.thumbnail)?.croppedSquareThumbnailRenderer)?.thumbnail ??
    asRecord(asRecord(header.foregroundThumbnail)?.musicThumbnailRenderer)?.thumbnail;
  return pickThumbnails(asRecord(thumbNode)?.thumbnails);
};

export interface SongParseDefaults {
  album?: string;
  albumId?: string;
  cover?: string;
  coverOriginal?: string;
  artists?: YTMArtistRef[];
}

/**
 * 解析单曲渲染节点（兼容 musicResponsiveListItemRenderer 与 musicTwoRowItemRenderer）为 YTMSong
 * @param raw - 原始渲染节点
 * @param defaults - 专辑页或歌手页提供的缺省元数据
 * @returns 归一化后的 YTMSong，非有效曲目返回 null
 */
export const parseSongRenderer = (raw: unknown, defaults?: SongParseDefaults): YTMSong | null => {
  const renderer = asRecord(raw);
  if (!renderer) return null;

  const id = extractVideoId(renderer);
  if (!id) return null;

  const flexCols = getFlexColumnTexts(renderer);
  const title = extractText(renderer.title) || extractText(flexCols[0]);
  if (!title) return null;

  const artists: YTMArtistRef[] = [];
  let album = defaults?.album;
  let albumId = defaults?.albumId;
  let duration = 0;

  const metaNodes = renderer.subtitle
    ? [renderer.subtitle, ...flexCols.slice(1)]
    : flexCols.slice(1);
  for (const node of metaNodes) {
    for (const run of extractRuns(node)) {
      const text = typeof run.text === "string" ? run.text.trim() : "";
      if (isSeparatorText(text)) continue;

      const parsedDuration = parseDurationMs(text);
      if (parsedDuration > 0) {
        duration = parsedDuration;
        continue;
      }

      const pageType = getRunPageType(run);
      const browseId = run.navigationEndpoint?.browseEndpoint?.browseId;
      if (pageType === "MUSIC_PAGE_TYPE_ARTIST" || pageType === "MUSIC_PAGE_TYPE_USER_CHANNEL") {
        artists.push({ id: typeof browseId === "string" ? browseId : undefined, name: text });
      } else if (pageType === "MUSIC_PAGE_TYPE_ALBUM") {
        album = text;
        albumId = typeof browseId === "string" ? browseId : undefined;
      }
    }
  }

  if (artists.length === 0) {
    const fallbackRuns = extractRuns(renderer.subtitle).length
      ? extractRuns(renderer.subtitle)
      : extractRuns(flexCols[1]);
    for (const run of fallbackRuns) {
      const text = typeof run.text === "string" ? run.text.trim() : "";
      if (isSeparatorText(text) || isMetaLabel(text) || parseDurationMs(text) > 0) continue;
      const browseId = run.navigationEndpoint?.browseEndpoint?.browseId;
      if (typeof browseId === "string" && browseId.startsWith("MPREb_")) continue;
      artists.push({ id: typeof browseId === "string" ? browseId : undefined, name: text });
      break;
    }
  }

  // 兼容 simpleText 形式的 subtitle（无 runs 数组时按分隔符切分歌手与时长）
  if (artists.length === 0 || duration === 0) {
    const simpleSub = extractText(renderer.subtitle) || extractText(flexCols[1]);
    if (simpleSub) {
      for (const part of simpleSub.split(/\s*[•·]\s*/)) {
        const token = part.trim();
        if (!token || isMetaLabel(token)) continue;
        const ms = parseDurationMs(token);
        if (ms > 0) {
          if (duration === 0) duration = ms;
          continue;
        }
        if (artists.length === 0) {
          artists.push({ name: token });
        }
      }
    }
  }

  if (artists.length === 0 && defaults?.artists?.length) {
    artists.push(...defaults.artists);
  }

  if (duration === 0) {
    for (const fixedText of getFixedColumnTexts(renderer)) {
      const ms = parseDurationMs(fixedText);
      if (ms > 0) {
        duration = ms;
        break;
      }
    }
  }

  const thumbs = pickThumbnails(extractRendererThumbnails(renderer));

  return {
    id,
    name: title,
    artist: artists.map((a) => a.name).join(" / "),
    artists,
    album,
    albumId,
    cover: thumbs.cover ?? defaults?.cover,
    coverOriginal: thumbs.coverOriginal ?? defaults?.coverOriginal,
    duration,
    explicit: isExplicitItem(renderer) || undefined,
  };
};

/**
 * 解析专辑渲染节点（严格校验 pageType 或 browseId 前缀，防止跨栏误判）
 * @param raw - 原始渲染节点
 * @param fallbackArtist - 歌手页兜底歌手名
 * @returns 归一化后的 YTMAlbumItem，无效则返回 null
 */
export const parseAlbumRenderer = (raw: unknown, fallbackArtist?: string): YTMAlbumItem | null => {
  const renderer = asRecord(raw);
  if (!renderer) return null;

  const { browseId: id, pageType } = extractBrowseTarget(renderer);
  if (!id) return null;
  const validAlbum =
    pageType === "MUSIC_PAGE_TYPE_ALBUM" ||
    (!pageType && (id.startsWith("MPREb_") || id.startsWith("OLAK5uy_")));
  if (!validAlbum) return null;

  const flexCols = getFlexColumnTexts(renderer);
  const name = extractText(renderer.title) || extractText(flexCols[0]);
  if (!name) return null;

  const subtitleRuns =
    extractRuns(renderer.subtitle).length > 0
      ? extractRuns(renderer.subtitle)
      : extractRuns(flexCols[1]);

  let artist = "";
  let artistId: string | undefined;
  let year: string | undefined;

  for (const run of subtitleRuns) {
    const text = typeof run.text === "string" ? run.text.trim() : "";
    if (isSeparatorText(text)) continue;
    if (/^\d{4}$/.test(text)) {
      year = text;
      continue;
    }
    const runPageType = getRunPageType(run);
    const runBrowseId = run.navigationEndpoint?.browseEndpoint?.browseId;
    if (
      runPageType === "MUSIC_PAGE_TYPE_ARTIST" ||
      runPageType === "MUSIC_PAGE_TYPE_USER_CHANNEL"
    ) {
      artist = artist ? `${artist} / ${text}` : text;
      if (!artistId && typeof runBrowseId === "string") artistId = runBrowseId;
      continue;
    }
    if (!isMetaLabel(text) && !artist) {
      artist = text;
      if (!artistId && typeof runBrowseId === "string") artistId = runBrowseId;
    }
  }

  const thumbs = pickThumbnails(extractRendererThumbnails(renderer));

  return {
    id,
    name,
    cover: thumbs.cover,
    coverOriginal: thumbs.coverOriginal,
    artist: artist || fallbackArtist || "",
    artistId,
    year,
  };
};

/**
 * 解析歌手渲染节点（严格校验 pageType 或 UC 前缀）
 * @param raw - 原始渲染节点
 * @returns 归一化后的 YTMArtistItem，无效则返回 null
 */
export const parseArtistRenderer = (raw: unknown): YTMArtistItem | null => {
  const renderer = asRecord(raw);
  if (!renderer) return null;

  const { browseId: id, pageType } = extractBrowseTarget(renderer);
  if (!id) return null;
  const validArtist =
    pageType === "MUSIC_PAGE_TYPE_ARTIST" ||
    pageType === "MUSIC_PAGE_TYPE_USER_CHANNEL" ||
    (!pageType && id.startsWith("UC"));
  if (!validArtist) return null;

  const flexCols = getFlexColumnTexts(renderer);
  const name = extractText(renderer.title) || extractText(flexCols[0]);
  if (!name) return null;

  const subText = extractText(renderer.subtitle) || extractText(flexCols[1]);
  const subscribers = subText.includes("subscriber") ? subText : undefined;
  const thumbs = pickThumbnails(extractRendererThumbnails(renderer));

  return {
    id,
    name,
    cover: thumbs.cover,
    coverOriginal: thumbs.coverOriginal,
    subscribers,
  };
};

/**
 * 解析歌单渲染节点（严格校验 pageType 或歌单 browseId 前缀）
 * @param raw - 原始渲染节点
 * @returns 归一化后的 YTMPlaylistItem，无效则返回 null
 */
export const parsePlaylistRenderer = (raw: unknown): YTMPlaylistItem | null => {
  const renderer = asRecord(raw);
  if (!renderer) return null;

  const { browseId: id, pageType } = extractBrowseTarget(renderer);
  if (!id) return null;
  const validPlaylist =
    pageType === "MUSIC_PAGE_TYPE_PLAYLIST" ||
    (!pageType &&
      (id.startsWith("VL") ||
        id.startsWith("PL") ||
        id.startsWith("RDCLAK") ||
        id.startsWith("OLAK")));
  if (!validPlaylist) return null;

  const flexCols = getFlexColumnTexts(renderer);
  const name = extractText(renderer.title) || extractText(flexCols[0]);
  if (!name) return null;

  const subRuns =
    extractRuns(renderer.subtitle).length > 0
      ? extractRuns(renderer.subtitle)
      : extractRuns(flexCols[1]);

  let creator = "";
  let trackCount: number | undefined;
  for (const run of subRuns) {
    const text = typeof run.text === "string" ? run.text.trim() : "";
    if (isSeparatorText(text)) continue;
    const count = parseCountFromText(text);
    if (count !== undefined) {
      trackCount = count;
      continue;
    }
    if (!isMetaLabel(text) && !creator) {
      creator = text;
    }
  }

  const thumbs = pickThumbnails(extractRendererThumbnails(renderer));

  return {
    id,
    name,
    cover: thumbs.cover,
    coverOriginal: thumbs.coverOriginal,
    creator,
    trackCount,
  };
};

/**
 * 从 shelf 或 continuation 响应中提取下一页 continuation token
 * @param node - shelf 对象或完整响应体
 * @returns continuation token，不存在返回 undefined
 */
export const extractContinuationToken = (node: unknown): string | undefined => {
  const rec = asRecord(node);
  if (!rec) return undefined;

  for (const entry of asArray(rec.continuations)) {
    const nextData = asRecord(asRecord(entry)?.nextContinuationData);
    if (typeof nextData?.continuation === "string" && nextData.continuation) {
      return nextData.continuation;
    }
  }

  for (const item of asArray(rec.contents)) {
    const contItem = asRecord(asRecord(item)?.continuationItemRenderer);
    const token = asRecord(asRecord(contItem?.continuationEndpoint)?.continuationCommand)?.token;
    if (typeof token === "string" && token) return token;
  }

  const contContents = asRecord(rec.continuationContents);
  if (contContents) {
    for (const value of Object.values(contContents)) {
      const token = extractContinuationToken(value);
      if (token) return token;
    }
  }

  const tabs = asArray(asRecord(asRecord(rec.contents)?.tabbedSearchResultsRenderer)?.tabs);
  for (const tab of tabs) {
    const tabContent = asRecord(asRecord(asRecord(tab)?.tabRenderer)?.content);
    for (const sec of asArray(asRecord(tabContent?.sectionListRenderer)?.contents)) {
      const shelf = asRecord(asRecord(sec)?.musicShelfRenderer);
      const token = extractContinuationToken(shelf);
      if (token) return token;
    }
  }

  return undefined;
};

/**
 * 从搜索结果或续页响应提取条目和游标
 * @param data - InnerTube search 响应体
 * @returns 渲染节点及下一批游标
 */
export const extractSearchBatch = (
  data: unknown,
): { renderers: UnknownRecord[]; nextToken?: string } => {
  const root = asRecord(data);
  const renderers: UnknownRecord[] = [];
  let nextToken: string | undefined;

  /** 收集同一搜索批次的条目和游标 */
  const collect = (shelf: UnknownRecord | undefined): void => {
    if (!shelf) return;
    nextToken ??= extractContinuationToken(shelf);
    for (const entry of asArray(shelf.contents)) {
      const record = asRecord(entry);
      const renderer =
        asRecord(record?.musicResponsiveListItemRenderer) ??
        asRecord(record?.musicTwoRowItemRenderer);
      if (renderer) renderers.push(renderer);
    }
  };

  const contShelf = asRecord(asRecord(root?.continuationContents)?.musicShelfContinuation);
  if (contShelf) {
    collect(contShelf);
    return { renderers, nextToken };
  }

  const actions = [
    ...asArray(root?.onResponseReceivedActions),
    ...asArray(root?.onResponseReceivedCommands),
  ];
  for (const action of actions) {
    const append = asRecord(asRecord(action)?.appendContinuationItemsAction);
    if (append) collect({ contents: append.continuationItems });
  }

  const tabs = asArray(asRecord(asRecord(root?.contents)?.tabbedSearchResultsRenderer)?.tabs);
  for (const tab of tabs) {
    const tabContent = asRecord(asRecord(asRecord(tab)?.tabRenderer)?.content);
    const sections = asArray(asRecord(tabContent?.sectionListRenderer)?.contents);
    for (const section of sections) {
      collect(asRecord(asRecord(section)?.musicShelfRenderer));
    }
  }

  return { renderers, nextToken };
};

/**
 * 从 browse 响应提取全部 section 列表（兼容 singleColumn 与 twoColumn 布局）
 * @param data - InnerTube browse 响应体
 * @returns section 对象数组
 */
export const extractBrowseSections = (data: unknown): UnknownRecord[] => {
  const root = asRecord(data);
  if (!root) return [];
  const contents = asRecord(root.contents);
  const sections: UnknownRecord[] = [];

  const singleTabs = asArray(asRecord(contents?.singleColumnBrowseResultsRenderer)?.tabs);
  for (const tab of singleTabs) {
    const tabContent = asRecord(asRecord(asRecord(tab)?.tabRenderer)?.content);
    for (const sec of asArray(asRecord(tabContent?.sectionListRenderer)?.contents)) {
      const rec = asRecord(sec);
      if (rec) sections.push(rec);
    }
  }

  const twoCol = asRecord(contents?.twoColumnBrowseResultsRenderer);
  for (const tab of asArray(twoCol?.tabs)) {
    const tabContent = asRecord(asRecord(asRecord(tab)?.tabRenderer)?.content);
    for (const sec of asArray(asRecord(tabContent?.sectionListRenderer)?.contents)) {
      const rec = asRecord(sec);
      if (rec) sections.push(rec);
    }
  }
  const secondary = asRecord(twoCol?.secondaryContents);
  for (const sec of asArray(asRecord(secondary?.sectionListRenderer)?.contents)) {
    const rec = asRecord(sec);
    if (rec) sections.push(rec);
  }

  return sections;
};
