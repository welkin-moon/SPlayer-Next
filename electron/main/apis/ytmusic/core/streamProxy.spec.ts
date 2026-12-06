// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithYTMusicProxy: vi.fn(),
  relayWarn: vi.fn(),
}));

vi.mock("@main/utils/proxy", () => ({
  fetchWithYTMusicProxy: mocks.fetchWithYTMusicProxy,
}));
vi.mock("@main/utils/logger", () => ({
  coreLog: { warn: mocks.relayWarn },
}));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: () => ({}),
  saveSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));

import { resolveExtension } from "@main/utils/filename";
import { isAudioFile } from "@shared/utils/audioFile";
import { YTM_CLIENTS } from "./config";
import {
  closeYTMusicStreamRelay,
  createYTMusicStreamRelayUrl,
  fetchTrustedYTMusicStream,
  fetchTrustedYTMusicStreamWithFallbacks,
  fetchYTMusicDownloadStream,
  fetchYTMusicRelayResponse,
  fetchYTMusicSeekRange,
  getYTMusicPlaybackFormat,
  rememberYTMusicStreamMeta,
} from "./streamProxy";

const CDN1 = "https://rr1---sn-a.googlevideo.com/videoplayback?id=1";
const CDN2 = "https://rr2---sn-b.googlevideo.com/videoplayback?id=2";
const CDN_FRESH = "https://rr3---sn-c.googlevideo.com/videoplayback?id=fresh";

describe("ytmusic streamProxy redirect allowlist, fallback & playback-emulated download", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("recognizes .webm / audio/webm in download filename resolution and local scanner", () => {
    expect(resolveExtension("webm", 'audio/webm; codecs="opus"', CDN1)).toBe(".webm");
    expect(resolveExtension(undefined, 'audio/webm; codecs="opus"', CDN1)).toBe(".webm");
    expect(isAudioFile("C:/Music/song.webm")).toBe(true);
  });

  it("blocks redirects to untrusted third-party hosts", async () => {
    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/payload" },
      }),
    );

    await expect(fetchTrustedYTMusicStream(CDN1)).rejects.toThrow("Blocked untrusted");
  });

  it("follows trusted googlevideo redirects and falls back to secondary URL on 403", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }))
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { location: `${CDN2}&redir=1` },
        }),
      )
      .mockResolvedValueOnce(new Response("audio-bytes", { status: 200 }));

    const res = await fetchTrustedYTMusicStreamWithFallbacks([CDN1, CDN2]);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("audio-bytes");
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledTimes(3);
  });

  it("downloads in playback-emulated Range chunks with matching client headers", async () => {
    rememberYTMusicStreamMeta(CDN1, {
      clientId: "IOS",
      expiresAt: Date.now() + 3_600_000,
    });

    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("HELLO_", {
          status: 206,
          headers: {
            "content-type": "audio/mp4",
            "content-range": "bytes 0-5/11",
          },
        }),
      )
      .mockResolvedValueOnce(
        new Response("WORLD", {
          status: 206,
          headers: {
            "content-type": "audio/mp4",
            "content-range": "bytes 6-10/11",
          },
        }),
      );

    const res = await fetchYTMusicDownloadStream(CDN1, { chunkSize: 6, paceMs: 0 });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("11");
    expect(await res.text()).toBe("HELLO_WORLD");

    expect(mocks.fetchWithYTMusicProxy).toHaveBeenNthCalledWith(
      1,
      CDN1,
      expect.objectContaining({
        headers: expect.objectContaining({
          "User-Agent": YTM_CLIENTS.IOS.userAgent,
          Range: "bytes=0-5",
        }),
      }),
    );
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenNthCalledWith(
      2,
      CDN1,
      expect.objectContaining({
        headers: expect.objectContaining({
          "User-Agent": YTM_CLIENTS.IOS.userAgent,
          Range: "bytes=6-10",
        }),
      }),
    );
  });

  it("serves native no-Range playback through bounded media requests", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("HELLO_", {
          status: 206,
          headers: { "content-range": "bytes 0-5/11", "content-type": "audio/mp4" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("WORLD", {
          status: 206,
          headers: { "content-range": "bytes 6-10/11", "content-type": "audio/mp4" },
        }),
      );
    const response = await fetchYTMusicRelayResponse([CDN1]);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("11");
    expect(await response.text()).toBe("HELLO_WORLD");
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map((call) => call[1].headers.Range)).toEqual([
      "bytes=0-1048575",
      "bytes=6-10",
    ]);
  });

  it("shrinks playback Range 403 from 1 MiB to 64 KiB without changing selected audio", async () => {
    for (let i = 0; i < 4; i++)
      mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(new Response(null, { status: 403 }));
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("HELLO_", {
          status: 206,
          headers: { "content-range": "bytes 0-5/11", "content-type": "audio/webm" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("WORLD", {
          status: 206,
          headers: { "content-range": "bytes 6-10/11", "content-type": "audio/webm" },
        }),
      );
    const res = await fetchYTMusicRelayResponse([CDN1], { range: "bytes=0-" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-10/11");
    expect(await res.text()).toBe("HELLO_WORLD");
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map((x) => x[1].headers.Range)).toEqual([
      "bytes=0-1048575",
      "bytes=0-524287",
      "bytes=0-262143",
      "bytes=0-131071",
      "bytes=0-65535",
      "bytes=6-10",
    ]);
  });

  it("reduces a later CDN chunk and keeps the complete stream byte-accurate", async () => {
    const chunk = 512 * 1024;
    const full = 1024 * 1024;
    const total = full + 3 * chunk;
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response(new Uint8Array(full), {
          status: 206,
          headers: { "content-range": "bytes 0-1048575/" + total, "content-type": "audio/webm" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    for (let i = 0; i < 3; i++) {
      const start = full + i * chunk;
      mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
        new Response(new Uint8Array(chunk), {
          status: 206,
          headers: {
            "content-range": "bytes " + start + "-" + (start + chunk - 1) + "/" + total,
            "content-type": "audio/webm",
          },
        }),
      );
    }
    const audio = await fetchYTMusicRelayResponse([CDN1]);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-length")).toBe(String(total));
    expect((await audio.arrayBuffer()).byteLength).toBe(total);
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map((call) => call[1].headers.Range)).toEqual([
      "bytes=0-1048575",
      "bytes=1048576-2097151",
      "bytes=1048576-1572863",
      "bytes=1572864-2097151",
      "bytes=2097152-2621439",
    ]);
  });

  it("shrinks a nonzero native seek Range and preserves HTTP 206", async () => {
    for (let i = 0; i < 4; i++)
      mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(new Response(null, { status: 403 }));
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("O_WORL", {
          status: 206,
          headers: { "content-range": "bytes 4-9/11", "content-type": "audio/webm" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("D", {
          status: 206,
          headers: { "content-range": "bytes 10-10/11", "content-type": "audio/webm" },
        }),
      );
    const res = await fetchYTMusicSeekRange([CDN1], { range: "bytes=4-" });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 4-10/11");
    expect(await res.text()).toBe("O_WORLD");
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map((x) => x[1].headers.Range)).toEqual([
      "bytes=4-1048579",
      "bytes=4-524291",
      "bytes=4-262147",
      "bytes=4-131075",
      "bytes=4-65539",
      "bytes=10-10",
    ]);
  });

  it("fetches HEAD metadata through a one-byte bounded GET", async () => {
    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
      new Response("H", {
        status: 206,
        headers: { "content-type": "audio/mp4", "content-range": "bytes 0-0/11" },
      }),
    );
    const response = await fetchYTMusicRelayResponse([CDN1], { method: "HEAD" });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-length")).toBe("11");
    expect(response.body).toBeNull();
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledWith(
      CDN1,
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ Range: "bytes=0-0" }),
      }),
    );
  });

  it("never forwards an open-ended bytes=0- range to the upstream CDN", async () => {
    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
      new Response("audio", {
        status: 206,
        headers: { "content-range": "bytes 0-4/5", "content-type": "audio/mp4" },
      }),
    );
    const response = await fetchYTMusicRelayResponse([CDN1], { range: "bytes=0-" });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-4/5");
    expect(response.headers.get("content-length")).toBe("5");
    expect(await response.text()).toBe("audio");
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledWith(
      CDN1,
      expect.objectContaining({
        headers: expect.objectContaining({ Range: "bytes=0-1048575" }),
      }),
    );
  });

  it("supports native seeking from a nonzero offset without forwarding open-ended ranges", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("O_WORL", {
          status: 206,
          headers: { "content-range": "bytes 4-9/11", "content-type": "audio/mp4" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("D", {
          status: 206,
          headers: { "content-range": "bytes 10-10/11", "content-type": "audio/mp4" },
        }),
      );
    const response = await fetchYTMusicSeekRange([CDN1], { range: "bytes=4-", chunkSize: 6 });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-length")).toBe("7");
    expect(response.headers.get("content-range")).toBe("bytes 4-10/11");
    expect(await response.text()).toBe("O_WORLD");
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map((call) => call[1].headers.Range)).toEqual([
      "bytes=4-9",
      "bytes=10-10",
    ]);
  });

  it("supports bounded ranges larger than the allowed upstream chunk", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(
        new Response("abc", {
          status: 206,
          headers: { "content-range": "bytes 0-2/6", "content-type": "audio/mp4" },
        }),
      )
      .mockResolvedValueOnce(
        new Response("de", {
          status: 206,
          headers: { "content-range": "bytes 3-4/6", "content-type": "audio/mp4" },
        }),
      );
    const response = await fetchYTMusicSeekRange([CDN1], {
      range: "bytes=0-4",
      chunkSize: 3,
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-4/6");
    expect(await response.text()).toBe("abcde");
  });

  it("rejects multiple seek ranges without requesting upstream audio", async () => {
    await expect(fetchYTMusicSeekRange([CDN1], { range: "bytes=0-2,4-5" })).rejects.toThrow(
      "invalid-seek-range",
    );
    expect(mocks.fetchWithYTMusicProxy).not.toHaveBeenCalled();
  });

  it("blocks untrusted or expired signed URLs without opening a media connection", async () => {
    await expect(fetchYTMusicDownloadStream("https://example.invalid/audio")).rejects.toThrow(
      "Blocked untrusted",
    );
    await expect(fetchYTMusicDownloadStream(CDN1 + "&expire=1")).rejects.toThrow("Expired");
    expect(mocks.fetchWithYTMusicProxy).not.toHaveBeenCalled();
  });

  it("refreshes expired or 403 YTM download URLs automatically once before failing", async () => {
    rememberYTMusicStreamMeta(CDN1, {
      clientId: "ANDROID_VR",
      expiresAt: Date.now() - 10_000,
    });
    const refreshUrl = vi.fn().mockResolvedValue(CDN_FRESH);
    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
      new Response("FRESH_DATA", { status: 200, headers: { "content-type": "audio/mp4" } }),
    );

    const resExpired = await fetchYTMusicDownloadStream(CDN1, { refreshUrl, paceMs: 0 });
    expect(refreshUrl).toHaveBeenCalledTimes(1);
    expect(await resExpired.text()).toBe("FRESH_DATA");
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledWith(CDN_FRESH, expect.anything());

    vi.clearAllMocks();
    rememberYTMusicStreamMeta(CDN2, {
      clientId: "ANDROID_VR",
      expiresAt: Date.now() + 3_600_000,
    });
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(new Response("forbidden", { status: 403 }))
      .mockResolvedValueOnce(
        new Response("RECOVERED", { status: 200, headers: { "content-type": "audio/mp4" } }),
      );
    const refreshOn403 = vi.fn().mockResolvedValue(CDN_FRESH);

    const res403 = await fetchYTMusicDownloadStream(CDN2, { refreshUrl: refreshOn403, paceMs: 0 });
    expect(refreshOn403).toHaveBeenCalledTimes(1);
    expect(await res403.text()).toBe("RECOVERED");
  });
});

const MEDIA_A = "https://a.googlevideo.com/videoplayback?id=media&itag=140";
const MEDIA_B = "https://b.googlevideo.com/videoplayback?id=media&itag=140";
const OTHER_ITAG = "https://c.googlevideo.com/videoplayback?id=media&itag=249";

/**
 * 构造带确定字节及验证元数据的 CDN 分片
 * @param start - 字节偏移
 * @param bytes - 此片返回的字节
 * @param total - 完整媒体字节数
 * @param etag - 可选的表示验证器
 * @returns 上游 206 响应
 */
const mediaChunk = (
  start: number,
  bytes: number[] | Uint8Array<ArrayBuffer>,
  total: number,
  etag?: string,
): Response =>
  new Response(Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes, {
    status: 206,
    headers: {
      "content-range": "bytes " + start + "-" + (start + bytes.length - 1) + "/" + total,
      "content-type": "audio/mp4",
      ...(etag === undefined ? {} : { etag }),
    },
  });

describe("YTMusic loopback relay over HTTP", () => {
  afterEach(() => closeYTMusicStreamRelay());

  it("pins HEAD and read ranges to the same object and fails over to an equal strong ETag", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(0, [1], 8, '"media"'))
      .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8, '"media"'))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(mediaChunk(4, [5, 6, 7, 8], 8, '"media"'))
      .mockResolvedValueOnce(mediaChunk(6, [7, 8], 8, '"media"'));

    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [OTHER_ITAG, MEDIA_B]);
    const head = await fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("8");
    expect(head.headers.get("etag")).toBe('"media"');

    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8));

    const seek = await fetch(url, { headers: { Range: "bytes=-2" } });
    expect(seek.status).toBe(206);
    expect(seek.headers.get("content-range")).toBe("bytes 6-7/8");
    expect(seek.headers.get("etag")).toBe('"media"');
    expect(new Uint8Array(await seek.arrayBuffer())).toEqual(Uint8Array.of(7, 8));
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map(([origin]) => origin)).toEqual([
      MEDIA_A,
      MEDIA_A,
      MEDIA_A,
      MEDIA_B,
      MEDIA_B,
    ]);
  });

  it.each([
    {
      title: "a different strong ETag",
      alternate: '"other"',
      total: 8,
      firstTag: '"media"',
      triesAlternate: true,
    },
    {
      title: "a different total size",
      alternate: '"media"',
      total: 9,
      firstTag: '"media"',
      triesAlternate: true,
    },
    {
      title: "only a weak ETag",
      alternate: 'W/"media"',
      total: 8,
      firstTag: 'W/"media"',
      triesAlternate: false,
    },
    {
      title: "no validator",
      alternate: undefined,
      total: 8,
      firstTag: undefined,
      triesAlternate: false,
    },
  ])(
    "rejects a same-size byte splice with $title",
    async ({ alternate, total, firstTag, triesAlternate }) => {
      mocks.fetchWithYTMusicProxy
        .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8, firstTag))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
      if (triesAlternate) {
        mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
          mediaChunk(4, [9, 9, 9, 9], total, alternate),
        );
      }

      const url = await createYTMusicStreamRelayUrl(MEDIA_A, [OTHER_ITAG, MEDIA_B]);
      const response = await fetch(url, { headers: { Range: "bytes=0-7" } });
      expect(response.status).toBe(206);
      const reader = response.body!.getReader();
      expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
      await expect(reader.read()).rejects.toThrow();
      expect(mocks.fetchWithYTMusicProxy.mock.calls.map(([origin]) => origin)).toEqual(
        triesAlternate ? [MEDIA_A, MEDIA_A, MEDIA_B] : [MEDIA_A, MEDIA_A],
      );
      expect(mocks.relayWarn).toHaveBeenCalledWith(
        expect.stringContaining(
          "body failed: YouTube Music relay upstream-http (HTTP 403) bytes=4-7",
        ),
      );
    },
  );

  it("preserves the primary 403 when its same-representation backup fails differently", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 502 }));
    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [MEDIA_B]);
    const response = await fetch(url, { headers: { Range: "bytes=4-7" } });
    expect(response.status).toBe(403);
    expect(response.headers.get("x-ytmusic-relay-error")).toBe("upstream-http");
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 429, 502, 504])(
    "preserves upstream HTTP %i before starting the response",
    async (status) => {
      mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
        new Response(null, { status, headers: status === 429 ? { "Retry-After": "2" } : {} }),
      );
      const url = await createYTMusicStreamRelayUrl(MEDIA_A);
      const response = await fetch(url, { method: "HEAD" });
      expect(response.status).toBe(status);
      expect(response.headers.get("x-ytmusic-relay-error")).toBe("upstream-http");
      expect(response.headers.get("retry-after")).toBe(status === 429 ? "2" : null);
    },
  );

  it("returns a classified 504 on timeout before audio headers", async () => {
    mocks.fetchWithYTMusicProxy.mockRejectedValueOnce(
      new DOMException("transport details", "TimeoutError"),
    );
    const url = await createYTMusicStreamRelayUrl(MEDIA_A);
    const response = await fetch(url);
    expect(response.status).toBe(504);
    expect(response.headers.get("x-ytmusic-relay-error")).toBe("timeout");
    expect(mocks.relayWarn).toHaveBeenCalledWith(expect.stringContaining("bytes=0-1048575"));
    expect(mocks.relayWarn).not.toHaveBeenCalledWith(expect.stringContaining("transport details"));
  });

  it("logs the failed offset after streaming starts and classifies a new seek at that offset", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8))
      .mockRejectedValueOnce(new DOMException("first timeout", "TimeoutError"))
      .mockRejectedValueOnce(new DOMException("seek timeout", "TimeoutError"));
    const url = await createYTMusicStreamRelayUrl(MEDIA_A);
    const response = await fetch(url);
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
    await expect(reader.read()).rejects.toThrow();
    expect(mocks.relayWarn).toHaveBeenCalledWith(
      expect.stringContaining("body failed: YouTube Music relay timeout (HTTP 504) bytes=4-7"),
    );

    const seek = await fetch(url, { headers: { Range: "bytes=4-7" } });
    expect(seek.status).toBe(504);
    expect(seek.headers.get("x-ytmusic-relay-error")).toBe("timeout");
  });

  it("classifies expired signatures for HEAD, GET and seek without probing an expired CDN", async () => {
    const url = await createYTMusicStreamRelayUrl(MEDIA_A + "&expire=1");
    const responses = await Promise.all([
      fetch(url, { method: "HEAD" }),
      fetch(url),
      fetch(url, { headers: { Range: "bytes=-2" } }),
    ]);
    expect(responses.map((response) => response.status)).toEqual([403, 403, 403]);
    expect(responses.map((response) => response.headers.get("x-ytmusic-relay-error"))).toEqual([
      "expired",
      "expired",
      "expired",
    ]);
    expect(mocks.fetchWithYTMusicProxy).not.toHaveBeenCalled();
  });

  it("shrinks a seek before considering alternates and returns the requested binary data", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(mediaChunk(2, [3, 4, 5, 6], 6, '"media"'));

    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [MEDIA_B]);
    const response = await fetch(url, { headers: { Range: "bytes=2-" } });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 2-5/6");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(Uint8Array.of(3, 4, 5, 6));
    expect(
      mocks.fetchWithYTMusicProxy.mock.calls.map(([origin, init]) => [origin, init.headers.Range]),
    ).toEqual([
      [MEDIA_A, "bytes=2-1048577"],
      [MEDIA_A, "bytes=2-524289"],
    ]);
  });

  it("reads a 64 KiB aligned block after the reported mid-stream 403 and slices it exactly", async () => {
    const offset = 925_467;
    const total = 1_004_000;
    const bytes = Uint8Array.from({ length: total }, (_, index) => index % 251);
    mocks.fetchWithYTMusicProxy.mockImplementation(async (origin, init) => {
      expect(origin).toBe(MEDIA_A);
      const [start, end] = init.headers.Range.slice(6).split("-").map(Number);
      if (start === 0) return mediaChunk(start, bytes.slice(start, offset), total);
      if (start % 65_536 !== 0 || end - start + 1 > 65_536) {
        return new Response(null, { status: 403 });
      }
      return mediaChunk(start, bytes.slice(start, end + 1), total);
    });

    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [OTHER_ITAG, MEDIA_B]);
    const full = await fetch(url);
    expect(full.status).toBe(200);
    expect(Buffer.from(await full.arrayBuffer()).equals(Buffer.from(bytes))).toBe(true);
    const requested = mocks.fetchWithYTMusicProxy.mock.calls.map(([, init]) => init.headers.Range);
    expect(requested).toContain("bytes=925467-991002");
    expect(requested.slice(-2)).toEqual(["bytes=917504-983039", "bytes=983040-1003999"]);

    const seek = await fetch(url, { headers: { Range: "bytes=925468-925470" } });
    expect(seek.status).toBe(206);
    expect(seek.headers.get("content-range")).toBe("bytes 925468-925470/1004000");
    expect(new Uint8Array(await seek.arrayBuffer())).toEqual(bytes.slice(offset + 1, offset + 4));
    expect(mocks.fetchWithYTMusicProxy.mock.lastCall?.[1].headers.Range).toBe(
      "bytes=917504-983039",
    );
  });

  it("binds the reported codec and bitrate to the exact signed URL and video", async () => {
    const primary = MEDIA_A + "&test-format=1";
    const playbackFormat = { itag: 140, codec: "mp4a.40.2", bitrate: 123_456 };
    rememberYTMusicStreamMeta(primary, {
      videoId: "mediaFormat",
      playbackFormat,
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    });
    expect(getYTMusicPlaybackFormat("mediaFormat", primary)).toEqual(playbackFormat);
    expect(getYTMusicPlaybackFormat("mediaFormat", MEDIA_B)).toBeUndefined();
    expect(getYTMusicPlaybackFormat("otherTrack", primary)).toBeUndefined();

    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(
      new Response(Uint8Array.of(1), {
        status: 206,
        headers: { "content-range": "bytes 0-0/1", "content-type": "audio/webm" },
      }),
    );
    const relay = await createYTMusicStreamRelayUrl(primary);
    const response = await fetch(relay);
    expect(response.status).toBe(502);
    expect(response.headers.get("x-ytmusic-relay-error")).toBe("representation-mismatch");
  });

  it("returns a terminal body denial on a native reconnect without reprobing the stale URL", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8))
      .mockResolvedValueOnce(new Response(null, { status: 403 }));
    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [OTHER_ITAG]);
    const full = await fetch(url);
    const reader = full.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
    await expect(reader.read()).rejects.toThrow();

    for (const range of [undefined, "bytes=4-"]) {
      const response = await fetch(url, range ? { headers: { Range: range } } : undefined);
      expect(response.status).toBe(403);
      expect(response.headers.get("x-ytmusic-relay-error")).toBe("upstream-http");
    }
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledTimes(2);
  });

  it("expires during playback and serves a new representation only through a new relay URL", async () => {
    const now = Date.now();
    const expires = Math.ceil(now / 1000) + 120;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const expiredUrl = MEDIA_A + "&expire=" + expires;
    mocks.fetchWithYTMusicProxy
      .mockImplementationOnce(async () => {
        clock.mockReturnValue(expires * 1000);
        return mediaChunk(0, [1, 2, 3, 4], 8, '"old"');
      })
      .mockResolvedValueOnce(mediaChunk(0, [9, 8, 7, 6], 4, '"new"'));

    const oldRelay = await createYTMusicStreamRelayUrl(expiredUrl, [OTHER_ITAG]);
    const oldResponse = await fetch(oldRelay);
    const reader = oldResponse.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
    await expect(reader.read()).rejects.toThrow();
    const reconnect = await fetch(oldRelay);
    expect(reconnect.status).toBe(403);
    expect(reconnect.headers.get("x-ytmusic-relay-error")).toBe("expired");

    const newRelay = await createYTMusicStreamRelayUrl(OTHER_ITAG);
    const freshResponse = await fetch(newRelay);
    expect(new Uint8Array(await freshResponse.arrayBuffer())).toEqual(Uint8Array.of(9, 8, 7, 6));
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map(([origin]) => origin)).toEqual([
      expiredUrl,
      OTHER_ITAG,
    ]);
  });

  it("fails a mid-stream proxy error without issuing an unproxied request", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8))
      .mockRejectedValueOnce(new Error("proxy unavailable"));
    const url = await createYTMusicStreamRelayUrl(MEDIA_A, [OTHER_ITAG]);
    const response = await fetch(url);
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
    await expect(reader.read()).rejects.toThrow();
    expect(mocks.relayWarn).toHaveBeenCalledWith(expect.stringContaining("transport (HTTP 502)"));
    expect(mocks.fetchWithYTMusicProxy.mock.calls.map(([origin]) => origin)).toEqual([
      MEDIA_A,
      MEDIA_A,
    ]);
  });

  it("rejects an inconsistent initial Content-Range and an undersized body before committing audio", async () => {
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(1, [1, 2], 8))
      .mockResolvedValueOnce(
        new Response(Uint8Array.of(1), {
          status: 206,
          headers: { "content-range": "bytes 0-1/8" },
        }),
      );
    const url = await createYTMusicStreamRelayUrl(MEDIA_A);
    for (const kind of ["invalid-content-range", "invalid-body-length"]) {
      const response = await fetch(url, { headers: { Range: "bytes=0-1" } });
      expect(response.status).toBe(502);
      expect(response.headers.get("x-ytmusic-relay-error")).toBe(kind);
    }
  });

  it("reports ranges beyond a known end with HTTP 416 and the total size", async () => {
    mocks.fetchWithYTMusicProxy.mockResolvedValueOnce(mediaChunk(0, [1], 8));
    const url = await createYTMusicStreamRelayUrl(MEDIA_A);
    await fetch(url, { method: "HEAD" });
    const response = await fetch(url, { headers: { Range: "bytes=8-" } });
    expect(response.status).toBe(416);
    expect(response.headers.get("content-range")).toBe("bytes */8");
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledOnce();
  });

  it("aborts an in-flight upstream chunk when the loopback client disconnects", async () => {
    const started = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    mocks.fetchWithYTMusicProxy
      .mockResolvedValueOnce(mediaChunk(0, [1, 2, 3, 4], 8))
      .mockImplementationOnce((_url, init) => {
        started.resolve();
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener(
            "abort",
            () => {
              aborted.resolve();
              reject(init.signal.reason);
            },
            { once: true },
          );
        });
      });

    const url = await createYTMusicStreamRelayUrl(MEDIA_A);
    const controller = new AbortController();
    const response = await fetch(url, { signal: controller.signal });
    const reader = response.body!.getReader();
    expect((await reader.read()).value).toEqual(Uint8Array.of(1, 2, 3, 4));
    await started.promise;
    controller.abort();
    await aborted.promise;
    await expect(reader.read()).rejects.toThrow();
    expect(mocks.fetchWithYTMusicProxy).toHaveBeenCalledTimes(2);
    expect(mocks.relayWarn).not.toHaveBeenCalled();
  });
});
