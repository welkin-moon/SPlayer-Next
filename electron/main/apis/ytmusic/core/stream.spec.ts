import { describe, expect, it } from "vitest";
import { isTrustedAudioStreamUrl, pickAudioFormats, pickBestAudioFormat } from "./stream";
import type { InnerTubeAdaptiveFormat } from "./types";

const CDN = "https://rr1---sn-test.googlevideo.com/videoplayback";

const sampleFormats: InnerTubeAdaptiveFormat[] = [
  {
    itag: 137,
    url: `${CDN}?id=video-only`,
    mimeType: 'video/mp4; codecs="avc1.640028"',
    bitrate: 2_500_000,
  },
  {
    itag: 251,
    signatureCipher: `s=encrypted&url=${CDN}?id=cipher`,
    mimeType: 'audio/webm; codecs="opus"',
    bitrate: 160_000,
  },
  {
    itag: 251,
    url: "http://rr1---sn-test.googlevideo.com/insecure",
    mimeType: 'audio/webm; codecs="opus"',
    averageBitrate: 320_000,
  },
  {
    itag: 251,
    url: "https://evil.example.com/audio.webm",
    mimeType: 'audio/webm; codecs="opus"',
    averageBitrate: 320_000,
  },
  {
    itag: 249,
    url: `${CDN}?id=opus-64`,
    mimeType: 'audio/webm; codecs="opus"',
    averageBitrate: 64_000,
    contentLength: "1200000",
    audioSampleRate: "48000",
    audioChannels: 2,
  },
  {
    itag: 140,
    url: `${CDN}?id=m4a-128`,
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    averageBitrate: 128_000,
    contentLength: "2400000",
    audioSampleRate: "44100",
    audioChannels: 2,
  },
  {
    itag: 251,
    url: `${CDN}?id=opus-145`,
    mimeType: 'audio/webm; codecs="opus"',
    averageBitrate: 145_000,
    contentLength: "2700000",
    audioSampleRate: "48000",
    audioChannels: 2,
  },
  {
    itag: 141,
    url: `${CDN}?id=m4a-256`,
    mimeType: 'audio/mp4; codecs="mp4a.40.2"',
    averageBitrate: 256_000,
    contentLength: "4800000",
    audioSampleRate: "44100",
    audioChannels: 2,
  },
];

describe("ytmusic stream security and selection", () => {
  it("validates HTTPS and trusted YouTube CDN hostnames strictly", () => {
    expect(isTrustedAudioStreamUrl(`${CDN}?id=1`)).toBe(true);
    expect(isTrustedAudioStreamUrl("http://rr1---sn-test.googlevideo.com/a")).toBe(false);
    expect(isTrustedAudioStreamUrl("https://evil.example.com/a")).toBe(false);
    expect(isTrustedAudioStreamUrl("https://user:pass@rr1---sn-test.googlevideo.com/a")).toBe(
      false,
    );
    expect(isTrustedAudioStreamUrl("file:///etc/passwd")).toBe(false);
    expect(isTrustedAudioStreamUrl("")).toBe(false);
  });

  it("picks low bitrate stream for lq and skips untrusted hosts", () => {
    const selected = pickBestAudioFormat(sampleFormats, "lq");
    expect(selected).toMatchObject({
      url: `${CDN}?id=opus-64`,
      codec: "opus",
      ext: "webm",
      bitrate: 64_000,
    });
  });

  it("picks best stream within sq cap and prefers opus over comparable m4a", () => {
    const selected = pickBestAudioFormat(sampleFormats, "sq");
    expect(selected).toMatchObject({
      url: `${CDN}?id=opus-145`,
      codec: "opus",
      ext: "webm",
      bitrate: 145_000,
    });
  });

  it("picks highest bitrate audio stream for hq and lossless and returns ranked fallbacks", () => {
    const hq = pickBestAudioFormat(sampleFormats, "hq");
    expect(hq).toMatchObject({
      url: `${CDN}?id=m4a-256`,
      codec: "mp4a.40.2",
      ext: "m4a",
      bitrate: 256_000,
      contentLength: 4_800_000,
    });

    const ranked = pickAudioFormats(sampleFormats, "hq");
    expect(ranked.map((r) => r.url)).toEqual([
      `${CDN}?id=m4a-256`,
      `${CDN}?id=opus-145`,
      `${CDN}?id=m4a-128`,
      `${CDN}?id=opus-64`,
    ]);
  });

  it("falls back to lowest available stream when all trusted streams exceed lq cap", () => {
    const highOnly = sampleFormats.filter(
      (f) => isTrustedAudioStreamUrl(f.url) && (f.averageBitrate ?? 0) >= 128_000,
    );
    const selected = pickBestAudioFormat(highOnly, "lq");
    expect(selected?.url).toBe(`${CDN}?id=m4a-128`);
  });

  it("prefers m4a over webm opus when preferContainer is m4a and falls back to webm if no m4a exists", () => {
    const sqM4a = pickBestAudioFormat(sampleFormats, "sq", "m4a");
    expect(sqM4a).toMatchObject({
      url: `${CDN}?id=m4a-128`,
      ext: "m4a",
      codec: "mp4a.40.2",
    });

    const webmOnly = sampleFormats.filter((f) => f.mimeType?.includes("webm"));
    const fallback = pickBestAudioFormat(webmOnly, "hq", "m4a");
    expect(fallback).toMatchObject({
      url: `${CDN}?id=opus-145`,
      ext: "webm",
    });
  });

  it("does not infer a codec from the container or accept a mismatched signed itag", () => {
    const format = { url: CDN + "?id=audio&itag=251", mimeType: "audio/webm", bitrate: 97_100 };
    expect(pickBestAudioFormat([format])).toMatchObject({
      itag: 251,
      codec: "",
      bitrate: 97_100,
    });
    expect(pickBestAudioFormat([{ ...format, itag: 140 }])).toBeNull();
  });

  it("returns null when no trusted direct audio-only URL exists", () => {
    const noDirect = sampleFormats.slice(0, 4);
    expect(pickBestAudioFormat(noDirect, "hq")).toBeNull();
    expect(pickBestAudioFormat([], "hq")).toBeNull();
    expect(pickBestAudioFormat(undefined, "hq")).toBeNull();
  });
});
