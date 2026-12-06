import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";

export const LAN_PAIR_TTL_MS = 5 * 60_000;
const SESSION_TTL = 12 * 60 * 60_000;
const MAX_SESSIONS = 8;
const SESSION_COOKIE = "splayerLan";

/**
 * 为本次监听创建隔离的配对入口和会话
 * @param origin - 所选网卡与实际监听端口组成的来源
 * @param secret - 展示于桌面配对界面的随机码
 * @param now - 获取当前时间
 * @returns 已保护的局域网 API 路由
 */
export const createLanAuth = (
  origin: string,
  secret: string,
  now = Date.now,
): Hono & { rotatePairing: (nextSecret: string) => void } => {
  const app = new Hono();
  const sessions = new Map<string, number>();
  let createdAt = now();
  let secretHash = createHash("sha256").update(secret).digest();
  const host = new URL(origin).host;

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    if (c.req.header("host") !== host) return c.json({ error: "invalid_host" }, 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== origin) {
      return c.json({ error: "invalid_origin" }, 403);
    }
    return next();
  });

  app.use("/lan-api/*", bodyLimit({ maxSize: 256 * 1024 }));

  app.post("/lan-api/pair", async (c) => {
    if (now() - createdAt >= LAN_PAIR_TTL_MS) return c.json({ error: "pair_expired" }, 403);
    const body = await c.req.json<{ code?: unknown }>().catch(() => null);
    if (typeof body?.code !== "string" || !/^[a-f0-9]{32}$/.test(body.code)) {
      return c.json({ error: "invalid_code" }, 401);
    }
    const candidate = createHash("sha256").update(body.code).digest();
    if (!timingSafeEqual(secretHash, candidate)) return c.json({ error: "invalid_code" }, 401);

    for (const [token, expiry] of sessions) {
      if (expiry <= now()) sessions.delete(token);
    }
    const existing = getCookie(c, SESSION_COOKIE);
    if (existing) sessions.delete(existing);
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    const token = randomBytes(32).toString("hex");
    sessions.set(token, now() + SESSION_TTL);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      secure: origin.startsWith("https:"),
      path: "/lan-api",
      maxAge: SESSION_TTL / 1000,
    });
    return c.json({ ok: true });
  });

  app.use("/lan-api/*", async (c, next) => {
    const token = getCookie(c, SESSION_COOKIE);
    const expiresAt = token && sessions.get(token);
    if (!expiresAt || expiresAt <= now()) return c.json({ error: "pair_required" }, 401);
    return next();
  });

  app.get("/lan-api/session", (c) => c.json({ ok: true }));
  app.post("/lan-api/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) sessions.delete(token);
    setCookie(c, SESSION_COOKIE, "", { path: "/lan-api", maxAge: 0 });
    return c.json({ ok: true });
  });

  // Regenerate pairing without dropping authenticated sessions or restarting TCP listeners.
  // Only the desktop main process is allowed to call this method.
  return Object.assign(app, {
    rotatePairing(nextSecret: string): void {
      if (!/^[a-f0-9]{32}$/i.test(nextSecret)) throw new Error("invalid_pairing_secret");
      secretHash = createHash("sha256").update(nextSecret).digest();
      createdAt = now();
    },
  });
};
