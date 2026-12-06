import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestInnerTube: vi.fn(),
  getSessionCookies: vi.fn(() => ({})),
  getPlaybackFormat: vi.fn(),
}));

vi.mock("../core/request", () => ({
  requestInnerTube: mocks.requestInnerTube,
}));
vi.mock("../core/streamProxy", () => ({
  rememberYTMusicStreamMeta: vi.fn(),
  getYTMusicPlaybackFormat: mocks.getPlaybackFormat,
}));
vi.mock("@main/utils/logger", () => ({
  coreLog: { debug: vi.fn(), warn: vi.fn() },
}));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: mocks.getSessionCookies,
  saveSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));

import { song_url } from "./song_url";

describe("ytmusic song_url client fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionCookies.mockReturnValue({});
  });

  it("falls back from ANDROID_VR to IOS and keeps only equivalent format candidates", async () => {
    mocks.requestInnerTube
      .mockResolvedValueOnce({
        playabilityStatus: { status: "LOGIN_REQUIRED", reason: "Sign in" },
      })
      .mockResolvedValueOnce({
        playabilityStatus: { status: "OK" },
        streamingData: {
          expiresInSeconds: "21540",
          adaptiveFormats: [
            {
              itag: 140,
              url: "https://rr2---sn-test.googlevideo.com/videoplayback?id=ios-m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              averageBitrate: 128_000,
              contentLength: "3000000",
            },
            {
              itag: 140,
              url: "https://rr3---sn-test.googlevideo.com/videoplayback?id=ios-m4a",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              averageBitrate: 128_000,
              contentLength: "3000000",
            },
            {
              itag: 249,
              url: "https://rr2---sn-test.googlevideo.com/videoplayback?id=ios-opus-64",
              mimeType: 'audio/webm; codecs="opus"',
              averageBitrate: 64_000,
            },
          ],
        },
      });

    const res = await song_url({ id: "dQw4w9WgXcQ", level: "hq" });
    expect(mocks.requestInnerTube).toHaveBeenNthCalledWith(
      1,
      "player",
      { videoId: "dQw4w9WgXcQ", contentCheckOk: true, racyCheckOk: true },
      { clientId: "ANDROID_VR", timeoutMs: expect.any(Number) },
    );
    expect(mocks.requestInnerTube).toHaveBeenNthCalledWith(
      2,
      "player",
      { videoId: "dQw4w9WgXcQ", contentCheckOk: true, racyCheckOk: true },
      { clientId: "IOS", timeoutMs: expect.any(Number) },
    );
    expect(res).toMatchObject({
      code: 200,
      data: {
        url: "https://rr2---sn-test.googlevideo.com/videoplayback?id=ios-m4a",
        ext: "m4a",
        itag: 140,
        codec: "mp4a.40.2",
        bitrate: 128_000,
        client: "IOS",
        fallbacks: ["https://rr3---sn-test.googlevideo.com/videoplayback?id=ios-m4a"],
      },
    });
    expect(typeof res.data?.expiresAt).toBe("number");
  });

  it("uses the signed URL deadline and resolves a fresh representation when the old signature expires", async () => {
    const now = Date.now();
    const expires = Math.ceil(now / 1000) + 120;
    const old = "https://rr1---sn-test.googlevideo.com/videoplayback?id=song&itag=251&expire=1";
    const fresh =
      "https://rr2---sn-test.googlevideo.com/videoplayback?id=song&itag=140&expire=" + expires;
    mocks.requestInnerTube.mockResolvedValueOnce({
      playabilityStatus: { status: "OK" },
      streamingData: {
        expiresInSeconds: "21540",
        adaptiveFormats: [
          {
            itag: 251,
            url: old,
            mimeType: 'audio/webm; codecs="opus"',
            averageBitrate: 160_000,
          },
          {
            itag: 140,
            url: fresh,
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            averageBitrate: 121_000,
          },
        ],
      },
    });

    const result = await song_url({ id: "song", level: "hq" });
    expect(result).toMatchObject({
      code: 200,
      data: { url: fresh, expiresAt: expires * 1000, itag: 140, bitrate: 121_000, fallbacks: [] },
    });
    expect(result.data?.audioSampleRate).toBeUndefined();
    expect(result.data?.audioChannels).toBeUndefined();
  });

  it("returns format metadata for the exact playback URL without a second player request", async () => {
    const url = "https://rr2---sn-test.googlevideo.com/videoplayback?id=direct-audio";
    mocks.getPlaybackFormat.mockReturnValueOnce({ itag: 251, codec: "opus", bitrate: 151_780 });
    await expect(song_url({ id: "song", playbackUrl: url })).resolves.toEqual({
      code: 200,
      playbackFormat: { itag: 251, codec: "opus", bitrate: 151_780 },
    });
    expect(mocks.getPlaybackFormat).toHaveBeenCalledExactlyOnceWith("song", url);
    await expect(song_url({ id: "song", playbackUrl: url + "&expire=1" })).resolves.toEqual({
      code: 404,
    });
    expect(mocks.requestInnerTube).not.toHaveBeenCalled();
  });

  it("recovers the signed-in WEB_REMIX reload failure using a public client", async () => {
    mocks.getSessionCookies.mockReturnValue({ SAPISID: "test-only", SID: "test-only" });
    mocks.requestInnerTube
      .mockResolvedValueOnce({
        playabilityStatus: { status: "UNPLAYABLE", reason: "The page needs to be reloaded." },
      })
      .mockResolvedValueOnce({
        playabilityStatus: { status: "OK" },
        streamingData: {
          adaptiveFormats: [
            {
              itag: 140,
              url: "https://rr2---sn-test.googlevideo.com/videoplayback?id=public-audio",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              averageBitrate: 128_000,
            },
          ],
        },
      });

    const result = await song_url({ id: "publicSong", level: "hq" });
    expect(result).toMatchObject({ code: 200, data: { client: "ANDROID_VR" } });
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(2);
    expect(mocks.requestInnerTube.mock.calls[0][2]).toMatchObject({
      clientId: "WEB_REMIX",
      cookies: { SAPISID: "test-only", SID: "test-only" },
    });
    expect(mocks.requestInnerTube.mock.calls[1][2]).toMatchObject({ clientId: "ANDROID_VR" });
    expect(mocks.requestInnerTube.mock.calls[1][2]).not.toHaveProperty("cookies");
  });

  it("resolves signed-in WEB_REMIX cipher-only audio through a directly playable public client", async () => {
    mocks.getSessionCookies.mockReturnValue({ SAPISID: "test-only" });
    mocks.requestInnerTube
      .mockResolvedValueOnce({
        playabilityStatus: { status: "OK" },
        streamingData: {
          adaptiveFormats: [
            {
              itag: 140,
              signatureCipher: "s=test-signed-cipher&url=https%3A%2F%2Frr-test.googlevideo.com",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        playabilityStatus: { status: "OK" },
        streamingData: {
          adaptiveFormats: [
            {
              itag: 140,
              url: "https://rr2---sn-test.googlevideo.com/videoplayback?id=direct-audio",
              mimeType: 'audio/mp4; codecs="mp4a.40.2"',
              averageBitrate: 128_000,
              contentLength: "3210000",
            },
          ],
        },
      });
    const result = await song_url({ id: "publicSong", level: "hq" });
    expect(result).toMatchObject({
      code: 200,
      data: { client: "ANDROID_VR", contentLength: 3_210_000 },
    });
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(2);
    expect(mocks.requestInnerTube.mock.calls[0][2]).toMatchObject({
      clientId: "WEB_REMIX",
      cookies: { SAPISID: "test-only" },
    });
    expect(mocks.requestInnerTube.mock.calls[1][2]).toMatchObject({
      clientId: "ANDROID_VR",
    });
    expect(mocks.requestInnerTube.mock.calls[1][2]).not.toHaveProperty("cookies");
  });

  it("never retries signed-in DRM media through a public client", async () => {
    mocks.getSessionCookies.mockReturnValue({ SAPISID: "test-only" });
    mocks.requestInnerTube.mockResolvedValueOnce({
      playabilityStatus: { status: "OK" },
      streamingData: {
        adaptiveFormats: [
          {
            signatureCipher: "s=protected-test",
            mimeType: 'audio/mp4; codecs="mp4a.40.2"',
            drmFamilies: ["widevine"],
          },
        ],
      },
    });
    const result = await song_url({ id: "protectedSong", level: "hq" });
    expect(result.code).toBe(404);
    expect(mocks.requestInnerTube).toHaveBeenCalledOnce();
  });

  it("does not bypass signed-in regional restrictions", async () => {
    mocks.getSessionCookies.mockReturnValue({ SAPISID: "test-only" });
    mocks.requestInnerTube.mockResolvedValue({
      playabilityStatus: { status: "UNPLAYABLE", reason: "Not available in your country" },
    });
    const result = await song_url({ id: "regionBlocked" });
    expect(result.code).toBe(404);
    expect(mocks.requestInnerTube).toHaveBeenCalledOnce();
  });

  it("stops at an explicit account limit for signed-in playback", async () => {
    mocks.getSessionCookies.mockReturnValue({ test: "fixture" });
    mocks.requestInnerTube.mockResolvedValue({
      playabilityStatus: {
        status: "UNPLAYABLE",
        messages: ["Playback paused because this account is being used in another location"],
      },
    });
    const res = await song_url({ id: "exampleTest" });
    expect(res).toEqual({ code: 409, streamLimit: true });
    expect(mocks.requestInnerTube).toHaveBeenCalledOnce();
    expect(mocks.requestInnerTube.mock.calls[0][2]).toMatchObject({ clientId: "WEB_REMIX" });
  });

  it("does not confuse a generic 403 with the account limit", async () => {
    mocks.requestInnerTube.mockRejectedValue(new Error("HTTP 403"));
    expect(await song_url({ id: "forbiddenId" })).toMatchObject({ code: 503, networkError: true });
  });

  it("returns 404 when all clients report business unavailability", async () => {
    mocks.requestInnerTube.mockResolvedValue({
      playabilityStatus: { status: "UNPLAYABLE", reason: "Region blocked" },
    });

    const res = await song_url({ id: "blocked123", level: "sq" });
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(3);
    expect(res.code).toBe(404);
    expect(res.networkError).toBeUndefined();
  });

  it("returns 503 with networkError when all clients fail due to transport errors", async () => {
    mocks.requestInnerTube.mockRejectedValue(new Error("fetch failed: timeout"));

    const res = await song_url({ id: "timeout123", level: "hq" });
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(3);
    expect(res.code).toBe(503);
    expect(res.networkError).toBe(true);
  });
});
