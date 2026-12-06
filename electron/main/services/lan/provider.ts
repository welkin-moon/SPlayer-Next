import { z } from "zod/v4";
import { Hono } from "hono";
import type { ApiPlatform, ApiCallResponse } from "@shared/types/apis";
import { lanCover } from "./publicCatalog";

const id = z.union([z.number().int().positive(), z.string().regex(/^[a-z0-9_-]{1,64}$/i)]);
const numericId = z.union([z.number().int().positive(), z.string().regex(/^\d{1,20}$/)]);
const limit = z.number().int().min(1).max(500);
const offset = z.number().int().min(0).max(50_000);
const keywords = z.string().trim().min(1).max(200);
const page = z.number().int().min(1).max(1000);
const type = z.number().int().min(0).max(1000);
const time = z.strictObject({ timestamp: z.number().int().nonnegative().optional() });
const pagination = z.strictObject({ limit, offset });
const neteaseId = z.strictObject({ id: numericId });
const otherId = z.strictObject({ id });
const mid = z.strictObject({ mid: id });
const search = z.strictObject({ keywords, type: type.optional(), page, limit });

const methods: Record<string, z.ZodType> = {
  "netease.cloudsearch": z.strictObject({ keywords, type, offset, limit }),
  "netease.playlist_detail": neteaseId,
  "netease.song_detail": z.strictObject({
    ids: z
      .string()
      .max(10_500)
      .regex(/^\d{1,20}(,\d{1,20}){0,499}$/),
  }),
  "netease.album": neteaseId,
  "netease.artists": neteaseId,
  "netease.artist_album": neteaseId.extend({ limit }),
  "netease.artist_songs": neteaseId.extend({ limit, offset, order: z.literal("hot") }),
  "netease.personalized": z.strictObject({ limit }),
  "netease.top_artists": z.strictObject({ limit }),
  "netease.album_new": z.strictObject({ limit, offset: offset.optional() }),
  "netease.login_status": time,
  "netease.recommend_songs": time,
  "netease.recommend_resource": z.strictObject({}),
  "netease.user_playlist": pagination.extend({
    uid: numericId,
    limit: z.number().int().min(1).max(5000),
  }),
  "netease.user_subcount": z.strictObject({}),
  "netease.user_level": z.strictObject({}),
  "netease.likelist": z.strictObject({ uid: numericId }),
  "netease.album_sublist": pagination,
  "netease.artist_sublist": pagination,
  "qqmusic.search": search,
  "qqmusic.song_list": otherId,
  "qqmusic.album": mid,
  "qqmusic.artist": mid.extend({ offset, limit }),
  "kugou.search": search,
  "kugou.playlist": otherId,
  "kugou.album": otherId,
  "kugou.artist": otherId,
  "ytmusic.search": z.strictObject({
    keywords,
    type: z.enum(["songs", "albums", "artists", "playlists"]),
    page,
    limit: z.number().int().min(1).max(100),
  }),
  "ytmusic.album": otherId,
  "ytmusic.artist": otherId,
  "ytmusic.playlist": otherId,
};

const imageFields = new Set([
  "picUrl",
  "avatarUrl",
  "img1v1Url",
  "coverImgUrl",
  "cover",
  "coverOriginal",
  "avatar",
  "imgurl",
]);

const fields = new Set(
  `
  code result data account profile id uid userId nickname anonimous vipType level
  name title description briefDesc intro alias alia ar al dt duration size fee mark
  songs tracks trackIds hotSongs hotAlbums dailySongs songCount total
  playlist playlists playlistCount recommend album albums albumCount albumSize artists artist
  artistCount creator trackCount createTime updateTime publishTime subscribed
  mids mid mediaId mediaMid hash albumMid h m l sq hr br sr vd pay payalbum payplay
  privilege feetype pkg_price price explicit comment disc cd no dt ids
  createdPlaylistCount subPlaylistCount mvCount djRadioCount programCount
  name_jp singer singerName album_name list listInfo songList songlist listname info
  singername songcount albumcount count songName albumName hasMore more totalCount
  artistId artistMid albumId albumAudioId audioId interval discTitle fansCount playCount
  size128 size320 sizeApe sizeFlac sizeOgg sizeHiRes hiResSampleRate hiResBitDepth
  qualities hashes sizes 128k 320k flac flac24bit hotAlbum fmCount mvSize
  truncated subscribers year albumId artistId publishTime
`
    .trim()
    .split(/\s+/),
);

/**
 * 将平台响应限制为页面需要的目录字段
 * @param payload - 平台接口的返回数据
 * @returns 无会话信息和音频地址的响应
 */
const project = (payload: unknown): unknown => {
  if (payload === undefined || payload === null || typeof payload !== "object") return null;
  return JSON.parse(
    JSON.stringify(payload, (key, value: unknown) => {
      if (imageFields.has(key)) return lanCover(typeof value === "string" ? value : undefined);
      return key === "" || /^\d+$/.test(key) || fields.has(key) ? value : undefined;
    }),
  );
};

/**
 * 允许浏览器使用现有页面所需的平台只读请求
 * @param callPlatformApi - 主机端平台调用
 * @returns 平台目录查询路由
 */
export const lanProviderRoutes = (
  callPlatformApi: (
    platform: ApiPlatform,
    name: string,
    params: Record<string, unknown>,
  ) => Promise<ApiCallResponse>,
): Hono => {
  const routes = new Hono();
  routes.post("/", async (c) => {
    const input = z
      .strictObject({
        platform: z.enum(["netease", "qqmusic", "kugou", "ytmusic"]),
        name: z.string().max(64),
        params: z.unknown().optional(),
      })
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ ok: false, error: "invalid_request" }, 400);
    const { platform, name, params } = input.data;
    const schema = methods[platform + "." + name];
    const args = schema?.safeParse(params ?? {});
    if (!args?.success) return c.json({ ok: false, error: "not_available" }, 400);
    const response = await callPlatformApi(platform, name, args.data as Record<string, unknown>);
    if (!response.ok)
      return c.json({ ok: false, error: "provider_request_failed", status: response.status });
    if (platform === "netease") {
      return c.json({ ok: true, status: response.status, body: project(response.body) });
    }
    return c.json({ ok: true, data: project(response.data) });
  });
  return routes;
};
