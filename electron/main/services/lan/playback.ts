import { Hono } from "hono";
import { z } from "zod/v4";
import type { PlaybackQueueSnapshot } from "@shared/types/music";
import type { LanLyrics, LanPlayback } from "@shared/types/lan";

const index = z.number().int().min(0).max(1_000_000);
const trackRef = z.strictObject({
  source: z.enum(["local", "netease", "qqmusic", "kugou", "ytmusic"]),
  id: z.string().regex(/^[a-z0-9_-]{1,64}$/i),
  extId: z
    .string()
    .regex(/^[a-z0-9_-]{1,64}$/i)
    .optional(),
  mediaId: z
    .string()
    .regex(/^[a-z0-9_-]{1,64}$/i)
    .optional(),
  title: z.string().max(512).optional(),
  duration: z.number().min(0).max(86_400_000).optional(),
  artists: z.array(z.string().max(256)).max(50).optional(),
});

const command = z.discriminatedUnion("op", [
  z.strictObject({ op: z.enum(["play", "pause", "next", "prev"]) }),
  z.strictObject({ op: z.literal("seek"), positionMs: z.number().min(0).max(86_400_000) }),
  z.strictObject({ op: z.literal("volume"), volume: z.number().min(0).max(1) }),
  z.strictObject({ op: z.literal("repeat"), mode: z.enum(["list", "one"]) }),
  z.strictObject({ op: z.literal("shuffle"), mode: z.enum(["off", "on"]) }),
  z.strictObject({ op: z.literal("play-track"), tracks: z.tuple([trackRef]) }),
  z.strictObject({ op: z.literal("play-index"), index, id: z.string().max(256) }),
  z.strictObject({ op: z.literal("remove-index"), index, id: z.string().max(256) }),
  z.strictObject({
    op: z.literal("play-list"),
    tracks: z.array(trackRef).min(1).max(10_000),
    startIndex: index.optional(),
  }),
  z.strictObject({
    op: z.literal("enqueue"),
    tracks: z.array(trackRef).min(1).max(10_000),
    position: z.enum(["next", "end"]),
  }),
]);

export type LanCommand = z.infer<typeof command>;

interface PlaybackOperations {
  state: () => LanPlayback;
  lyrics: () => LanLyrics;
  queue: (offset: number, limit: number) => Promise<PlaybackQueueSnapshot>;
  command: (value: LanCommand) => void | Promise<void>;
}

/**
 * 定义手机浏览器可调用的播放能力
 * @param operations - 连接到桌面播放器的实现
 * @returns 局域网播放路由
 */
export const lanPlaybackRoutes = (operations: PlaybackOperations): Hono => {
  const routes = new Hono();
  routes.get("/state", (c) => c.json(operations.state()));
  routes.get("/lyrics", (c) => c.json(operations.lyrics()));
  routes.get("/queue", async (c) => {
    const offset = index.safeParse(Number(c.req.query("offset") ?? 0));
    if (!offset.success) return c.json({ error: "invalid_offset" }, 400);
    return c.json(await operations.queue(offset.data, 100));
  });
  routes.post("/command", async (c) => {
    const parsed = command.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "invalid_command" }, 400);
    await operations.command(parsed.data);
    return c.json({ ok: true });
  });
  return routes;
};
