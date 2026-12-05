import http from "node:http";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { acquireYTMusicTransfer } from "./transfer";
import { fetchWithYTMusicProxy } from "@main/utils/proxy";
import { YTM_CLIENTS } from "./config";
import { isTrustedAudioStreamUrl } from "./stream";
import { onYTMusicSessionInvalidated } from "./session";
import type { YTMClientId, YTMPreferContainer, YTMQualityLevel } from "./types";

/** 重定向最大跳数，每跳均校验 HTTPS 与 YouTube 媒体 CDN 域名白名单 */
const MAX_REDIRECT_HOPS = 5;
const MAX_REGISTERED_STREAMS = 16;
const MAX_STREAM_META_ENTRIES = 128;
/** 仿播放分块下载的默认单片大小（2 MB）与单片间轻微节流间隔 */
const DEFAULT_RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
const DEFAULT_CHUNK_PACE_MS = 25;
const MAX_CHUNK_RETRIES = 2;
const EXPIRY_BUFFER_MS = 60_000;

interface StreamEntry {
  urls: string[];
  videoId?: string;
  clientId?: YTMClientId;
}

export interface YTMusicStreamMeta {
  fallbacks: string[];
  expiresAt?: number;
  clientId?: YTMClientId;
  videoId?: string;
  level?: YTMQualityLevel;
  preferContainer?: YTMPreferContainer;
}

const secretToken = crypto.randomBytes(24).toString("hex");
const registeredStreams = new Map<string, StreamEntry>();
const streamMetaCache = new Map<string, YTMusicStreamMeta>();
let relayServer: http.Server | null = null;
let relayPort: number | null = null;
let relayStartPromise: Promise<number> | null = null;

onYTMusicSessionInvalidated(() => {
  streamMetaCache.clear();
  registeredStreams.clear();
});

/**
 * 构造与解析客户端匹配的 YouTube 媒体播放请求头，减少 googlevideo 403 与限速
 * @param clientId - 解析出该直链的 InnerTube 客户端标识
 * @returns 媒体请求头
 */
export const buildYTMusicPlaybackHeaders = (
  clientId: YTMClientId = "ANDROID_VR",
): Record<string, string> => {
  const profile = YTM_CLIENTS[clientId] ?? YTM_CLIENTS.ANDROID_VR;
  return {
    "User-Agent": profile.userAgent,
    Origin: profile.origin,
    Referer: profile.referer,
  };
};

/**
 * 记录主音频直链对应的备选流、客户端上下文与过期时间，供播放中转、缓存和仿播放下载复用
 * @param primaryUrl - 主音频直链
 * @param meta - 流元数据
 */
export const rememberYTMusicStreamMeta = (
  primaryUrl: string,
  meta: {
    fallbacks?: string[];
    expiresAt?: number;
    clientId?: YTMClientId;
    videoId?: string;
    level?: YTMQualityLevel;
    preferContainer?: YTMPreferContainer;
  },
): void => {
  if (!isTrustedAudioStreamUrl(primaryUrl)) return;
  if (streamMetaCache.size >= MAX_STREAM_META_ENTRIES) {
    const oldest = streamMetaCache.keys().next().value;
    if (oldest !== undefined) streamMetaCache.delete(oldest);
  }
  streamMetaCache.set(primaryUrl, {
    fallbacks: (meta.fallbacks ?? []).filter(isTrustedAudioStreamUrl),
    expiresAt: meta.expiresAt,
    clientId: meta.clientId,
    videoId: meta.videoId,
    level: meta.level,
    preferContainer: meta.preferContainer,
  });
};

/**
 * 发起受信任的 YouTube Music 媒体流请求，逐跳校验重定向目标并走独立代理
 * @param initialUrl - 初始音频直链
 * @param init - 请求方法、请求头与取消信号
 * @returns 最终上游响应
 */
export const fetchTrustedYTMusicStream = async (
  initialUrl: string,
  init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Response> => {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    if (!isTrustedAudioStreamUrl(currentUrl)) {
      throw new Error("Blocked untrusted YouTube Music media URL");
    }

    const res = await fetchWithYTMusicProxy(currentUrl, {
      method: init.method ?? "GET",
      headers: init.headers,
      redirect: "manual",
      signal: init.signal,
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!location) throw new Error(`Redirect HTTP ${res.status} without location`);
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return res;
  }

  throw new Error("Too many redirects while fetching YouTube Music stream");
};

/**
 * 依次尝试主直链与备选直链，首个成功响应即返回
 * @param urls - 按优先级排列的直链列表
 * @param init - 请求方法、请求头与取消信号
 * @returns 上游成功响应
 */
export const fetchTrustedYTMusicStreamWithFallbacks = async (
  urls: readonly string[],
  init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Response> => {
  let lastError: unknown = new Error("No YouTube Music stream URL provided");
  for (const url of urls) {
    try {
      const res = await fetchTrustedYTMusicStream(url, init);
      if (res.ok || res.status === 206) return res;
      await res.body?.cancel().catch(() => {});
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
      if (init.signal?.aborted) throw error;
    }
  }
  throw lastError;
};

/**
 * 解析 HTTP Content-Range 响应头（例如 `bytes 0-2097151/5242880`）
 * @param header - Content-Range 值
 * @returns 起始偏移、结束偏移与总字节数，无法解析返回 null
 */
const parseContentRange = (
  header: string | null,
): { start: number; end: number; total: number } | null => {
  if (!header) return null;
  const match = header.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = Number(match[3]);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(total) || total <= 0) {
    return null;
  }
  return { start, end, total };
};

const sleepWithAbort = (ms: number, signal?: AbortSignal): Promise<void> =>
  ms <= 0
    ? Promise.resolve()
    : new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason ?? new Error("aborted"));
          return;
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, ms);
        const onAbort = (): void => {
          clearTimeout(timer);
          reject(signal?.reason ?? new Error("aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });

export interface YTMusicDownloadStreamOptions {
  signal?: AbortSignal;
  /** 当链接过期或返回 403/410 时重新向主进程解析新直链 */
  refreshUrl?: (meta: YTMusicStreamMeta | undefined) => Promise<string | null>;
  /** 可选单片字节数（默认 2 MB） */
  chunkSize?: number;
  /** 可选分片间节流延迟（毫秒，默认 25ms） */
  paceMs?: number;
}

/**
 * 仿播放分块下载 YouTube Music 音频：复放客户端播放头、2MB Range 分块、403/过期自动续签
 * @param initialUrl - 初始音频直链
 * @param options - 取消信号、自动刷新回调与分块参数
 * @returns 与单流兼容的完整 Response（携带总 Content-Length 与 Content-Type）
 */
export const fetchYTMusicDownloadStream = async (
  initialUrl: string,
  options: YTMusicDownloadStreamOptions = {},
): Promise<Response> => {
  if (!isTrustedAudioStreamUrl(initialUrl))
    throw new Error("Blocked untrusted YouTube Music media URL");
  const chunkSize = options.chunkSize ?? DEFAULT_RANGE_CHUNK_BYTES;
  const paceMs = options.paceMs ?? DEFAULT_CHUNK_PACE_MS;
  let activeUrl = initialUrl;
  let meta = streamMetaCache.get(activeUrl);
  let refreshed = false;

  // 元数据被淘汰后仍能识别签名直链的过期时间
  const signedExpiry = new URL(initialUrl).searchParams.get("expire");
  const expiry = Math.min(
    meta?.expiresAt ?? Infinity,
    signedExpiry === null ? Infinity : Number(signedExpiry) * 1000,
  );
  if ((!Number.isFinite(expiry) && expiry !== Infinity) || expiry <= 0) {
    throw new Error("Invalid YouTube Music stream expiry");
  }
  if (Date.now() >= expiry - EXPIRY_BUFFER_MS && options.refreshUrl) {
    const fresh = await options.refreshUrl(meta);
    if (fresh && isTrustedAudioStreamUrl(fresh)) {
      activeUrl = fresh;
      meta = streamMetaCache.get(fresh) ?? meta;
      refreshed = true;
    } else if (Date.now() >= expiry) {
      throw new Error("Expired YouTube Music stream URL");
    }
  } else if (Date.now() >= expiry) {
    throw new Error("Expired YouTube Music stream URL");
  }

  const openFirstRange = async (
    url: string,
    streamMeta: YTMusicStreamMeta | undefined,
  ): Promise<{ res: Response; usedUrl: string; headers: Record<string, string> }> => {
    const baseHeaders = buildYTMusicPlaybackHeaders(streamMeta?.clientId);
    const rangeHeaders = { ...baseHeaders, Range: `bytes=0-${chunkSize - 1}` };
    const candidates = [url];
    let lastStatus = 0;
    let lastError: unknown = new Error("No YouTube Music stream URL provided");

    for (const candidate of candidates) {
      try {
        const res = await fetchTrustedYTMusicStream(candidate, {
          headers: rangeHeaders,
          signal: options.signal,
        });
        if (res.ok || res.status === 206) {
          return { res, usedUrl: candidate, headers: baseHeaders };
        }
        lastStatus = res.status;
        await res.body?.cancel().catch(() => {});
        lastError = new Error(`HTTP ${res.status}`);
      } catch (err) {
        lastError = err;
        if (options.signal?.aborted) throw err;
      }
    }

    const err = lastError instanceof Error ? lastError : new Error(String(lastError));
    (err as Error & { status?: number }).status = lastStatus;
    throw err;
  };

  let firstAttempt: { res: Response; usedUrl: string; headers: Record<string, string> };
  try {
    firstAttempt = await openFirstRange(activeUrl, meta);
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (!refreshed && options.refreshUrl && (status === 403 || status === 410 || status === 404)) {
      const fresh = await options.refreshUrl(meta);
      if (fresh && isTrustedAudioStreamUrl(fresh)) {
        activeUrl = fresh;
        meta = streamMetaCache.get(fresh) ?? meta;
        firstAttempt = await openFirstRange(activeUrl, meta);
      } else {
        throw err;
      }
    } else {
      throw err;
    }
  }

  const { res: firstRes, usedUrl, headers: baseHeaders } = firstAttempt;
  const rangeInfo =
    firstRes.status === 206 ? parseContentRange(firstRes.headers.get("content-range")) : null;

  if (firstRes.status === 200) return firstRes;
  if (
    !rangeInfo ||
    rangeInfo.start !== 0 ||
    rangeInfo.end < 0 ||
    rangeInfo.end > Math.min(chunkSize - 1, rangeInfo.total - 1) ||
    !firstRes.body
  ) {
    await firstRes.body?.cancel();
    throw new Error("Invalid YouTube Music initial range");
  }

  const contentType = firstRes.headers.get("content-type") ?? "audio/mp4";
  const responseHeaders = new Headers();
  responseHeaders.set("content-type", contentType);
  responseHeaders.set("content-length", String(rangeInfo.total));

  // 单片已覆盖完整文件，直接包装为 200 响应
  if (rangeInfo.end + 1 >= rangeInfo.total) {
    return new Response(firstRes.body, { status: 200, headers: responseHeaders });
  }

  const firstBody = firstRes.body;
  let nextOffset = rangeInfo.end + 1;
  const { total } = rangeInfo;
  const stream = Readable.from(
    (async function* () {
      yield* Readable.fromWeb(firstBody as never);

      while (nextOffset < total) {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new Error("aborted");
        }
        await sleepWithAbort(paceMs, options.signal);

        const chunkEnd = Math.min(nextOffset + chunkSize - 1, total - 1);
        let chunkRes: Response | null = null;
        let chunkErr: unknown;

        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES; attempt++) {
          try {
            const res = await fetchTrustedYTMusicStream(usedUrl, {
              headers: { ...baseHeaders, Range: `bytes=${nextOffset}-${chunkEnd}` },
              signal: options.signal,
            });
            const range = parseContentRange(res.headers.get("content-range"));
            if (
              res.status === 206 &&
              range?.start === nextOffset &&
              range.end === chunkEnd &&
              range.total === total &&
              res.headers.get("content-type") === firstRes.headers.get("content-type")
            ) {
              chunkRes = res;
              break;
            }
            await res.body?.cancel().catch(() => {});
            chunkErr = new Error(`HTTP ${res.status}`);
          } catch (err) {
            chunkErr = err;
            if (options.signal?.aborted) throw err;
          }
        }

        if (!chunkRes?.body) {
          throw chunkErr ?? new Error("Failed to fetch YTMusic range chunk");
        }
        yield* Readable.fromWeb(chunkRes.body as never);
        nextOffset = chunkEnd + 1;
      }
    })(),
    { objectMode: false, signal: options.signal },
  );
  stream.on("close", () => void firstBody.cancel().catch(() => {}));
  const body = Readable.toWeb(stream, {
    strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
  }) as ReadableStream<Uint8Array>;
  return new Response(body, { status: 200, headers: responseHeaders });
};

/**
 * 启动按需本机回环代理服务器，隔离 YTM 音频流代理策略，避免修改全局原生引擎代理
 * @returns 监听端口号
 */
const ensureRelayServer = async (): Promise<number> => {
  if (relayPort !== null) return relayPort;
  if (relayStartPromise) return relayStartPromise;

  relayStartPromise = new Promise<number>((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      let release: (() => void) | undefined;
      try {
        const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
        if (parsed.searchParams.get("token") !== secretToken) {
          res.writeHead(403).end();
          return;
        }
        const id = parsed.pathname.replace(/^\/stream\//, "");
        const entry = registeredStreams.get(id);
        if (!entry) {
          res.writeHead(404).end();
          return;
        }

        const controller = new AbortController();
        res.on("close", () => controller.abort());
        if (entry.videoId)
          release = await acquireYTMusicTransfer(entry.videoId, controller.signal, "playback");

        const upstreamHeaders: Record<string, string> = {
          ...buildYTMusicPlaybackHeaders(entry.clientId),
        };
        if (typeof req.headers.range === "string") {
          upstreamHeaders.Range = req.headers.range;
        }

        const upstream = await fetchTrustedYTMusicStreamWithFallbacks(entry.urls, {
          method: req.method === "HEAD" ? "HEAD" : "GET",
          headers: upstreamHeaders,
          signal: controller.signal,
        });

        const forwardHeaders: Record<string, string> = {};
        for (const header of ["content-type", "content-length", "content-range", "accept-ranges"]) {
          const val = upstream.headers.get(header);
          if (val) forwardHeaders[header] = val;
        }
        res.writeHead(upstream.status, forwardHeaders);

        if (req.method === "HEAD" || !upstream.body) {
          res.end();
          return;
        }

        await pipeline(Readable.fromWeb(upstream.body as never), res);
      } catch {
        if (!res.headersSent && !res.destroyed) res.writeHead(502);
        res.end();
      } finally {
        release?.();
      }
    });

    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind YTMusic stream relay"));
        return;
      }
      relayServer = server;
      relayPort = addr.port;
      resolve(addr.port);
    });
  }).finally(() => {
    relayStartPromise = null;
  });

  return relayStartPromise;
};

/**
 * 为 YouTube Music 音频直链分配本机回环中转 URL，消除原生引擎全局代理竞态
 * @param primaryUrl - 主音频直链
 * @param fallbacks - 可选备选直链
 * @param videoId - 主进程当前曲目身份
 * @returns 本机回环 URL
 */
export const createYTMusicStreamRelayUrl = async (
  primaryUrl: string,
  fallbacks: readonly string[] = [],
  videoId?: string,
): Promise<string> => {
  const cached = streamMetaCache.get(primaryUrl);
  const urls = Array.from(
    new Set(
      [primaryUrl, ...fallbacks, ...(cached?.fallbacks ?? [])].filter(isTrustedAudioStreamUrl),
    ),
  );
  if (urls.length === 0) {
    throw new Error("Blocked untrusted YouTube Music media URL");
  }
  const port = await ensureRelayServer();
  const id = crypto.randomBytes(12).toString("hex");
  if (registeredStreams.size >= MAX_REGISTERED_STREAMS) {
    const oldest = registeredStreams.keys().next().value;
    if (oldest !== undefined) registeredStreams.delete(oldest);
  }
  registeredStreams.set(id, {
    urls,
    clientId: cached?.clientId,
    videoId: videoId ?? cached?.videoId,
  });
  return `http://127.0.0.1:${port}/stream/${id}?token=${secretToken}`;
};

/**
 * 按注册的备选流列表发起受信任媒体流请求，供缓存层在主链失败时自动切换备选流
 * @param primaryUrl - 主音频直链
 * @param init - 请求参数与取消信号
 * @returns 上游成功响应
 */
export const fetchTrustedYTMusicStreamAutoFallback = async (
  primaryUrl: string,
  init: { method?: string; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<Response> => {
  const cached = streamMetaCache.get(primaryUrl);
  const urls = Array.from(new Set([primaryUrl, ...(cached?.fallbacks ?? [])]));
  return fetchTrustedYTMusicStreamWithFallbacks(urls, {
    ...init,
    headers: { ...buildYTMusicPlaybackHeaders(cached?.clientId), ...init.headers },
  });
};

/**
 * 关闭本机回环代理服务器并清空已注册流映射
 */
export const closeYTMusicStreamRelay = (): void => {
  registeredStreams.clear();
  relayPort = null;
  relayServer?.close();
  relayServer = null;
};
