import { afterEach, describe, expect, it, vi } from "vitest";
import { searchAggregateSongs, searchSongs, type AggregateSearchResult } from "./index";
import type { Track } from "@shared/types/player";
import type { CoverItem } from "@/types/artist";
import type { Platform } from "@shared/types/platform";

const mocks = vi.hoisted(() => ({ kgRequest: vi.fn(), kgGatewayRequest: vi.fn() }));
vi.mock("@main/apis/kugou/core/request", () => mocks);
vi.mock("@main/store", () => ({ store: { get: vi.fn() } }));

const { default: kgSearch } = await vi.importActual<{
  default: (params: Record<string, unknown>) => Promise<unknown>;
}>("@main/apis/kugou/modules/search");

afterEach(() => vi.unstubAllGlobals());

/** 让渲染端发出正常 IPC 请求，测试中替换服务端响应 */
const installApi = (call: ReturnType<typeof vi.fn>) => {
  vi.stubGlobal("api", { apis: { call } });
};

/** 生成有效的 QQ 归一化歌曲，供真实渲染端转换器消费 */
const qmRows = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({ id: String(start + i), name: "QQ song" }));

/** 生成一组酷狗歌曲，主进程会展开其中的另一个版本 */
const kgGroup = (id: number) => ({
  audio_id: id,
  hash: String(id),
  songname: "KG song",
  group: [{ audio_id: id + 100, hash: "alt-" + id, songname: "KG alternate" }],
});

describe("搜索服务端分页", () => {
  it("QQ 短页 12/20 和酷狗展开 40/20 都连续请求第二页并在页尾停止", async () => {
    const call = vi.fn(
      async (platform: Platform, _name: string, params: Record<string, unknown>) => {
        if (platform === "kugou") return { ok: true, data: await kgSearch(params) };
        return {
          ok: true,
          data: { total: 21, songs: params.page === 1 ? qmRows(1, 12) : qmRows(21, 1) },
        };
      },
    );
    installApi(call);
    mocks.kgRequest
      .mockResolvedValueOnce({
        status: 1,
        data: { total: 21, info: Array.from({ length: 20 }, (_, i) => kgGroup(i + 1)) },
      })
      .mockResolvedValueOnce({ status: 1, data: { total: 21, info: [kgGroup(21)] } });
    const deps = { platforms: ["qqmusic", "kugou"] as const };

    const first = await searchAggregateSongs("歌曲", 20, { deps });
    expect(first.sources.map(({ count, hasMore }) => [count, hasMore])).toEqual([
      [12, true],
      [40, true],
    ]);
    expect(first.items.filter((item) => item.id === "1").map((item) => item.source)).toEqual([
      "qqmusic",
      "kugou",
    ]);

    const second = await searchAggregateSongs("歌曲", 20, {
      deps,
      offsets: first.nextOffsets,
      pages: first.nextPages,
      continuations: first.nextContinuations,
    });
    expect(second.sources.map(({ count, hasMore }) => [count, hasMore])).toEqual([
      [1, false],
      [2, false],
    ]);
    expect(call.mock.calls.map(([platform, , params]) => [platform, params.page])).toEqual([
      ["qqmusic", 1],
      ["kugou", 1],
      ["qqmusic", 2],
      ["kugou", 2],
    ]);
    expect(new URL(mocks.kgRequest.mock.calls[1][0]).searchParams.get("page")).toBe("2");
  });

  it("NCM 用原始服务端条目推进 offset，并接受 code 200 的空响应", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { code: 200, result: { songCount: 40, songs: [{ id: 100, name: "NCM" }] } },
      })
      .mockResolvedValueOnce({ ok: true, status: 200, body: { code: 200, data: [] } })
      .mockResolvedValueOnce({ ok: true, status: 200, body: { code: 200, result: {} } });
    installApi(call);
    const deps = { platforms: ["netease"] as const };
    const first = await searchAggregateSongs("歌曲", 20, { deps, offsets: { netease: 20 } });
    expect(first.nextOffsets.netease).toBe(21);
    const tail = await searchAggregateSongs("歌曲", 20, { deps, offsets: first.nextOffsets });
    expect(call).toHaveBeenLastCalledWith(
      "netease",
      "cloudsearch",
      expect.objectContaining({ offset: 21 }),
    );
    expect(tail.sources[0]).toMatchObject({ count: 0, hasMore: false });
    expect(tail.sources[0].error).toBeUndefined();
  });

  it("慢来源仍未完成时发布成功结果，并只重试业务失败的来源", async () => {
    const { promise: slow, resolve } = Promise.withResolvers<unknown>();
    const call = vi.fn(async (platform: Platform) => {
      if (platform === "netease") return slow;
      if (platform === "kugou") return { ok: true, data: await kgSearch({ keywords: "歌曲" }) };
      return { ok: true, data: { total: 1, songs: qmRows(1, 1) } };
    });
    mocks.kgRequest
      .mockResolvedValueOnce({ status: 0, error_code: 100 })
      .mockResolvedValueOnce({ status: 1 })
      .mockResolvedValueOnce({ status: 1, data: { total: 0 } })
      .mockRejectedValueOnce(new Error("KG HTTP 503"));
    installApi(call);
    const progress = vi.fn<(event: AggregateSearchResult<Track | CoverItem>) => void>();
    const deps = { platforms: ["netease", "qqmusic", "kugou"] as const };
    const pending = searchAggregateSongs("歌曲", 20, { deps, onProgress: progress });
    await vi.waitFor(() => {
      const update = progress.mock.lastCall?.[0];
      expect(update?.items.map((item) => item.source)).toEqual(["qqmusic"]);
      expect(update?.sources.find((src) => src.key === "kugou")?.error).toContain(
        "missing result data",
      );
      expect(update?.sources.some((src) => src.key === "netease")).toBe(false);
    });
    resolve({ ok: true, status: 200, body: { code: 500 } });
    const result = await pending;
    expect(result.sources.find((src) => src.key === "netease")?.error).toContain("code 500");
    expect(result.items).toHaveLength(1);

    call.mockClear();
    const retry = await searchAggregateSongs("歌曲", 20, {
      deps,
      onlySourceKeys: new Set(["kugou"]),
      pages: result.nextPages,
      offsets: result.nextOffsets,
    });
    expect(call.mock.calls).toEqual([["kugou", "search", expect.objectContaining({ page: 1 })]]);
    expect(retry.sources[0]).toMatchObject({ count: 0, hasMore: false });
    expect(retry.sources[0].error).toBeUndefined();
  });

  it("YTM 仅在有续页游标时继续空批次，重试沿用原游标", async () => {
    const call = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        data: { code: 200, total: 20, hasMore: true, songs: [], nextContinuation: "next" },
      })
      .mockResolvedValueOnce({ ok: false, error: "ECONNRESET" })
      .mockResolvedValueOnce({
        ok: true,
        data: { code: 200, total: 0, hasMore: false, songs: [] },
      });
    installApi(call);
    const deps = { platforms: ["ytmusic"] as const };
    const first = await searchAggregateSongs("歌曲", 20, { deps });
    expect(first.hasMore).toBe(true);
    const retryParams = { deps, pages: first.nextPages, continuations: first.nextContinuations };
    const failed = await searchAggregateSongs("歌曲", 20, retryParams);
    expect(failed.nextContinuations.ytmusic).toBe("next");
    const tail = await searchAggregateSongs("歌曲", 20, {
      ...retryParams,
      continuations: failed.nextContinuations,
    });
    expect(call.mock.lastCall?.[2]).toMatchObject({ page: 2, continuation: "next" });
    expect(tail.hasMore).toBe(false);
    expect(tail.nextContinuations).toEqual({});
  });

  it("标签编辑器的旧首批调用仍可使用 offset", async () => {
    const call = vi.fn().mockResolvedValue({ ok: true, data: { total: 1, songs: qmRows(1, 1) } });
    installApi(call);
    await expect(searchSongs("qqmusic", "歌曲", 0, 10)).resolves.toMatchObject({ hasMore: false });
    expect(call.mock.lastCall?.[2]).toMatchObject({ page: 1, limit: 10 });
  });
});
