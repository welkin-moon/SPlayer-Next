import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";

const SESSION_TTL = 12 * 60 * 60_000;
const MAX_SESSIONS = 8;
const MAX_FAILED_ATTEMPTS = 8;
const FAILED_WINDOW_MS = 60_000;
const SESSION_COOKIE = "splayerLan";

/**
 * 局域网网页鉴权：未设置密码时直接允许同网卡访问，设置密码时才使用会话 Cookie。
 * 密码只保存在进程内，且访问地址、来源和 Host 均经过限制。
 */
export const createLanAuth = (origin: string, password = "", now = Date.now): Hono => {
  const app = new Hono();
  const protectedMode = password.length > 0;
  const passwordHash = protectedMode ? createHash("sha256").update(password).digest() : null;
  const sessions = new Map<string, number>();
  const failedAt: number[] = [];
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
    if (!passwordHash) return c.json({ ok: true, passwordProtected: false });
    const current = now();
    while (failedAt.length && failedAt[0] <= current - FAILED_WINDOW_MS) failedAt.shift();
    if (failedAt.length >= MAX_FAILED_ATTEMPTS) {
      return c.json({ error: "too_many_attempts" }, 429);
    }
    const body = await c.req.json<{ code?: unknown }>().catch(() => null);
    const candidate = body?.code;
    if (typeof candidate !== "string" || candidate.length < 4 || candidate.length > 64) {
      failedAt.push(current);
      return c.json({ error: "invalid_code" }, 401);
    }
    const candidateHash = createHash("sha256").update(candidate).digest();
    if (!timingSafeEqual(passwordHash, candidateHash)) {
      failedAt.push(current);
      return c.json({ error: "invalid_code" }, 401);
    }
    failedAt.length = 0;
    for (const [token, expiry] of sessions) {
      if (expiry <= current) sessions.delete(token);
    }
    const existing = getCookie(c, SESSION_COOKIE);
    if (existing) sessions.delete(existing);
    if (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    const token = randomBytes(32).toString("hex");
    sessions.set(token, current + SESSION_TTL);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "Strict",
      secure: origin.startsWith("https:"),
      path: "/lan-api",
      maxAge: SESSION_TTL / 1000,
    });
    return c.json({ ok: true, passwordProtected: true });
  });

  app.use("/lan-api/*", async (c, next) => {
    if (!protectedMode) return next();
    const token = getCookie(c, SESSION_COOKIE);
    const expiresAt = token && sessions.get(token);
    if (!expiresAt || expiresAt <= now()) return c.json({ error: "password_required" }, 401);
    return next();
  });

  app.get("/lan-api/session", (c) => c.json({ ok: true, passwordProtected: protectedMode }));
  app.post("/lan-api/logout", (c) => {
    const token = getCookie(c, SESSION_COOKIE);
    if (token) sessions.delete(token);
    setCookie(c, SESSION_COOKIE, "", { path: "/lan-api", maxAge: 0 });
    return c.json({ ok: true });
  });
  return app;
};
