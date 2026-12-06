import { randomBytes } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import type { Server } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join } from "node:path";
import { serve } from "@hono/node-server";
import type { LanInterface, LanStatus } from "@shared/types/lan";
import type { Track } from "@shared/types/player";
import { getTracksByIds } from "@main/database";
import { playerControl } from "@main/services/playerControl";
import * as nowPlaying from "@main/services/nowPlaying";
import { sendToMain } from "@main/utils/broadcast";
import { getAppCacheDir } from "@main/utils/config";
import { createLanAuth, LAN_PAIR_TTL_MS } from "./auth";
import { lanPlaybackRoutes, type LanCommand } from "./playback";
import { callPlatformApi } from "@main/services/platformApi";
import { lanProviderRoutes } from "./provider";
import { lanCatalogRoutes } from "./catalog";
import { coverNamePattern, lanTrack } from "./publicCatalog";
import { sortLanInterfaces } from "./interfaces";

const RENDERER_ROOT = join(__dirname, "../renderer");
const STATIC_FILE = /^(?:assets|fonts|icons)\/[a-z0-9_.-]+$/i;
const types: Record<string, string> = {
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

let server: Server | null = null;
let status: LanStatus | null = null;
let starting = false;
let removeLyricListener: (() => void) | undefined;
let rotateAuthPairing: ((secret: string) => void) | null = null;

/**
 * 列出可绑定的私有 IPv4 网卡
 * @returns 网卡名称及地址
 */
export const listLanInterfaces = (): LanInterface[] =>
  sortLanInterfaces(
    Object.entries(networkInterfaces()).flatMap(([name, interfaces]) =>
      (interfaces ?? [])
        .filter(
          ({ address, family, internal }) =>
            family === "IPv4" &&
            !internal &&
            /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(address),
        )
        .map(({ address }) => ({ name, address })),
    ),
  );

/**
 * 向桌面发送通过校验的手机播放命令
 * @param input - 播放路由校验后的命令
 */
const applyCommand = async (input: LanCommand): Promise<void> => {
  switch (input.op) {
    case "play":
      return playerControl.play();
    case "pause":
      return playerControl.pause();
    case "next":
      return playerControl.next();
    case "prev":
      return playerControl.prev();
    case "seek":
      return playerControl.seek(input.positionMs);
    case "volume":
      return playerControl.setVolume(input.volume);
    case "repeat":
      return playerControl.setRepeat(input.mode);
    case "shuffle":
      return playerControl.setShuffle(input.mode);
    case "play-index":
    case "remove-index":
      sendToMain("player:event", { type: "lanQueueIndex", data: input });
      return;
    case "play-track":
    case "play-list":
    case "enqueue": {
      const localIds = [
        ...new Set(input.tracks.filter((item) => item.source === "local").map(({ id }) => id)),
      ];
      const local = new Map(
        (localIds.length ? getTracksByIds(localIds) : []).map((track) => [track.id, track]),
      );
      const tracks = input.tracks.map(
        ({ id, source, extId, mediaId, title, duration, artists }): Track => {
          if (source === "local") {
            const match = local.get(id);
            if (!match) throw new Error("missing_track");
            return match;
          }
          if (source === "netease" && !/^\d{1,20}$/.test(id)) throw new Error("invalid_track");
          return {
            id,
            source,
            extId,
            mediaId,
            title: title ?? id,
            duration: duration ?? 0,
            artists: (artists ?? []).map((name) => ({ name })),
          };
        },
      );
      if (input.op === "play-track") playerControl.playTrack(tracks[0]);
      else if (input.op === "enqueue") playerControl.addToQueue(tracks, input.position);
      else
        sendToMain("player:event", {
          type: "lanPlayList",
          data: { tracks, startIndex: input.startIndex },
        });
      return;
    }
  }
};

/**
 * 读取桌面设置可展示的配对状态
 * @returns 监听地址和本轮配对信息
 */
/** Refresh an expired pairing code while preserving already connected browser sessions. */
export const renewLanPairing = (): LanStatus => {
  if (!server || !status || !rotateAuthPairing) throw new Error("局域网服务未启动");
  const pairingCode = randomBytes(16).toString("hex");
  rotateAuthPairing(pairingCode);
  status = { ...status, pairingCode, pairingExpiresAt: Date.now() + LAN_PAIR_TTL_MS };
  return status;
};

/** Desktop reads always return a current code, never an unusable expired QR. */
export const getLanStatus = (): LanStatus | null => {
  if (status && status.pairingExpiresAt <= Date.now()) return renewLanPairing();
  return status;
};

/**
 * 关闭监听，撤销本轮所有手机会话
 */
export const stopLan = async (): Promise<void> => {
  const active = server;
  if (!active) return;
  server = null;
  status = null;
  rotateAuthPairing = null;
  removeLyricListener?.();
  removeLyricListener = undefined;
  await new Promise<void>((resolve) => {
    active.close(() => resolve());
    active.closeAllConnections();
  });
};

/**
 * 在选定网卡启动网页端，配对密钥仅保存在本次进程中
 * @param address - 选中的私有 IPv4 地址
 * @param port - 选中的 TCP 端口
 * @returns 地址与限时配对数据
 */
export const startLan = async (address: string, port = 14560): Promise<LanStatus> => {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("局域网端口无效");
  if (starting || server) throw new Error("局域网服务正在运行");
  if (!listLanInterfaces().some((item) => item.address === address))
    throw new Error("网卡地址无效");
  starting = true;
  try {
    await access(join(RENDERER_ROOT, "lan.html"));
    const origin = "http://" + address + ":" + port;
    const pairingCode = randomBytes(16).toString("hex");
    const app = createLanAuth(origin, pairingCode);
    let lyricVersion = 0;
    const unsubscribe = nowPlaying.onLyricChange(() => {
      lyricVersion++;
    });

    app.onError((_, c) => c.json({ error: "host_request_failed" }, 500));
    app.route(
      "/lan-api/playback",
      lanPlaybackRoutes({
        state: () => {
          const snap = nowPlaying.lightSnapshot();
          return {
            ...playerControl.getStatus(),
            track: snap.track ? lanTrack(snap.track) : null,
            speed: snap.speed,
            lyricOffsetMs: snap.lyricOffsetMs,
            lyricVersion,
          };
        },
        lyrics: () => ({ version: lyricVersion, lines: nowPlaying.lyricSnapshot().lyric }),
        queue: async (offset, limit) => {
          const queue = await playerControl.getQueue({ offset, limit });
          return { ...queue, tracks: queue.tracks.map(lanTrack) };
        },
        command: applyCommand,
      }),
    );
    app.route("/lan-api/catalog", lanCatalogRoutes());
    app.route("/lan-api/provider", lanProviderRoutes(callPlatformApi));
    app.get("/lan-api/cover/:name", async (c) => {
      const name = c.req.param("name");
      if (!coverNamePattern.test(name)) return c.notFound();
      const body = await readFile(join(getAppCacheDir(), "covers", name)).catch(() => null);
      if (!body) return c.notFound();
      return new Response(new Uint8Array(body), {
        headers: { "Content-Type": types[extname(name).toLowerCase()] },
      });
    });
    app.get("/", async (c) => {
      c.header(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data: blob:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      return c.html(await readFile(join(RENDERER_ROOT, "lan.html"), "utf8"));
    });
    app.get("/:directory/:file", async (c) => {
      const name = c.req.param("directory") + "/" + c.req.param("file");
      const contentType = types[extname(name)];
      if (!contentType || !STATIC_FILE.test(name)) return c.notFound();
      const body = await readFile(join(RENDERER_ROOT, name)).catch(() => null);
      if (!body) return c.notFound();
      return new Response(new Uint8Array(body), { headers: { "Content-Type": contentType } });
    });

    const active = serve({
      fetch: app.fetch,
      port,
      hostname: address,
      serverOptions: { requestTimeout: 10_000, headersTimeout: 5_000 },
    }) as Server;
    active.maxConnections = 32;
    await new Promise<void>((resolve, reject) => {
      active.once("error", reject);
      active.once("listening", () => {
        active.removeListener("error", reject);
        resolve();
      });
    }).catch((error) => {
      unsubscribe();
      throw error;
    });

    removeLyricListener = unsubscribe;
    server = active;
    rotateAuthPairing = app.rotatePairing;
    status = { address: origin, pairingCode, pairingExpiresAt: Date.now() + LAN_PAIR_TTL_MS };
    return status;
  } finally {
    starting = false;
  }
};
