/**
 * YouTube Music 主进程服务
 *
 * 统一入口：callYTMusic(name, params)
 */

import { createHash } from "node:crypto";
import { modules } from "./modules";
import {
  clearYTMusicSession,
  getYTMusicSessionSnapshot,
  isYTMusicSessionCurrent,
  onYTMusicSessionInvalidated,
  replaceYTMusicCookies,
  sanitizeYTMusicCookieInput,
} from "./core/session";
import { verifyYTMusicCandidateCookies } from "./modules/user_detail";
import type { YTMParams } from "./core/types";

export { replaceYTMusicCookies, sanitizeYTMusicCookieInput, verifyYTMusicCandidateCookies };

/**
 * 读取已保存的 YouTube Music 会话 Cookie
 * @returns Cookie 键值映射
 */
export const getYTMusicCookies = (): Record<string, string> => getYTMusicSessionSnapshot().cookies;

/**
 * 清空 YouTube Music 会话 Cookie，并作废旧会话缓存
 */
export const clearYTMusicCookies = (): void => {
  clearYTMusicSession();
};

const DEFAULT_TTL = 2 * 60 * 1000;
const MAX_ENTRIES = 200;
const NON_CACHEABLE = new Set(["song_url", "user_detail"]);

interface CacheEntry {
  value: unknown;
  expireAt: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<unknown>>();

onYTMusicSessionInvalidated(() => {
  cache.clear();
  inFlight.clear();
});

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
};

const hashParams = (params: unknown): string =>
  createHash("sha256")
    .update(stableStringify(params ?? {}))
    .digest("hex");

const cacheGet = (key: string): unknown => {
  const hit = cache.get(key);
  if (!hit) return undefined;
  if (hit.expireAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  cache.delete(key);
  cache.set(key, hit);
  return hit.value;
};

const cacheSet = (key: string, value: unknown, ttl = DEFAULT_TTL): void => {
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { value, expireAt: Date.now() + ttl });
};

/**
 * 清空 YouTube Music 响应缓存
 */
export const clearYTMusicCache = (): void => {
  cache.clear();
};

const isEmptyResult = (value: unknown): boolean => {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.code !== undefined && v.code !== 200) return true;
  if (Array.isArray(v.songs) && v.songs.length === 0) return true;
  if (Array.isArray(v.albums) && v.albums.length === 0) return true;
  if (Array.isArray(v.artists) && v.artists.length === 0) return true;
  if (Array.isArray(v.playlists) && v.playlists.length === 0) return true;
  return false;
};

/**
 * 调用任意 YouTube Music API，同一会话代次内合并相同并发请求
 * @param name - 模块名称（search / song_url / album / artist / playlist / lyric / user_detail）
 * @param params - 业务参数
 * @returns 业务数据
 */
export const callYTMusic = async <T = unknown>(
  name: string,
  params: YTMParams = {},
): Promise<T> => {
  const fn = Object.hasOwn(modules, name) ? modules[name] : undefined;
  if (!fn) throw new Error(`unknown ytmusic api: ${name}`);

  if (NON_CACHEABLE.has(name)) return (await fn(params)) as T;

  const { generation: reqGen } = getYTMusicSessionSnapshot();
  const key = `${reqGen}|${name}|${hashParams(params)}`;
  const hit = cacheGet(key);
  if (hit !== undefined) return hit as T;

  const existing = inFlight.get(key);
  if (existing) return (await existing) as T;

  const task = fn(params)
    .then((value) => {
      if (isYTMusicSessionCurrent(reqGen) && !isEmptyResult(value)) {
        cacheSet(key, value);
      }
      return value;
    })
    .finally(() => {
      if (inFlight.get(key) === task) inFlight.delete(key);
    });

  inFlight.set(key, task);
  return (await task) as T;
};
