import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { withVerifiedNeteaseMaster } from "./neteaseMaster";

const mockSongUrl = vi.hoisted(() => vi.fn());
const mockLan = vi.hoisted(() => ({ enabled: false }));
vi.mock("@/lan/client", () => ({ isLanClient: () => mockLan.enabled }));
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
  beforeEach(() => {
    mockSongUrl.mockReset();
    mockLan.enabled = false;
  });

  it("does not request private song URLs from a paired LAN browser", async () => {
    mockLan.enabled = true;
    const tracks = [createTrack("10")];
    expect(await withVerifiedNeteaseMaster(tracks)).toBe(tracks);
    expect(mockSongUrl).not.toHaveBeenCalled();
  });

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

  it("checks all catalogue items in bounded batches, including songs after the first 50", async () => {
    const masterEntry = (id: number) => ({
      id,
      url: "https://example.test/master.flac",
      level: "jymaster",
      freeTrialInfo: null,
    });
    mockSongUrl
      .mockResolvedValueOnce({ data: Array.from({ length: 50 }, (_, id) => masterEntry(id)) })
      .mockResolvedValueOnce({ data: [masterEntry(50), masterEntry(51)] });
    const tracks = Array.from({ length: 52 }, (_, id) => createTrack(String(id)));
    const result = await withVerifiedNeteaseMaster(tracks);
    expect(mockSongUrl.mock.calls.map(([args]) => args.id.split(",").length)).toEqual([50, 2]);
    expect(result.every((track) => track.availableMaster)).toBe(true);
  });

  it("isolates a failed batch and records the real Master file size for successful songs", async () => {
    mockSongUrl.mockRejectedValueOnce(new Error("request timed out")).mockResolvedValueOnce({
      data: [
        {
          id: 50,
          url: "https://example.test/master.flac",
          level: "jymaster",
          freeTrialInfo: null,
          size: 188_743_680,
          sr: 192_000,
          br: 3_685_907,
          type: "flac",
          encodeType: "mp3",
        },
      ],
    });
    const tracks = Array.from({ length: 52 }, (_, id) => createTrack(String(id)));
    const result = await withVerifiedNeteaseMaster(tracks);
    expect(result[0].availableMaster).toBeUndefined();
    expect(result[50].availableMaster).toBe(true);
    expect(result[50].qualitySizes?.jymaster).toBe(188_743_680);
    expect(result[50].qualitySpecs?.jymaster).toMatchObject({
      codec: "flac",
      sampleRate: 192_000,
      bitRate: 3_685_907,
      channels: 0,
      bitsPerSample: 0,
      level: "jymaster",
    });
    expect(tracks[50].qualitySpecs).toBeUndefined();
    expect(tracks[50].qualitySizes).toBeUndefined();
  });
});
