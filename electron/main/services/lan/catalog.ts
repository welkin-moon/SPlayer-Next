import { Hono } from "hono";
import { z } from "zod/v4";
import * as db from "@main/database";
import { getPlaylists, getPlaylist } from "@main/database/playlists";
import { getStatsSummary, getTopTracks, getRecentTracks } from "@main/database/playStats";
import { searchOnline, onlineSearchSchema } from "@main/services/music";

import { getLanLocalFavorites } from "./favorites";

import { lanCover, lanTrack } from "./publicCatalog";

const query = z.string().trim().min(1).max(200);

/**
 * 提供曲库、歌单和在线歌曲查询
 * @returns 局域网目录路由
 */
export const lanCatalogRoutes = (): Hono => {
  const routes = new Hono();
  routes.get("/tracks", (c) => c.json({ success: true, data: db.getAllTracks().map(lanTrack) }));
  routes.get("/liked", async (c) => c.json(await getLanLocalFavorites()));
  routes.get("/count", (c) => c.json({ success: true, data: db.getTrackCount() }));
  routes.get("/random", (c) => {
    const limit = z
      .number()
      .int()
      .min(1)
      .max(100)
      .safeParse(Number(c.req.query("limit") ?? "1"));
    if (!limit.success) return c.json({ error: "invalid_limit" }, 400);
    return c.json(db.getRandomTracks(limit.data).map(lanTrack));
  });
  routes.get("/album", (c) => {
    const name = query.safeParse(c.req.query("name"));
    if (!name.success) return c.json({ error: "invalid_album" }, 400);
    return c.json({ success: true, data: db.getAlbumTracks(name.data).map(lanTrack) });
  });
  routes.get("/artist", (c) => {
    const name = query.safeParse(c.req.query("name"));
    if (!name.success) return c.json({ error: "invalid_artist" }, 400);
    return c.json({ success: true, data: db.getArtistTracks(name.data).map(lanTrack) });
  });
  routes.get("/playlists", (c) =>
    c.json(getPlaylists().map((item) => ({ ...item, cover: lanCover(item.cover) }))),
  );
  routes.get("/playlists/:id", (c) => {
    const item = getPlaylist(c.req.param("id"));
    return c.json(
      item ? { ...item, cover: lanCover(item.cover), tracks: item.tracks.map(lanTrack) } : null,
    );
  });
  routes.get("/stats", (c) => c.json(getStatsSummary()));
  routes.get("/recent", (c) => c.json(getRecentTracks(100).map(lanTrack)));
  routes.get("/top", (c) =>
    c.json(getTopTracks(20).map((item) => ({ ...item, track: lanTrack(item.track) }))),
  );
  routes.post("/search", async (c) => {
    const input = onlineSearchSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: "invalid_search" }, 400);
    const result = await searchOnline(input.data);
    return c.json({ ...result, tracks: result.tracks.map(lanTrack) });
  });
  return routes;
};
