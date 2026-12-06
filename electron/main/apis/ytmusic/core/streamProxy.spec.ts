import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchWithYTMusicProxy: vi.fn(),
}));

vi.mock("@main/utils/proxy", () => ({
  fetchWithYTMusicProxy: mocks.fetchWithYTMusicProxy,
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
  fetchTrustedYTMusicStream,
  fetchTrustedYTMusicStreamWithFallbacks,
  fetchYTMusicDownloadStream,
  fetchYTMusicRelayResponse,
  fetchYTMusicSeekRange,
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
      "Invalid YouTube Music seek Range",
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
