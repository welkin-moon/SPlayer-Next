import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { resolveYTMusicUrl } from "./ytmusic";

const mockSongUrl = vi.hoisted(() => vi.fn());
vi.mock("@/apis/ytmusic", () => ({ ytmusic: { song_url: mockSongUrl } }));

const track: Track = {
  id: "example-video",
  source: "ytmusic",
  title: "Audio metadata",
  artists: [{ id: "artist", name: "Artist" }],
  duration: 150_000,
};

describe("YTMusic actual stream metadata preservation", () => {
  beforeEach(() => mockSongUrl.mockReset());

  it("returns the selected stream's actual codec and bitrate, not a quality preference guess", async () => {
    mockSongUrl.mockResolvedValue({
      code: 200,
      data: {
        url: "https://cdn.example/audio",
        mimeType: 'audio/webm; codecs="opus"',
        codec: "opus",
        bitrate: 135_782,
        contentLength: 2_600_000,
        audioSampleRate: 48_000,
        audioChannels: 2,
        ext: "webm",
        expiresAt: 1_900_000_000_000,
        fallbacks: [],
        client: "IOS",
      },
    });
    const result = await resolveYTMusicUrl(track, "hq");
    expect(result).toMatchObject({
      available: true,
      codec: "opus",
      bitrate: 135_782,
      sampleRate: 48_000,
      channels: 2,
      size: 2_600_000,
    });
    expect(result).not.toHaveProperty("bitsPerSample");
    expect(mockSongUrl).toHaveBeenCalledWith({ id: "example-video", level: "hq" });
  });

  it("does not invent unknown bitrate/sample rate/channel count", async () => {
    mockSongUrl.mockResolvedValue({
      code: 200,
      data: {
        url: "https://cdn.example/audio",
        codec: "mp4a.40.2",
        bitrate: 0,
        ext: "m4a",
        client: "WEB_REMIX",
      },
    });
    const result = await resolveYTMusicUrl(track, "lq");
    expect(result).toMatchObject({ available: true, codec: "mp4a.40.2" });
    expect(result).not.toHaveProperty("bitrate");
    expect(result).not.toHaveProperty("sampleRate");
    expect(result).not.toHaveProperty("channels");
  });
});
