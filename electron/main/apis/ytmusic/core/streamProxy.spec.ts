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
