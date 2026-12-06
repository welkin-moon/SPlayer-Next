import { describe, expect, it, vi } from "vitest";
import type { AudioQuality, Track } from "@shared/types/player";
import type { Platform } from "@shared/types/platform";
import {
  buildTrackSearchQuery,
  findTrackSources,
  getCandidateMatchLevel,
  hasVersionMismatch,
  normalizeMatchText,
  scoreTrackCandidate,
} from "./sourceAggregate";

const makeTrack = (overrides: Partial<Track>): Track => ({
  id: "100",
  source: "netease",
  title: "晴天",
  artists: [{ name: "周杰伦" }],
  album: { name: "叶惠美" },
  duration: 269_000,
  ...overrides,
});

describe("sourceAggregate", () => {
  it("归一化文本并构造默认搜索关键词", () => {
    expect(normalizeMatchText("  Hello,  WORLD！（Live） ")).toBe("hello world live");
    expect(buildTrackSearchQuery(makeTrack({}))).toBe("晴天 周杰伦");
    expect(buildTrackSearchQuery(makeTrack({ artists: [] }))).toBe("晴天");
  });

  it("跨平台同曲目获得高分，伴奏或时长偏差过大显著降分", () => {
    const target = makeTrack({});
    const exactOtherPlatform = makeTrack({
      id: "qq-100",
      source: "qqmusic",
      duration: 270_000,
    });
    const instrumental = makeTrack({
      id: "kg-200",
      source: "kugou",
      title: "晴天 (伴奏)",
      duration: 269_000,
    });
    const wrongSong = makeTrack({
      id: "kg-300",
      source: "kugou",
      title: "七里香",
      artists: [{ name: "其他歌手" }],
      duration: 310_000,
    });

    const exactScore = scoreTrackCandidate(target, exactOtherPlatform);
    const instrumentalScore = scoreTrackCandidate(target, instrumental);
    const wrongScore = scoreTrackCandidate(target, wrongSong);

    expect(exactScore).toBeGreaterThanOrEqual(95);
    expect(getCandidateMatchLevel(exactScore)).toBe("exact");
    expect(instrumentalScore).toBeLessThan(exactScore - 20);
    expect(wrongScore).toBeLessThan(40);
    expect(getCandidateMatchLevel(wrongScore)).toBe("low");
  });

  it("对称比对细粒度版本标签（含全角字符、Acoustic、A Cappella 与变速/降速）", () => {
    const studioTrack = makeTrack({ id: "kg-studio", source: "kugou", title: "晴天" });
    const fullWidthLive = makeTrack({ id: "ncm-fw", title: "晴天（Ｌｉｖｅ）" });
    const anotherLive = makeTrack({ id: "qm-live", source: "qqmusic", title: "晴天 (现场版)" });
    const remixTrack = makeTrack({ id: "qm-remix", source: "qqmusic", title: "晴天 (Remix)" });
    const acousticTrack = makeTrack({
      id: "qm-acoustic",
      source: "qqmusic",
      title: "晴天 (Acoustic)",
    });
    const aCappellaTrack = makeTrack({
      id: "qm-ac",
      source: "qqmusic",
      title: "晴天 (A Cappella)",
    });
    const instrumentalTrack = makeTrack({
      id: "kg-inst",
      source: "kugou",
      title: "晴天 (Instrumental)",
    });
    const spedUpTrack = makeTrack({ id: "qm-fast", source: "qqmusic", title: "晴天 (Sped Up)" });
    const slowedTrack = makeTrack({ id: "kg-slow", source: "kugou", title: "晴天 (Slowed)" });

    expect(hasVersionMismatch(fullWidthLive, anotherLive)).toBe(false);
    expect(hasVersionMismatch(fullWidthLive, remixTrack)).toBe(true);
    expect(hasVersionMismatch(fullWidthLive, studioTrack)).toBe(true);
    expect(hasVersionMismatch(acousticTrack, studioTrack)).toBe(true);
    expect(hasVersionMismatch(aCappellaTrack, instrumentalTrack)).toBe(true);
    expect(hasVersionMismatch(spedUpTrack, slowedTrack)).toBe(true);

    const acousticVsStudio = scoreTrackCandidate(studioTrack, acousticTrack);
    expect(getCandidateMatchLevel(acousticVsStudio, true)).toBe("medium");
  });

  it("同分候选按音质档位优先排序，避免缺省码率的高阶音源落后于有损音源", async () => {
    const target = makeTrack({ id: "local-1", source: "local" });
    const masterQuality = {
      sampleRate: 192000,
      channels: 2,
      bitsPerSample: 24,
      bitRate: 0,
      codec: "flac",
      level: "jymaster",
    } as AudioQuality;
    const lossyQuality: AudioQuality = {
      sampleRate: 48000,
      channels: 2,
      bitsPerSample: 16,
      bitRate: 256_000,
      codec: "aac",
    };

    const searchSongsFn = vi.fn(async (platform: Platform) => {
      if (platform === "netease") {
        return {
          items: [makeTrack({ id: "ncm-m", source: "netease", quality: masterQuality })],
          total: 1,
          hasMore: false,
        };
      }
      return {
        items: [makeTrack({ id: "qm-l", source: "qqmusic", quality: lossyQuality })],
        total: 1,
        hasMore: false,
      };
    });

    const res = await findTrackSources(target, {
      deps: { platforms: ["qqmusic", "netease"], searchSongsFn },
    });

    expect(res.candidates[0].track.id).toBe("ncm-m");
    expect(res.candidates[1].track.id).toBe("qm-l");
  });

  it("并发检索多平台并按匹配度降序排列，同时容忍部分平台失败", async () => {
    const target = makeTrack({ id: "ncm-1", source: "netease" });

    const searchSongsFn = vi.fn(async (platform: Platform) => {
      if (platform === "kugou") throw new Error("KG network error");
      if (platform === "netease") {
        return {
          items: [
            makeTrack({ id: "ncm-1", source: "netease" }),
            makeTrack({ id: "ncm-2", source: "netease", title: "晴天 (Live)", duration: 295_000 }),
          ],
          total: 2,
          hasMore: false,
        };
      }
      return {
        items: [
          makeTrack({
            id: "qm-1",
            source: "qqmusic",
            duration: 269_500,
            quality: {
              sampleRate: 44100,
              channels: 2,
              bitsPerSample: 16,
              bitRate: 900_000,
              codec: "flac",
            },
          }),
        ],
        total: 1,
        hasMore: false,
      };
    });

    const res = await findTrackSources(target, {
      deps: { platforms: ["netease", "qqmusic", "kugou"], searchSongsFn },
    });

    expect(res.query).toBe("晴天 周杰伦");
    expect(res.sources.find((s) => s.key === "kugou")?.error).toBe("KG network error");
    expect(res.candidates).toHaveLength(3);
    expect(res.candidates[0].isCurrent).toBe(true);
    expect(res.candidates[0].score).toBe(100);
    expect(res.candidates[1].track.source).toBe("qqmusic");
    expect(res.candidates[1].matchLevel).toBe("exact");
    expect(res.candidates[2].track.id).toBe("ncm-2");
    expect(res.candidates[2].matchLevel).not.toBe("exact");
    expect(res.candidates[2].score).toBeLessThan(res.candidates[1].score);
  });

  it("在取消信号触发后立即返回空结果，不等待慢速来源", async () => {
    const controller = new AbortController();
    const searchSongsFn = vi.fn(
      () =>
        new Promise<never>(() => {
          // 模拟挂起请求
        }),
    );

    const promise = findTrackSources(makeTrack({}), {
      signal: controller.signal,
      deps: { platforms: ["netease"], searchSongsFn },
    });
    controller.abort();

    const res = await promise;
    expect(res.candidates).toEqual([]);
  });
});
