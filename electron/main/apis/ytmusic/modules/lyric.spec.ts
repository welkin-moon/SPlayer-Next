import { describe, expect, it, vi } from "vitest";
vi.mock("../core/request", () => ({ requestInnerTube: vi.fn() }));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: () => ({}),
  saveSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));
import { extractLyricsBrowseId, parseLyricsBrowseResponse } from "./lyric";

describe("ytmusic lyric module parsers", () => {
  it("extracts MPLYt_ browseId from InnerTube next response", () => {
    const nextPayload = {
      contents: {
        singleColumnMusicWatchNextResultsRenderer: {
          tabbedRenderer: {
            watchNextTabbedResultsRenderer: {
              tabs: [
                {
                  tabRenderer: {
                    title: "Up next",
                    endpoint: { browseEndpoint: { browseId: "FEother" } },
                  },
                },
                {
                  tabRenderer: {
                    title: "Lyrics",
                    endpoint: { browseEndpoint: { browseId: "MPLYt_abc123" } },
                  },
                },
              ],
            },
          },
        },
      },
    };

    expect(extractLyricsBrowseId(nextPayload)).toBe("MPLYt_abc123");
    expect(extractLyricsBrowseId({})).toBeNull();
  });

  it("prioritizes synced timedLyricsRenderer even when plain description shelf appears first", () => {
    const browsePayload = {
      contents: {
        singleColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        musicDescriptionShelfRenderer: {
                          description: { runs: [{ text: "Plain fallback" }] },
                        },
                      },
                      {
                        timedLyricsRenderer: {
                          timedLyricsContent: {
                            timedLyricsData: [
                              {
                                lyricLine: "Bad null time",
                                cueRange: { startTimeMilliseconds: null },
                              },
                              {
                                lyricLine: "Bad empty time",
                                cueRange: { startTimeMilliseconds: "" },
                              },
                              {
                                lyricLine: "Bad boolean time",
                                cueRange: { startTimeMilliseconds: false },
                              },
                              {
                                lyricLine: "Bad negative time",
                                cueRange: { startTimeMilliseconds: "-500" },
                              },
                              {
                                lyricLine: "First line",
                                cueRange: { startTimeMilliseconds: "12340" },
                              },
                              {
                                lyricLine: "Second line",
                                cueRange: { startTimeMilliseconds: "65050" },
                              },
                            ],
                          },
                          footer: { runs: [{ text: "Source: LyricFind" }] },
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
    };

    expect(parseLyricsBrowseResponse(browsePayload)).toEqual({
      lrc: "[00:12.34]First line\n[01:05.05]Second line",
      synced: true,
      source: "Source: LyricFind",
    });
  });

  it("falls back to plain description shelf lyrics when timed lyrics are absent", () => {
    const browsePayload = {
      contents: {
        singleColumnBrowseResultsRenderer: {
          tabs: [
            {
              tabRenderer: {
                content: {
                  sectionListRenderer: {
                    contents: [
                      {
                        musicDescriptionShelfRenderer: {
                          description: { runs: [{ text: "Line A\nLine B" }] },
                          footer: { runs: [{ text: "Source: Musixmatch" }] },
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
    };

    expect(parseLyricsBrowseResponse(browsePayload)).toEqual({
      lrc: "Line A\nLine B",
      synced: false,
      source: "Source: Musixmatch",
    });
  });
});
