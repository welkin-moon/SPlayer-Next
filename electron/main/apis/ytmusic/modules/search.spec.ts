import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requestInnerTube: vi.fn(),
}));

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
    vi.clearAllMocks();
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
});
