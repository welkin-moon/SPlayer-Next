import type { Track } from "@shared/types/player";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildInstrumentalSearchQueries,
  discoverInstrumentalCandidates,
  isInstrumentalTrack,
  scoreInstrumentalCandidate,
  stripInstrumentalMarkers,
} from "./instrumentalMatcher";

vi.mock("@/services/audioSource", () => ({ resolveTrackSource: vi.fn() }));
vi.mock("@/services/collection", () => ({ loadCollection: vi.fn() }));
vi.mock("@/stores/library", () => ({ useLibraryStore: () => ({ tracks: [] }) }));
vi.mock("@/stores/queue", () => ({ queue: { value: [] } }));

const makeTrack = (overrides: Partial<Track>): Track => ({
  id: "1",
  source: "netease",
  title: "晴天",
  artists: [{ id: "a1", name: "周杰伦" }],
  album: { id: "alb1", name: "叶惠美" },
  duration: 269_000,
  ...overrides,
});

describe("instrumentalMatcher 伴奏版本识别与候选匹配", () => {
  beforeEach(() => localStorage.clear());

  it("准确识别中/日/英各类伴奏标记且不误判普通曲目", () => {
    expect(isInstrumentalTrack({ title: "晴天 (伴奏)" })).toBe(true);
    expect(isInstrumentalTrack({ title: "アイドル (Off Vocal)" })).toBe(true);
    expect(isInstrumentalTrack({ title: "Blinding Lights - Instrumental" })).toBe(true);
    expect(isInstrumentalTrack({ title: "夜に駆ける (Inst.)" })).toBe(true);
    expect(isInstrumentalTrack({ title: "残酷な天使のテーゼ (オリジナル・カラオケ)" })).toBe(true);
    expect(isInstrumentalTrack({ title: "晴天" })).toBe(false);
    expect(isInstrumentalTrack({ title: "Instant Crush" })).toBe(false);
  });

  it("剥离括号与后缀伴奏标识后还原核心标题", () => {
    expect(stripInstrumentalMarkers("晴天 (原版伴奏)")).toBe("晴天");
    expect(stripInstrumentalMarkers("アイドル - Off Vocal Ver.")).toBe("アイドル");
    expect(stripInstrumentalMarkers("Blinding Lights (Instrumental Version)")).toBe(
      "blinding lights",
    );
  });

  it("同专辑同版本伴奏获得高分，Live/TV Size/时长悬殊的异版本被拒绝", () => {
    const main = makeTrack({ id: "100", title: "晴天", duration: 269_000 });
    const official = makeTrack({
      id: "101",
      title: "晴天 (伴奏)",
      duration: 269_800,
    });
    const liveInst = makeTrack({
      id: "102",
      title: "晴天 (Live 伴奏)",
      duration: 270_000,
    });
    const tvSizeInst = makeTrack({
      id: "103",
      title: "晴天 (TV Size Off Vocal)",
      duration: 90_000,
    });

    const ok = scoreInstrumentalCandidate(main, official, "same_album");
    expect(ok).not.toBeNull();
    expect(ok!.score).toBeGreaterThanOrEqual(90);

    const liveRes = scoreInstrumentalCandidate(main, liveInst, "search");
    expect(liveRes === null || liveRes.score < ok!.score - 25).toBe(true);

    expect(scoreInstrumentalCandidate(main, tvSizeInst, "search")).toBeNull();
    expect(scoreInstrumentalCandidate(main, main, "queue")).toBeNull();
  });

  it("根据曲目语种生成合适的伴奏检索关键词", () => {
    expect(buildInstrumentalSearchQueries(makeTrack({ title: "晴天" }))[0]).toBe("晴天 周杰伦 伴奏");
    expect(
      buildInstrumentalSearchQueries(
        makeTrack({ title: "アイドル", artists: [{ id: "y", name: "YOASOBI" }] }),
      )[0],
    ).toBe("アイドル YOASOBI off vocal");
    expect(
      buildInstrumentalSearchQueries(
        makeTrack({ title: "Blinding Lights", artists: [{ id: "w", name: "The Weeknd" }] }),
      )[0],
    ).toBe("Blinding Lights The Weeknd instrumental");
  });

  it("优先命中同专辑/队列中的官方伴奏，无需额外发起在线搜索", async () => {
    const main = makeTrack({ id: "1", title: "アイドル", artists: [{ id: "y", name: "YOASOBI" }], duration: 213_000 });
    const albumInst = makeTrack({
      id: "2",
      title: "アイドル (Instrumental)",
      artists: [{ id: "y", name: "YOASOBI" }],
      duration: 213_200,
    });
    const searchSongsFn = vi.fn();

    const candidates = await discoverInstrumentalCandidates(main, {
      deps: {
        queueTracks: [],
        libraryTracks: [],
        loadAlbumTracks: async () => [main, albumInst],
        searchDeps: { platforms: ["netease"], searchSongsFn },
      },
    });

    expect(candidates).toHaveLength(1);
    expect(candidates[0].track.id).toBe("2");
    expect(candidates[0].origin).toBe("same_album");
    expect(searchSongsFn).not.toHaveBeenCalled();
  });
});
