import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { withVerifiedNeteaseMaster } from "./neteaseMaster";

const mockSongUrl = vi.hoisted(() => vi.fn());
vi.mock("@/apis/netease", () => ({
  netease: { song_url: mockSongUrl },
}));

const createTrack = (id: string, source: Track["source"] = "netease"): Track => ({
  id,
  source,
  title: "Master candidate",
  artists: [{ id: "1", name: "Artist" }],
  duration: 100_000,
  quality: {
    codec: "flac",
    sampleRate: 96_000,
    bitsPerSample: 24,
    channels: 2,
    bitRate: 2_000_000,
  },
});

describe("NetEase master availability (verified, not inferred from Hi-Res)", () => {
  beforeEach(() => mockSongUrl.mockReset());

  it("marks only non-trial streams whose actual returned level is jymaster", async () => {
    mockSongUrl.mockResolvedValue({
      data: [
        { id: 10, url: "https://example.test/master.flac", level: "jymaster", freeTrialInfo: null },
        { id: 11, url: "https://example.test/spatial.flac", level: "jyeffect" },
        {
          id: 12,
          url: "https://example.test/trial.flac",
          level: "jymaster",
          freeTrialInfo: { start: 0 },
        },
      ],
    });
    const items = [createTrack("10"), createTrack("11"), createTrack("12")];
    const result = await withVerifiedNeteaseMaster(items);
    expect(mockSongUrl).toHaveBeenCalledWith({ id: "10,11,12", level: "jymaster" });
    expect(result.map((item) => item.availableMaster)).toEqual([true, undefined, undefined]);
    expect(result[0].quality).toEqual(items[0].quality);
    expect(items[0].availableMaster).toBeUndefined();
  });

  it("keeps normal catalogue entries unchanged when the source has no media data", async () => {
    mockSongUrl.mockResolvedValue({ data: null });
    const tracks = [createTrack("10")];
    expect(await withVerifiedNeteaseMaster(tracks)).toBe(tracks);
  });

  it("does not request NetEase URLs for local or other-platform tracks", async () => {
    const tracks = [createTrack("local", "local"), createTrack("other", "ytmusic")];
    expect(await withVerifiedNeteaseMaster(tracks)).toBe(tracks);
    expect(mockSongUrl).not.toHaveBeenCalled();
  });

  it("caps the metadata-only probe at one batch of 50 tracks", async () => {
    mockSongUrl.mockResolvedValue({ data: [] });
    const tracks = Array.from({ length: 52 }, (_, id) => createTrack(String(id)));
    await withVerifiedNeteaseMaster(tracks);
    const args = mockSongUrl.mock.calls[0][0];
    expect(args.id.split(",")).toHaveLength(50);
    expect(mockSongUrl).toHaveBeenCalledTimes(1);
  });
});
