import http from "node:http";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { acquireYTMusicTransfer } from "./transfer";
import { fetchWithYTMusicProxy } from "@main/utils/proxy";
import { coreLog } from "@main/utils/logger";
import type { YTMPlaybackFormat } from "@shared/types/platform/ytmusic";
import { YTM_CLIENTS } from "./config";
import { getYTMusicStreamExpiry, isTrustedAudioStreamUrl } from "./stream";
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
const RELAY_CHUNK_BYTES = 1024 * 1024;
const RELAY_BLOCK_BYTES = 64 * 1024;
const RELAY_CHUNK_TIMEOUT_MS = 12_000;

interface StreamEntry {
  urls: string[];
  chunkSize: number;
  representation?: RelayRepresentation;
  alignedRanges?: boolean;
  bodyFailure?: RelayError;
  itag?: number;
  mimeType?: string;
  preferredUrl?: string;
  expiresAt?: number;
  contentLength?: number;
  videoId?: string;
  clientId?: YTMClientId;
}

export interface YTMusicStreamMeta {
  fallbacks: string[];
  playbackFormat?: YTMPlaybackFormat;
  mimeType?: string;
  contentLength?: number;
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
  meta: Omit<YTMusicStreamMeta, "fallbacks"> & { fallbacks?: string[] },
): void => {
  if (!isTrustedAudioStreamUrl(primaryUrl)) return;
  if (streamMetaCache.size >= MAX_STREAM_META_ENTRIES) {
    const oldest = streamMetaCache.keys().next().value;
    if (oldest !== undefined) streamMetaCache.delete(oldest);
  }
  streamMetaCache.set(primaryUrl, {
    fallbacks: (meta.fallbacks ?? []).filter(isTrustedAudioStreamUrl),
    playbackFormat: meta.playbackFormat,
    mimeType: meta.mimeType,
    contentLength: meta.contentLength,
    expiresAt: meta.expiresAt,
    clientId: meta.clientId,
    videoId: meta.videoId,
    level: meta.level,
    preferContainer: meta.preferContainer,
  });
};

/**
 * 查询指定歌曲的已解析媒体格式，确保返回值只对应此次选中的直链
 * @param videoId - 当前歌曲 ID
 * @param url - 已取址的媒体链接
 * @returns 已登记的格式元数据
 */
export const getYTMusicPlaybackFormat = (
  videoId: string,
  url: string,
): YTMPlaybackFormat | undefined => {
  const meta = streamMetaCache.get(url);
  return meta?.videoId === videoId ? meta.playbackFormat : undefined;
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
  if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total) {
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
  const expiry = getYTMusicStreamExpiry(initialUrl, meta?.expiresAt);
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

interface RelayOptions {
  method?: "GET" | "HEAD";
  range?: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

interface RelayRepresentation {
  url: string;
  finalUrl: string;
  total: number;
  type: string | null;
  etag: string | null;
}

interface RelayRangeChunk {
  representation: RelayRepresentation;
  end: number;
  bytes: Uint8Array | null;
}

class RelayError extends Error {
  /**
   * 保存可映射到本机 HTTP 响应的错误分类及请求范围
   * @param status - 中转应答状态
   * @param kind - 供错误诊断使用的分类
   * @param range - 本次上游请求范围
   * @param retryAfter - 上游建议的等待时间
   * @param unsatisfiedRange - 416 响应携带的已知总长度
   */
  constructor(
    readonly status: number,
    readonly kind: string,
    readonly range?: string,
    readonly retryAfter?: string,
    readonly unsatisfiedRange?: string,
  ) {
    super("YouTube Music relay " + kind + " (HTTP " + status + ")" + (range ? " " + range : ""));
  }
}

/**
 * 读取可跨候选比较的强 ETag
 * @param value - 上游返回的 ETag
 * @returns 合法的强 ETag 或 null
 */
const strongETag = (value: string | null): string | null =>
  value && /^"[^"\s]*"$/.test(value) ? value : null;

/**
 * 判断直链参数是否声明同一个媒体 ID 和 itag
 * @param primary - 主直链
 * @param candidate - 待核对的备选直链
 * @returns 是否有足够的媒体标识用于尝试备选链
 */
const sameSignedRepresentation = (primary: string, candidate: string): boolean => {
  const a = new URL(primary).searchParams;
  const b = new URL(candidate).searchParams;
  const itag = a.get("itag");
  return Boolean(a.get("id") && a.get("id") === b.get("id") && itag && itag === b.get("itag"));
};

/**
 * 仅保留由同一取址响应或直链参数证明归属的候选
 * @param urls - 首项为主直链
 * @returns 按优先级保留的受信任候选
 */
const relayCandidates = (urls: readonly string[]): string[] => {
  const [primary, ...others] = urls;
  if (!isTrustedAudioStreamUrl(primary)) throw new RelayError(502, "invalid-media-url");
  const known = streamMetaCache.get(primary)?.fallbacks ?? [];
  return [
    ...new Set([
      primary,
      ...others.filter(
        (url) =>
          isTrustedAudioStreamUrl(url) &&
          (known.includes(url) || sameSignedRepresentation(primary, url)),
      ),
    ]),
  ];
};

/**
 * 在返回给解码器之前校验单片的完整字节数
 * @param body - 上游 206 响应流
 * @param expected - Content-Range 声明的字节数
 * @param range - 请求范围，供错误定位
 * @returns 完整分片
 */
const readRelayChunk = async (
  body: ReadableStream<Uint8Array>,
  expected: number,
  range: string,
): Promise<Uint8Array> => {
  const bytes = new Uint8Array(expected);
  const reader = body.getReader();
  let length = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (length + value.byteLength > expected)
        throw new RelayError(502, "invalid-body-length", range);
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    if (!completed) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (length !== expected) throw new RelayError(502, "invalid-body-length", range);
  return bytes;
};

/**
 * 请求并验证单片，403 时在同一直链缩小范围并尝试对齐读取
 * @param entry - 当前 relay 的候选及已确认表示
 * @param url - 本次使用的同表示候选
 * @param start - 分片起始偏移
 * @param end - 可取的最后字节
 * @param metadataOnly - 是否仅用 206 响应头确认元数据
 * @param options - 上游请求头与取消信号
 * @returns 校验完成的分片与表示
 */
const requestRelayChunk = async (
  entry: StreamEntry,
  url: string,
  start: number,
  end: number,
  metadataOnly: boolean,
  options: RelayOptions,
): Promise<RelayRangeChunk> => {
  const expiry = getYTMusicStreamExpiry(url, entry.expiresAt);
  if (Number.isNaN(expiry)) throw new RelayError(502, "invalid-expiry");
  const initialEnd = end;
  const timeout = AbortSignal.timeout(RELAY_CHUNK_TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const total = entry.representation?.total ?? entry.contentLength;
  let aligned = entry.alignedRanges === true;
  for (;;) {
    const requestStart = aligned ? start - (start % RELAY_BLOCK_BYTES) : start;
    const requestEnd = aligned
      ? Math.min(requestStart + RELAY_BLOCK_BYTES - 1, (total ?? Infinity) - 1)
      : end;
    const range = "bytes=" + requestStart + "-" + requestEnd;
    if (Date.now() >= expiry) throw new RelayError(403, "expired", range);
    try {
      const res = await fetchTrustedYTMusicStream(url, {
        headers: { ...options.headers, Range: range, "Accept-Encoding": "identity" },
        signal,
      });
      if (res.status !== 206) {
        await res.body?.cancel().catch(() => {});
        const span = end - start + 1;
        if (res.status === 403 && !aligned) {
          if (span > RELAY_BLOCK_BYTES) {
            end = start + Math.max(RELAY_BLOCK_BYTES, Math.floor(span / 2)) - 1;
            continue;
          }
          // 缩小长度后起点仍可能跨块，改取所在的完整上游块再裁出解码器需要的区间
          if (
            ((total ?? 0) > RELAY_BLOCK_BYTES || span === RELAY_BLOCK_BYTES) &&
            (start % RELAY_BLOCK_BYTES !== 0 || span !== RELAY_BLOCK_BYTES)
          ) {
            aligned = true;
            continue;
          }
        }
        if (res.status < 400 || res.status > 599) {
          throw new RelayError(502, "invalid-range-response", range);
        }
        const retryAfter = res.headers.get("retry-after");
        const unsatisfiedRange = res.headers.get("content-range");
        throw new RelayError(
          res.status,
          "upstream-http",
          range,
          retryAfter &&
            (/^\d{1,10}$/.test(retryAfter) || new Date(retryAfter).toUTCString() === retryAfter)
            ? retryAfter
            : undefined,
          res.status === 416 && unsatisfiedRange && /^bytes \*\/\d+$/.test(unsatisfiedRange)
            ? unsatisfiedRange
            : undefined,
        );
      }

      const parsed = parseContentRange(res.headers.get("content-range"));
      const length = res.headers.get("content-length");
      const encoding = res.headers.get("content-encoding");
      if (
        !parsed ||
        parsed.start !== requestStart ||
        parsed.end < start ||
        parsed.end > requestEnd ||
        (length !== null && Number(length) !== parsed.end - requestStart + 1) ||
        (encoding !== null && encoding.toLowerCase() !== "identity") ||
        !res.body
      ) {
        await res.body?.cancel().catch(() => {});
        throw new RelayError(502, "invalid-content-range", range);
      }

      const representation = {
        url,
        finalUrl: res.url || url,
        total: parsed.total,
        type: res.headers.get("content-type"),
        etag: res.headers.get("etag"),
      };
      try {
        verifyRelayRepresentation(entry, representation, range);
      } catch (error) {
        await res.body.cancel().catch(() => {});
        throw error;
      }

      const chunkEnd = Math.min(end, parsed.end);
      let bytes: Uint8Array | null = null;
      if (metadataOnly) await res.body.cancel().catch(() => {});
      else {
        const block = await readRelayChunk(res.body, parsed.end - requestStart + 1, range);
        bytes = block.subarray(start - requestStart, chunkEnd - requestStart + 1);
      }
      options.signal?.throwIfAborted();
      // 校验读取分片期间由 HEAD 或另一 GET 固定的表示
      verifyRelayRepresentation(entry, representation, range);
      entry.representation ??= representation;
      entry.preferredUrl = url;
      if (aligned) {
        entry.alignedRanges = true;
        entry.chunkSize = Math.min(entry.chunkSize, RELAY_BLOCK_BYTES);
      } else if (end < initialEnd) {
        entry.chunkSize = Math.min(entry.chunkSize, end - start + 1);
      }
      return { representation, end: chunkEnd, bytes };
    } catch (error) {
      options.signal?.throwIfAborted();
      if (error instanceof RelayError) throw error;
      if (timeout.aborted || (error instanceof Error && error.name === "TimeoutError")) {
        throw new RelayError(504, "timeout", range);
      }
      throw new RelayError(502, "transport", range);
    }
  }
};

/**
 * 核对直属、重定向及备用 CDN 是否返回同一对象
 * @param entry - 已固定表示的 relay
 * @param next - 当前上游的表示
 * @param range - 当前请求的范围
 */
const verifyRelayRepresentation = (
  entry: StreamEntry,
  next: RelayRepresentation,
  range: string,
): void => {
  const pinned = entry.representation;
  const signedItag = new URL(next.url).searchParams.get("itag");
  const expectedItag = entry.itag?.toString() ?? signedItag;
  const receivedItag = new URL(next.finalUrl).searchParams.get("itag");
  const type = next.type?.split(";")[0].trim().toLowerCase();
  if (
    (entry.contentLength !== undefined && next.total !== entry.contentLength) ||
    (expectedItag &&
      ((signedItag && expectedItag !== signedItag) ||
        (receivedItag && expectedItag !== receivedItag))) ||
    (entry.mimeType && type && type !== "application/octet-stream" && entry.mimeType !== type) ||
    (next.url !== entry.urls[0] && !strongETag(next.etag)) ||
    (pinned &&
      (pinned.total !== next.total ||
        pinned.type !== next.type ||
        pinned.etag !== next.etag ||
        ((pinned.url !== next.url || pinned.finalUrl !== next.finalUrl) &&
          !strongETag(pinned.etag))))
  ) {
    throw new RelayError(502, "representation-mismatch", range);
  }
};

/**
 * 优先用固定直链打开分片，仅在可验证时尝试同表示备用链
 * @param entry - relay 注册项
 * @param start - 起始偏移
 * @param end - 结束偏移
 * @param metadataOnly - 是否仅取元数据
 * @param options - 上游请求参数
 * @returns 校验完成的分片
 */
const openRelayChunk = async (
  entry: StreamEntry,
  start: number,
  end: number,
  metadataOnly: boolean,
  options: RelayOptions,
): Promise<RelayRangeChunk> => {
  options.signal?.throwIfAborted();
  const current = entry.preferredUrl ?? entry.urls[0];
  try {
    return await requestRelayChunk(entry, current, start, end, metadataOnly, options);
  } catch (error) {
    if (
      !(error instanceof RelayError) ||
      ![401, 403, 404, 410, 502, 503, 504].includes(error.status) ||
      error.kind === "timeout" ||
      (entry.representation && !strongETag(entry.representation.etag))
    ) {
      throw error;
    }
    for (const candidate of entry.urls) {
      if (candidate === current) continue;
      try {
        return await requestRelayChunk(entry, candidate, start, end, metadataOnly, options);
      } catch (candidateError) {
        options.signal?.throwIfAborted();
        if (candidateError instanceof RelayError && candidateError.kind === "timeout") break;
      }
    }
    throw error;
  }
};

/**
 * 使用有界的上游 206 组装原生 GET、HEAD 及单段 seek，注册项共享已确认的表示
 * @param entry - 当前 relay 注册项
 * @param options - 本机请求的方法、字节范围、媒体请求头与取消信号
 * @returns 本机 HTTP 响应
 */
const serveRelayRange = async (entry: StreamEntry, options: RelayOptions): Promise<Response> => {
  if (entry.bodyFailure) throw entry.bodyFailure;
  const controller = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, controller.signal])
    : controller.signal;
  const upstream = { ...options, signal };
  const head = options.method === "HEAD";
  const range = head ? undefined : options.range;
  const match = range ? /^bytes=(\d+)-(\d*)$|^bytes=-(\d+)$/i.exec(range) : null;
  const suffix = match?.[3] === undefined ? undefined : Number(match[3]);
  let start = Number(match?.[1] ?? 0);
  const limit = match?.[2] ? Number(match[2]) : Number.MAX_SAFE_INTEGER;
  if (
    (range && !match) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(limit) ||
    limit < start ||
    (suffix !== undefined && (!Number.isSafeInteger(suffix) || suffix <= 0))
  ) {
    throw new RelayError(
      416,
      "invalid-seek-range",
      undefined,
      undefined,
      entry.representation ? "bytes */" + entry.representation.total : undefined,
    );
  }

  if (head || (suffix !== undefined && !entry.representation)) {
    await openRelayChunk(entry, 0, 0, true, upstream);
  }
  const pinned = entry.representation;
  if (suffix !== undefined && pinned) start = Math.max(0, pinned.total - suffix);
  const knownTotal = pinned?.total ?? entry.contentLength;
  if (knownTotal !== undefined && start >= knownTotal) {
    throw new RelayError(416, "unsatisfiable-range", undefined, undefined, "bytes */" + knownTotal);
  }
  const first = head
    ? undefined
    : await openRelayChunk(
        entry,
        start,
        Math.min(limit, (knownTotal ?? Infinity) - 1, start + (entry.chunkSize - 1)),
        false,
        upstream,
      );
  const { total, type, etag } = first?.representation ?? pinned!;
  const end = Math.min(limit, total - 1);
  const headers = new Headers({
    "content-type": type ?? entry.mimeType ?? "audio/mp4",
    "content-length": String(end - start + 1),
    "accept-ranges": "bytes",
  });
  if (etag) headers.set("etag", etag);
  if (range) headers.set("content-range", "bytes " + start + "-" + end + "/" + total);
  if (!first) return new Response(null, { status: 200, headers });

  let initialBytes = first.bytes;
  let offset = first.end + 1;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(stream) {
        signal.throwIfAborted();
        if (initialBytes) {
          stream.enqueue(initialBytes);
          initialBytes = null;
        } else if (offset <= end) {
          try {
            const chunk = await openRelayChunk(
              entry,
              offset,
              Math.min(end, offset + entry.chunkSize - 1),
              false,
              upstream,
            );
            if (!signal.aborted) stream.enqueue(chunk.bytes!);
            offset = chunk.end + 1;
          } catch (error) {
            // 已发送响应头时只能截断传输，随后的原生重连直接收到拒绝并触发重新取址
            if (error instanceof RelayError && [401, 403, 404, 410].includes(error.status)) {
              entry.bodyFailure ??= error;
            }
            throw error;
          }
        }
        if (offset > end && !signal.aborted) stream.close();
      },
      cancel() {
        controller.abort();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { status: range ? 206 : 200, headers });
};

/**
 * 为独立的原生 Range 请求组装 206 响应
 * @param urls - 主直链和同表示候选
 * @param options - 字节范围、上游请求头、取消信号和测试分片大小
 * @returns 带完整 Range 语义的响应
 */
export const fetchYTMusicSeekRange = async (
  urls: readonly string[],
  options: RelayOptions & { range: string; chunkSize?: number },
): Promise<Response> => {
  const chunkSize = options.chunkSize ?? RELAY_CHUNK_BYTES;
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0 || chunkSize > RELAY_CHUNK_BYTES) {
    throw new RelayError(502, "invalid-seek-chunk-size");
  }
  return serveRelayRange({ urls: relayCandidates(urls), chunkSize }, options);
};

/**
 * 为独立的 relay 请求构造 GET、HEAD 或 206 响应
 * @param urls - 主直链和同表示候选
 * @param options - 原生请求参数
 * @returns 校验后的媒体响应
 */
export const fetchYTMusicRelayResponse = async (
  urls: readonly string[],
  options: RelayOptions = {},
): Promise<Response> =>
  serveRelayRange({ urls: relayCandidates(urls), chunkSize: RELAY_CHUNK_BYTES }, options);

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
        const upstream = await serveRelayRange(entry, {
          method: req.method,
          range: typeof req.headers.range === "string" ? req.headers.range : undefined,
          headers: upstreamHeaders,
          signal: controller.signal,
        });

        const forwardHeaders: Record<string, string> = {};
        for (const header of [
          "content-type",
          "content-length",
          "content-range",
          "accept-ranges",
          "etag",
        ]) {
          const val = upstream.headers.get(header);
          if (val) forwardHeaders[header] = val;
        }
        res.writeHead(upstream.status, forwardHeaders);

        if (req.method === "HEAD" || !upstream.body) {
          res.end();
          return;
        }

        await pipeline(Readable.fromWeb(upstream.body as never), res);
      } catch (error) {
        const failure = error instanceof RelayError ? error : undefined;
        if (failure) {
          coreLog.warn(
            "[ytmusic] relay " +
              (res.headersSent ? "body" : "open") +
              " failed: " +
              failure.message,
          );
        }
        if (!res.headersSent && !res.destroyed) {
          const headers: Record<string, string> = {};
          if (failure) {
            headers["X-YTMusic-Relay-Error"] = failure.kind;
            if (failure.unsatisfiedRange) headers["Content-Range"] = failure.unsatisfiedRange;
            if (failure.retryAfter) headers["Retry-After"] = failure.retryAfter;
          }
          res.writeHead(failure?.status ?? 502, headers).end();
        } else if (!res.destroyed) {
          res.destroy();
        }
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
  const urls = relayCandidates([primaryUrl, ...fallbacks, ...(cached?.fallbacks ?? [])]);
  const port = await ensureRelayServer();
  const id = crypto.randomBytes(12).toString("hex");
  if (registeredStreams.size >= MAX_REGISTERED_STREAMS) {
    const oldest = registeredStreams.keys().next().value;
    if (oldest !== undefined) registeredStreams.delete(oldest);
  }
  registeredStreams.set(id, {
    urls,
    chunkSize: RELAY_CHUNK_BYTES,
    expiresAt: cached?.expiresAt,
    contentLength: cached?.contentLength,
    itag: cached?.playbackFormat?.itag,
    mimeType: cached?.mimeType?.split(";")[0].trim().toLowerCase(),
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
