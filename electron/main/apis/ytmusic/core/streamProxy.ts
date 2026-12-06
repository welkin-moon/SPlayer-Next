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
  let chunkSize = options.chunkSize ?? DEFAULT_RANGE_CHUNK_BYTES;
  const minChunkSize = Math.min(chunkSize, 64 * 1024);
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
    const candidates = [url];
    let lastStatus = 0;
    let lastError: unknown = new Error("No YouTube Music stream URL provided");

    for (const candidate of candidates) {
      let attemptSize = chunkSize;
      while (true) {
        try {
          const res = await fetchTrustedYTMusicStream(candidate, {
            headers: { ...baseHeaders, Range: "bytes=0-" + (attemptSize - 1) },
            signal: options.signal,
          });
          if (res.ok || res.status === 206) {
            chunkSize = attemptSize;
            return { res, usedUrl: candidate, headers: baseHeaders };
          }
          lastStatus = res.status;
          await res.body?.cancel().catch(() => {});
          lastError = new Error("HTTP " + res.status);
          // Some googlevideo signed URLs accept only 64 KiB bounded requests.
          // Shrink ordinary byte ranges before classifying a 403 as unavailable.
          if (res.status === 403 && attemptSize > minChunkSize && !options.refreshUrl) {
            attemptSize = Math.max(minChunkSize, Math.floor(attemptSize / 2));
            continue;
          }
        } catch (err) {
          lastError = err;
          if (options.signal?.aborted) throw err;
        }
        break;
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

        let chunkEnd = Math.min(nextOffset + chunkSize - 1, total - 1);
        let chunkRes: Response | null = null;
        let chunkErr: unknown;

        for (let attempt = 0; attempt <= MAX_CHUNK_RETRIES;) {
          try {
            const res = await fetchTrustedYTMusicStream(usedUrl, {
              headers: { ...baseHeaders, Range: "bytes=" + nextOffset + "-" + chunkEnd },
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
            chunkErr = new Error("HTTP " + res.status);
            if (res.status === 403 && chunkSize > minChunkSize) {
              chunkSize = Math.max(minChunkSize, Math.floor(chunkSize / 2));
              chunkEnd = Math.min(nextOffset + chunkSize - 1, total - 1);
              continue;
            }
          } catch (err) {
            chunkErr = err;
            if (options.signal?.aborted) throw err;
          }
          attempt++;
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
 * 原生引擎 seek 可能使用 bytes=N- 或跨度大于 CDN 上限的请求。
 * 优先 1 MiB，有些 CDN 拒绝时逐级降至 64 KiB，再把数据包装成标准 206。
 */
export const fetchYTMusicSeekRange = async (
  urls: readonly string[],
  options: {
    range: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    chunkSize?: number;
  },
): Promise<Response> => {
  const match = /^bytes=(\d+)-(\d*)$/i.exec(options.range);
  const suffix = /^bytes=-(\d+)$/i.exec(options.range);
  let chunkSize = options.chunkSize ?? 1024 * 1024;
  const minChunkSize = Math.min(chunkSize, 64 * 1024);
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > 1024 * 1024) {
    throw new Error("Invalid YouTube Music seek chunk size");
  }
  if (!match && !suffix) throw new Error("Invalid YouTube Music seek Range");
  let start = match ? Number(match[1]) : 0;
  const limit = match && match[2] ? Number(match[2]) : undefined;
  if (
    !Number.isSafeInteger(start) ||
    (limit !== undefined && (!Number.isSafeInteger(limit) || limit < start))
  ) {
    throw new Error("Invalid YouTube Music seek Range");
  }
  if (suffix) {
    const size = Number(suffix[1]);
    if (!Number.isSafeInteger(size) || size <= 0) {
      throw new Error("Invalid YouTube Music suffix Range");
    }
    const probe = await fetchTrustedYTMusicStreamWithFallbacks(urls, {
      method: "GET",
      headers: { ...options.headers, Range: "bytes=0-0" },
      signal: options.signal,
    });
    const probeRange = parseContentRange(probe.headers.get("content-range"));
    await probe.body?.cancel().catch(() => {});
    if (probe.status !== 206 || !probeRange || probeRange.start !== 0) {
      throw new Error("Invalid YouTube Music suffix metadata");
    }
    start = Math.max(0, probeRange.total - size);
  }
  const requestAdaptiveRange = async (
    offset: number,
    upperBound: number,
  ): Promise<{ response: Response; last: number }> => {
    let last = upperBound;
    while (true) {
      try {
        const response = await fetchTrustedYTMusicStreamWithFallbacks(urls, {
          method: "GET",
          headers: { ...options.headers, Range: "bytes=" + offset + "-" + last },
          signal: options.signal,
        });
        return { response, last };
      } catch (error) {
        // The multi-URL helper rejects HTTP 403, rather than returning a Response.
        if (
          options.signal?.aborted ||
          !(error instanceof Error) ||
          error.message !== "HTTP 403" ||
          chunkSize <= minChunkSize
        ) {
          throw error;
        }
        chunkSize = Math.max(minChunkSize, Math.floor(chunkSize / 2));
        last = Math.min(upperBound, offset + chunkSize - 1);
      }
    }
  };

  const firstEnd = Math.min(limit ?? Number.MAX_SAFE_INTEGER, start + chunkSize - 1);
  const { response: first, last: firstActualEnd } = await requestAdaptiveRange(start, firstEnd);
  const initialRange = parseContentRange(first.headers.get("content-range"));
  if (
    first.status !== 206 ||
    !initialRange ||
    initialRange.start !== start ||
    initialRange.end > firstActualEnd ||
    !first.body
  ) {
    await first.body?.cancel().catch(() => {});
    throw new Error("Invalid YouTube Music seek response Range");
  }
  const end = Math.min(limit ?? initialRange.total - 1, initialRange.total - 1);
  const totalLength = end - start + 1;
  if (totalLength <= 0) {
    await first.body.cancel().catch(() => {});
    throw new Error("Invalid YouTube Music seek length");
  }
  const headers = new Headers({
    "content-type": first.headers.get("content-type") ?? "audio/mp4",
    "content-length": String(totalLength),
    "content-range": "bytes " + start + "-" + end + "/" + initialRange.total,
    "accept-ranges": "bytes",
  });
  const firstBody = first.body;
  const wholeLength = initialRange.total;
  let offset = initialRange.end + 1;
  const stream = Readable.from(
    (async function* () {
      yield* Readable.fromWeb(firstBody as never);
      while (offset <= end) {
        const last = Math.min(end, offset + chunkSize - 1);
        const { response, last: actualLast } = await requestAdaptiveRange(offset, last);
        const chunkRange = parseContentRange(response.headers.get("content-range"));
        if (
          response.status !== 206 ||
          !chunkRange ||
          chunkRange.start !== offset ||
          chunkRange.end > actualLast ||
          chunkRange.total !== wholeLength ||
          !response.body
        ) {
          await response.body?.cancel().catch(() => {});
          throw new Error("Invalid YouTube Music follow-up seek Range");
        }
        yield* Readable.fromWeb(response.body as never);
        offset = chunkRange.end + 1;
      }
    })(),
    { objectMode: false, signal: options.signal },
  );
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
    status: 206,
    headers,
  });
};

/**
 * 原生引擎可能使用普通 GET、HEAD 或无界的 bytes=0-。部分 YouTube 客户端
 * 只接受含结束位置的 Range，因此首播使用已经验证的有界分块重组路径。
 */
export const fetchYTMusicRelayResponse = async (
  urls: readonly string[],
  options: {
    method?: "GET" | "HEAD";
    range?: string;
    headers?: Record<string, string>;
    signal?: AbortSignal;
  } = {},
): Promise<Response> => {
  if (urls.length === 0) throw new Error("No YouTube Music stream URLs");
  if (options.method === "HEAD") {
    // 只用一个字节查询完整长度，避免向上游发送无 Range 的 HEAD。
    const probe = await fetchTrustedYTMusicStreamWithFallbacks(urls, {
      method: "GET",
      headers: { ...options.headers, Range: "bytes=0-0" },
      signal: options.signal,
    });
    const range = parseContentRange(probe.headers.get("content-range"));
    await probe.body?.cancel().catch(() => {});
    if (probe.status !== 206 || !range || range.start !== 0) {
      throw new Error("Invalid YouTube Music HEAD metadata response");
    }
    return new Response(null, {
      status: 200,
      headers: {
        "content-type": probe.headers.get("content-type") ?? "audio/mp4",
        "content-length": String(range.total),
        "accept-ranges": "bytes",
      },
    });
  }
  if (!options.range || /^bytes=0-$/i.test(options.range)) {
    // iOS 签名直链可能仅支持 64 KiB 的有界字节请求。动态缩小分片，
    // 再按原生解码器请求恢复 HTTP Range 语义，避免 RangeUnavailable。
    const stream = await fetchYTMusicDownloadStream(urls[0], {
      signal: options.signal,
      chunkSize: 1024 * 1024,
      paceMs: 0,
    });
    const responseHeaders = new Headers(stream.headers);
    responseHeaders.set("accept-ranges", "bytes");
    if (!options.range) return new Response(stream.body, { status: 200, headers: responseHeaders });
    const fullLength = Number(responseHeaders.get("content-length"));
    if (!Number.isSafeInteger(fullLength) || fullLength <= 0) {
      await stream.body?.cancel().catch(() => {});
      throw new Error("Invalid YouTube Music reconstructed audio length");
    }
    responseHeaders.set("content-range", "bytes 0-" + (fullLength - 1) + "/" + fullLength);
    return new Response(stream.body, { status: 206, headers: responseHeaders });
  }
  return fetchYTMusicSeekRange(urls, {
    range: options.range,
    headers: options.headers,
    signal: options.signal,
  });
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
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { Allow: "GET, HEAD" }).end();
          return;
        }
        const upstream = await fetchYTMusicRelayResponse(entry.urls, {
          method: req.method,
          range: typeof req.headers.range === "string" ? req.headers.range : undefined,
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
