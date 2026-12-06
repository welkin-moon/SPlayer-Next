import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestInnerTube: vi.fn(),
  proxyRoute: vi.fn(),
  warn: vi.fn(),
}));

vi.mock("@main/utils/proxy", () => ({ resolveYTMusicProxyRoute: mocks.proxyRoute }));
vi.mock("@main/utils/logger", () => ({ coreLog: { warn: mocks.warn } }));
vi.mock("../core/request", () => ({
  requestInnerTube: mocks.requestInnerTube,
}));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: () => ({}),
  saveSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));

import { search } from "./search";

const makeRow = (id: string) => ({
  musicResponsiveListItemRenderer: {
    playlistItemData: { videoId: id },
    flexColumns: [
      { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: `Song ${id}` }] } } },
    ],
  },
});

const wrapInitial = (ids: string[], token?: string) => ({
  contents: {
    tabbedSearchResultsRenderer: {
      tabs: [
        {
          tabRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  {
                    musicShelfRenderer: {
                      contents: ids.map(makeRow),
                      ...(token
                        ? { continuations: [{ nextContinuationData: { continuation: token } }] }
                        : {}),
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    },
  },
});

const wrapContinuation = (ids: string[], token?: string) => ({
  continuationContents: {
    musicShelfContinuation: {
      contents: ids.map(makeRow),
      ...(token ? { continuations: [{ nextContinuationData: { continuation: token } }] } : {}),
    },
  },
});

describe("ytmusic search pagination", () => {
  beforeEach(() => {
    mocks.requestInnerTube.mockReset();
    mocks.proxyRoute.mockReturnValue({ ok: true, url: null, dedicated: false });
  });

  it("preserves excess items across pages without dropping or duplicating rows", async () => {
    mocks.requestInnerTube.mockResolvedValue(wrapInitial(["a", "b", "c", "d"]));

    const p1 = await search({ keywords: "test", type: "songs", page: 1, limit: 2 });
    const p2 = await search({ keywords: "test", type: "songs", page: 2, limit: 2 });
    const p3 = await search({ keywords: "test", type: "songs", page: 3, limit: 2 });

    expect(p1.songs?.map((s) => s.id)).toEqual(["a", "b"]);
    expect(p1.hasMore).toBe(true);
    expect(p2.songs?.map((s) => s.id)).toEqual(["c", "d"]);
    expect(p2.hasMore).toBe(false);
    expect(p3.songs).toEqual([]);
    expect(p3.hasMore).toBe(false);
  });

  it("advances past 0-row continuation pages to collect valid items", async () => {
    mocks.requestInnerTube
      .mockResolvedValueOnce(wrapInitial(["s1"], "tok1"))
      .mockResolvedValueOnce(wrapContinuation([], "tok2"))
      .mockResolvedValueOnce(wrapContinuation(["s2", "s3"]));

    const p2 = await search({ keywords: "test", type: "songs", page: 2, limit: 1 });
    expect(p2.songs?.map((s) => s.id)).toEqual(["s2"]);
    expect(p2.hasMore).toBe(true);
  });

  it("使用续页游标消费余项并只请求尚未访问的上游批次", async () => {
    mocks.requestInnerTube
      .mockResolvedValueOnce(wrapInitial(["a", "b", "c"], "t1"))
      .mockResolvedValueOnce({
        onResponseReceivedActions: [
          {
            appendContinuationItemsAction: { continuationItems: [makeRow("d"), makeRow("e")] },
          },
        ],
      });

    const first = await search({ keywords: "query", limit: 2 });
    expect(first.songs?.map((song) => song.id)).toEqual(["a", "b"]);
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(1);

    const second = await search({
      keywords: "query",
      limit: 2,
      page: 2,
      continuation: first.nextContinuation,
    });
    expect(second.songs?.map((song) => song.id)).toEqual(["c", "d"]);
    expect(mocks.requestInnerTube).toHaveBeenLastCalledWith(
      "search",
      { continuation: "t1" },
      expect.anything(),
    );

    const tail = await search({
      keywords: "query",
      limit: 2,
      page: 3,
      continuation: second.nextContinuation,
    });
    expect(tail.songs?.map((song) => song.id)).toEqual(["e"]);
    expect(tail.hasMore).toBe(false);
    expect(tail.nextContinuation).toBeUndefined();
    expect(tail.total).toBe(5);
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(2);
    await expect(
      search({ keywords: "other", limit: 2, continuation: first.nextContinuation }),
    ).resolves.toMatchObject({ code: 410 });
  });

  it("保留第六跳后的游标，并在上游回卷时停止", async () => {
    mocks.requestInnerTube.mockResolvedValueOnce(wrapInitial(["s1"], "t1"));
    for (let hop = 1; hop <= 6; hop++) {
      mocks.requestInnerTube.mockResolvedValueOnce(wrapContinuation([], "t" + (hop + 1)));
    }
    mocks.requestInnerTube.mockResolvedValueOnce(wrapContinuation(["s2"], "t1"));
    const short = await search({ keywords: "query", limit: 2 });
    expect(short.songs?.map((song) => song.id)).toEqual(["s1"]);
    expect(short.hasMore).toBe(true);
    expect(mocks.requestInnerTube).toHaveBeenCalledTimes(7);
    const tail = await search({
      keywords: "query",
      limit: 2,
      continuation: short.nextContinuation,
    });
    expect(tail.songs?.map((song) => song.id)).toEqual(["s2"]);
    expect(tail.hasMore).toBe(false);
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("repeated token"));
  });

  it("区分代理连接与上游 HTTP 失败，输出只携带路由类型和错误码", async () => {
    mocks.proxyRoute.mockReturnValue({
      ok: true,
      url: "socks5://user:secret@127.0.0.1:1080",
      dedicated: true,
    });
    mocks.requestInnerTube
      .mockRejectedValueOnce(
        new TypeError("fetch failed: secret", {
          cause: { code: "ECONNREFUSED", address: "127.0.0.1" },
        }),
      )
      .mockRejectedValueOnce(new Error("YTMusic InnerTube search (WEB_REMIX) HTTP 403"));

    await expect(search({ keywords: "private query" })).rejects.toThrow(
      new Error("YTMusic search (dedicated/socks5): ECONNREFUSED"),
    );
    await expect(search({ keywords: "private query" })).rejects.toThrow(
      new Error("YTMusic search (dedicated/socks5): HTTP 403"),
    );
  });
});
