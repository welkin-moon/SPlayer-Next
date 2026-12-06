import { describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import type { Platform } from "@shared/types/platform";
import type { PluginInfo } from "@shared/types/plugin";
import type { CoverItem } from "@/types/artist";
import {
  getTrackSourceKey,
  getTrackUniqueKey,
  isSameTrackIdentity,
  makePluginSourceKey,
} from "@/utils/trackIdentity";
import {
  collectSearchablePluginSources,
  filterAggregateCovers,
  filterAggregateTracks,
  interleaveSourceBuckets,
  searchAggregateCovers,
  searchAggregateSongs,
} from "./aggregate";

const makeTrack = (id: string, source: Track["source"], extra?: Partial<Track>): Track => ({
  id,
  source,
  title: `Track ${id}`,
  artists: [{ name: "Artist" }],
  duration: 210_000,
  ...extra,
});

describe("aggregate search", () => {
  it("按轮询顺序交错合并多个来源并按跨来源唯一键去重", () => {
    const ncm = [makeTrack("1", "netease"), makeTrack("2", "netease")];
    const qm = [makeTrack("1", "qqmusic"), makeTrack("3", "qqmusic")];
    const dup = [makeTrack("1", "netease")];

    const merged = interleaveSourceBuckets([ncm, qm, dup], getTrackUniqueKey);
    expect(merged.map((item) => `${item.source}:${item.id}`)).toEqual([
      "netease:1",
      "qqmusic:1",
      "netease:2",
      "qqmusic:3",
    ]);
  });

  it("不同插件来源或包含冒号的标识不会发生曲目身份碰撞", () => {
    const pluginA = makeTrack("100", "plugin", {
      plugin: {
        pluginId: "a:b",
        source: "c",
        musicInfo: { id: "100", name: "Song" },
      },
    });
    const pluginB = makeTrack("100", "plugin", {
      plugin: {
        pluginId: "a",
        source: "b:c",
        musicInfo: { id: "100", name: "Song" },
      },
    });
    expect(getTrackSourceKey(pluginA)).not.toBe(getTrackSourceKey(pluginB));
    expect(getTrackUniqueKey(pluginA)).not.toBe(getTrackUniqueKey(pluginB));
    expect(isSameTrackIdentity(pluginA, pluginB)).toBe(false);
    expect(isSameTrackIdentity(pluginA, { ...pluginA })).toBe(true);
  });

  it("第二页瞬时失败时保留游标与页码，后续重试可从同一页恢复", async () => {
    let qmAttempts = 0;
    const searchSongsFn = vi.fn(async (platform: Platform, _kw: string, offset: number) => {
      if (platform === "qqmusic") {
        qmAttempts += 1;
        if (qmAttempts === 1) throw new Error("QM page 2 timeout");
        return {
          items: [makeTrack(`qm-${offset + 1}`, "qqmusic")],
          total: 50,
          hasMore: true,
        };
      }
      return {
        items: [makeTrack(`${platform}-${offset + 1}`, platform)],
        total: 10,
        hasMore: true,
      };
    });

    const page2 = await searchAggregateSongs("晴天", 20, {
      offsets: { netease: 20, qqmusic: 20 },
      pages: { netease: 2, qqmusic: 2 },
      sourceTotals: { netease: 10, qqmusic: 50 },
      deps: { platforms: ["netease", "qqmusic"], searchSongsFn },
    });

    expect(page2.sources.find((s) => s.key === "qqmusic")?.error).toBe("QM page 2 timeout");
    expect(page2.nextOffsets.qqmusic).toBe(20);
    expect(page2.nextPages.qqmusic).toBe(2);

    const retry = await searchAggregateSongs("晴天", 20, {
      offsets: page2.nextOffsets,
      pages: page2.nextPages,
      sourceTotals: page2.sourceTotals,
      onlySourceKeys: new Set(["qqmusic"]),
      deps: { platforms: ["netease", "qqmusic"], searchSongsFn },
    });

    expect(retry.sources).toHaveLength(1);
    expect(retry.sources[0].error).toBeUndefined();
    expect(retry.items.map((item) => item.id)).toEqual(["qm-21"]);
    expect(retry.nextOffsets.qqmusic).toBe(20);
    expect(retry.nextPages.qqmusic).toBe(3);
  });

  it("零进展分页响应（空数组且 hasMore 为 true）会自动收敛 hasMore 避免死循环", async () => {
    const searchSongsFn = vi.fn(async () => ({
      items: [],
      total: 100,
      hasMore: true,
    }));

    const res = await searchAggregateSongs("test", 20, {
      offsets: { netease: 20 },
      pages: { netease: 2 },
      deps: { platforms: ["netease"], searchSongsFn },
    });

    expect(res.hasMore).toBe(false);
    expect(res.sources[0].hasMore).toBe(false);
    expect(res.nextOffsets.netease).toBe(20);
    expect(res.nextPages.netease).toBe(2);
  });

  it("取消时保留请求游标并丢弃随后结算的来源", async () => {
    const slow = Promise.withResolvers<{ items: Track[]; total: number; hasMore: boolean }>();
    const controller = new AbortController();
    const onProgress = vi.fn();
    const searchSongsFn = vi.fn(async (platform: Platform) =>
      platform === "netease"
        ? slow.promise
        : { items: [makeTrack("1", "qqmusic")], total: 100, hasMore: true },
    );
    const pending = searchAggregateSongs("test", 20, {
      pages: { qqmusic: 2 },
      sourceTotals: { qqmusic: 90 },
      signal: controller.signal,
      onProgress,
      deps: { platforms: ["netease", "qqmusic"], searchSongsFn },
    });
    await vi.waitFor(() => expect(onProgress).toHaveBeenCalledTimes(1));
    controller.abort();
    await expect(pending).resolves.toMatchObject({
      items: [],
      sources: [],
      total: 0,
      nextPages: { qqmusic: 2 },
      sourceTotals: { qqmusic: 90 },
    });
    slow.resolve({ items: [makeTrack("2", "netease")], total: 1, hasMore: false });
    await slow.promise;
    expect(onProgress).toHaveBeenCalledTimes(1);
  });

  it("支持按来源键对聚合曲目与封面进行客户端筛选", () => {
    const pluginTrack = makeTrack("9", "plugin", {
      plugin: {
        pluginId: "plug",
        source: "mg",
        musicInfo: { id: "9", name: "Track 9" },
      },
    });
    const tracks = [makeTrack("1", "netease"), makeTrack("2", "kugou"), pluginTrack];

    expect(filterAggregateTracks(tracks, "all")).toHaveLength(3);
    expect(filterAggregateTracks(tracks, "netease").map((t) => t.id)).toEqual(["1"]);
    expect(filterAggregateTracks(tracks, getTrackSourceKey(pluginTrack)).map((t) => t.id)).toEqual([
      "9",
    ]);

    const covers: CoverItem[] = [
      { id: "a1", title: "Album 1", trackCount: 10, source: "netease" },
      { id: "a2", title: "Album 2", trackCount: 8, source: "qqmusic" },
    ];
    expect(filterAggregateCovers(covers, "all")).toHaveLength(2);
    expect(filterAggregateCovers(covers, "qqmusic").map((c) => c.id)).toEqual(["a2"]);
  });

  it("聚合封面搜索会为结果附加来源并在分页时仅请求指定来源且不重复累加总数", async () => {
    const searchAlbumsFn = vi.fn(async (platform: Platform, _kw: string, offset: number) => ({
      items: [{ id: `${offset + 1}`, title: `${platform} album`, trackCount: 12 }],
      total: 100,
      hasMore: offset === 0,
    }));

    const first = await searchAggregateCovers("albums", "范特西", 10, {
      deps: { platforms: ["netease", "kugou"], searchAlbumsFn },
    });
    expect(first.items.map((c) => `${c.source}:${c.id}`)).toEqual(["netease:1", "kugou:1"]);
    expect(first.total).toBe(200);

    searchAlbumsFn.mockClear();
    const second = await searchAggregateCovers("albums", "范特西", 10, {
      offsets: first.nextOffsets,
      pages: first.nextPages,
      sourceTotals: first.sourceTotals,
      onlySourceKeys: new Set(["kugou"]),
      deps: { platforms: ["netease", "kugou"], searchAlbumsFn },
    });
    expect(searchAlbumsFn).toHaveBeenCalledTimes(1);
    expect(searchAlbumsFn).toHaveBeenCalledWith("kugou", "范特西", 0, 10, { page: 2 });
    expect(second.total).toBe(200);
  });

  it("仅收集已启用且就绪并声明 musicSearch 能力的插件来源", () => {
    const plugins: PluginInfo[] = [
      {
        enabled: true,
        manifest: {
          id: "p1",
          name: "Plugin One",
          version: "1.0.0",
          grant: ["network"],
          apiLevel: 1,
          hash: "h1",
          installedAt: 0,
          fileName: "p1.js",
        },
        status: {
          state: "ready",
          sources: {
            kw: { name: "酷我", actions: ["musicSearch", "musicUrl"] },
            onlyUrl: { name: "仅播放", actions: ["musicUrl"] },
          },
        },
      },
      {
        enabled: false,
        manifest: {
          id: "p2",
          name: "Disabled Plugin",
          version: "1.0.0",
          grant: ["network"],
          apiLevel: 1,
          hash: "h2",
          installedAt: 0,
          fileName: "p2.js",
        },
        status: {
          state: "ready",
          sources: {
            mg: { name: "咪咕", actions: ["musicSearch"] },
          },
        },
      },
    ];

    const collected = collectSearchablePluginSources(plugins);
    expect(collected).toHaveLength(1);
    expect(collected[0]).toMatchObject({
      pluginId: "p1",
      source: "kw",
      key: makePluginSourceKey("p1", "kw"),
    });
  });
});
