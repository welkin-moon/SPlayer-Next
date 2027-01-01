import {
  clearSessionCookies,
  getSessionCookies,
  saveSessionCookies,
} from "@main/database/sessions";
import { cookieToJson } from "@main/apis/netease/core/cookie";

/** 允许的最大 Cookie 原始长度（64 KB，兼容 Cookie-Editor JSON 导出） */
const MAX_COOKIE_RAW_LENGTH = 65_536;
const COOKIE_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;
const COOKIE_DOMAIN_RE = /(?:^|\.)(?:youtube|google)\.com$/i;
/** 登录态必需的核心会话 Cookie，仅有 SAPISID 无法通过鉴权 */
const SESSION_COOKIE_KEYS = ["SID", "HSID", "SSID", "__Secure-1PSID", "__Secure-3PSID"];

export interface YTMusicSessionSnapshot {
  generation: number;
  cookies: Record<string, string>;
}

let sessionGeneration = 0;
const invalidationListeners = new Set<() => void>();

/**
 * 注册会话变更监听，用于在登录/登出时清理响应缓存与在途请求
 * @param listener - 清理回调
 */
export const onYTMusicSessionInvalidated = (listener: () => void): void => {
  invalidationListeners.add(listener);
};

const bumpGeneration = (): void => {
  sessionGeneration++;
  for (const listener of invalidationListeners) {
    listener();
  }
};

/**
 * 获取当前 YouTube Music 会话快照（代次 + Cookie 副本）
 * @returns 不可变会话快照
 */
export const getYTMusicSessionSnapshot = (): YTMusicSessionSnapshot => ({
  generation: sessionGeneration,
  cookies: { ...getSessionCookies("ytmusic") },
});

/**
 * 判断指定会话代次是否仍为当前生效会话
 * @param generation - 发起请求时的会话代次
 * @returns 是否仍然有效
 */
export const isYTMusicSessionCurrent = (generation: number): boolean =>
  generation === sessionGeneration;

/**
 * 将单条 Cookie 键值清洗并写入目标字典，拒绝包含控制字符的条目
 * @param target - 目标 Cookie 字典
 * @param name - Cookie 名
 * @param value - Cookie 值
 */
const putCookie = (target: Record<string, string>, name: unknown, value: unknown): void => {
  if (typeof name !== "string" || typeof value !== "string") return;
  const cleanName = name.trim();
  const cleanValue = value.trim();
  if (!COOKIE_NAME_RE.test(cleanName) || !cleanValue || /[\r\n\0]/.test(cleanValue)) return;
  target[cleanName] = cleanValue;
};

/**
 * 解析 Cookie-Editor JSON 数组格式（`[{ name, value, domain? }]`）
 * @param text - 原始 JSON 文本
 * @returns Cookie 字典，非法 JSON 返回 null
 */
const parseCookieEditorJson = (text: string): Record<string, string> | null => {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (!Array.isArray(parsed)) return null;
    const result: Record<string, string> = {};
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const item = entry as { name?: unknown; value?: unknown; domain?: unknown };
      if (typeof item.domain === "string" && item.domain && !COOKIE_DOMAIN_RE.test(item.domain)) {
        continue;
      }
      putCookie(result, item.name, item.value);
    }
    return result;
  } catch {
    return null;
  }
};

/**
 * 解析 Netscape cookies.txt 制表符格式（支持 `#HttpOnly_` 前缀与注释行）
 * @param text - 多行 Netscape cookies.txt 文本
 * @returns Cookie 字典
 */
const parseNetscapeCookies = (text: string): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const line = trimmed.startsWith("#HttpOnly_") ? trimmed.slice("#HttpOnly_".length) : trimmed;
    if (line.startsWith("#")) continue;
    const cols = line.split("\t");
    if (cols.length < 7) continue;
    const domain = cols[0];
    if (domain && !COOKIE_DOMAIN_RE.test(domain)) continue;
    putCookie(result, cols[5], cols.slice(6).join("\t"));
  }
  return result;
};

/**
 * 在 IPC 边界校验并清洗用户粘贴的 YouTube Music Cookie
 * 兼容 Cookie-Editor JSON、Netscape cookies.txt、带 Cookie: 前缀及标准 Header 字符串
 * @param raw - 原始粘贴文本
 * @returns 合法的 Cookie 字典或具体错误码（invalid_cookie / missing_sapisid / incomplete_cookie）
 */
export const sanitizeYTMusicCookieInput = (
  raw: unknown,
): { ok: true; cookies: Record<string, string> } | { ok: false; error: string } => {
  if (typeof raw !== "string") return { ok: false, error: "invalid_cookie" };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_COOKIE_RAW_LENGTH || trimmed.includes("\0")) {
    return { ok: false, error: "invalid_cookie" };
  }

  let sanitized: Record<string, string> = {};

  if (trimmed.startsWith("[")) {
    const jsonCookies = parseCookieEditorJson(trimmed);
    if (!jsonCookies) return { ok: false, error: "invalid_cookie" };
    sanitized = jsonCookies;
  } else if (trimmed.includes("\t") && /\r?\n/.test(trimmed)) {
    sanitized = parseNetscapeCookies(trimmed);
  } else {
    // 拒绝单行头部的 CRLF 注入，同时剥离可选的 `Cookie:` 请求头前缀
    if (/[\r\n]/.test(trimmed)) return { ok: false, error: "invalid_cookie" };
    const withoutPrefix = trimmed.replace(/^cookie\s*:\s*/i, "");
    const parsed = cookieToJson(withoutPrefix);
    for (const [name, value] of Object.entries(parsed)) {
      putCookie(sanitized, name, value);
    }
  }

  if (!sanitized.SAPISID && !sanitized["__Secure-3PAPISID"]) {
    return { ok: false, error: "missing_sapisid" };
  }
  const hasSessionCookie = SESSION_COOKIE_KEYS.some((key) => Boolean(sanitized[key]));
  if (!hasSessionCookie) {
    return { ok: false, error: "incomplete_cookie" };
  }

  return { ok: true, cookies: sanitized };
};

/** 需要随响应 Set-Cookie 同步写回的 Google / YouTube 认证与轮换 Cookie */
const PERSISTED_ROTATION_COOKIES = new Set([
  "SID",
  "HSID",
  "SSID",
  "APISID",
  "SAPISID",
  "SIDCC",
  "LOGIN_INFO",
  "PREF",
  "YSC",
  "VISITOR_INFO1_LIVE",
  "VISITOR_PRIVACY_METADATA",
  "__Secure-1PSID",
  "__Secure-3PSID",
  "__Secure-1PAPISID",
  "__Secure-3PAPISID",
  "__Secure-1PSIDTS",
  "__Secure-3PSIDTS",
  "__Secure-1PSIDCC",
  "__Secure-3PSIDCC",
]);

/**
 * 原子替换已保存的 YouTube Music Cookie 并推进会话代次（绝不合并残留旧 Cookie）
 * @param cookies - 已通过验证的完整 Cookie 字典
 */
export const replaceYTMusicCookies = (cookies: Record<string, string>): void => {
  saveSessionCookies("ytmusic", { ...cookies });
  bumpGeneration();
};

/**
 * 将 InnerTube 响应下发的 Set-Cookie（尤其是 __Secure-1PSIDTS / __Secure-3PSIDTS 等短期轮换凭据）
 * 合并写回 account_sessions，防止静态粘贴的 Cookie 随 Google 会话轮换而掉登。
 * 仅在会话代次未变更且当前已登录时生效，不递增代次以免抖动缓存。
 * @param setCookies - 响应头 Set-Cookie 字符串列表
 * @param expectedGeneration - 发起请求时绑定的会话代次
 * @returns 是否有字段发生变化并落盘
 */
export const mergeYTMusicResponseCookies = (
  setCookies: readonly string[],
  expectedGeneration: number,
): boolean => {
  if (setCookies.length === 0 || !isYTMusicSessionCurrent(expectedGeneration)) return false;
  const current = getSessionCookies("ytmusic");
  if (!current.SAPISID && !current["__Secure-3PAPISID"]) return false;

  const updates: Record<string, string> = {};
  for (const raw of setCookies) {
    const segments = raw.split(";");
    const pair = segments[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (!PERSISTED_ROTATION_COOKIES.has(name)) continue;
    if (!value || value.toLowerCase() === "deleted") continue;
    const isExpired = segments.slice(1).some((attr) => {
      const trimmed = attr.trim().toLowerCase();
      if (trimmed.startsWith("max-age=")) {
        const sec = Number(trimmed.slice("max-age=".length));
        return Number.isFinite(sec) && sec <= 0;
      }
      return false;
    });
    if (isExpired) continue;
    putCookie(updates, name, value);
  }

  let changed = false;
  const next = { ...current };
  for (const [name, value] of Object.entries(updates)) {
    if (next[name] !== value) {
      next[name] = value;
      changed = true;
    }
  }
  if (!changed || !isYTMusicSessionCurrent(expectedGeneration)) return false;
  saveSessionCookies("ytmusic", next);
  return true;
};

/**
 * 清空 YouTube Music Cookie 并推进会话代次
 */
export const clearYTMusicSession = (): void => {
  clearSessionCookies("ytmusic");
  bumpGeneration();
};
