import { describe, expect, it, vi } from "vitest";
vi.mock("@main/utils/proxy", () => ({ resolveYTMusicProxyRoute: vi.fn() }));
vi.mock("./request", () => ({ requestInnerTube: vi.fn() }));
vi.mock("@main/utils/logger", () => ({ coreLog: { warn: vi.fn(), debug: vi.fn() } }));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: () => ({}),
  saveSessionCookies: vi.fn(),
  clearSessionCookies: vi.fn(),
}));
import {
  extractText,
  parseDurationMs,
  pickThumbnails,
  parseSongRenderer,
  parseAlbumRenderer,
  parseArtistRenderer,
  parsePlaylistRenderer,
} from "./parser";
import { parseSearchResponse } from "../modules/search";
import { parseAlbumBrowseResponse } from "../modules/album";
import { parseArtistBrowseResponse } from "../modules/artist";
import {
  normalizePlaylistBrowseId,
  parsePlaylistBrowseResponse,
  parsePlaylistContinuation,
} from "../modules/playlist";
import { parseAccountMenuResponse } from "../modules/user_detail";

const makeSongRenderer = (overrides: Record<string, unknown> = {}) => ({
  playlistItemData: { videoId: "dQw4w9WgXcQ" },
  thumbnail: {
    musicThumbnailRenderer: {
      thumbnail: {
        thumbnails: [
          {
            url: "https://lh3.googleusercontent.com/abc=w60-h60-l90-rj",
            width: 60,
            height: 60,
          },
        ],
      },
    },
  },
  badges: [
    {
      musicInlineBadgeRenderer: {
        icon: { iconType: "MUSIC_EXPLICIT_BADGE" },
      },
    },
  ],
  flexColumns: [
    {
      musicResponsiveListItemFlexColumnRenderer: {
        text: { runs: [{ text: "Never Gonna Give You Up" }] },
      },
    },
    {
      musicResponsiveListItemFlexColumnRenderer: {
        text: {
          runs: [
            {
              text: "Rick Astley",
              navigationEndpoint: {
                browseEndpoint: {
                  browseId: "UCuAXFkgsw1L7xaCfnd5JJOw",
                  browseEndpointContextSupportedConfigs: {
                    browseEndpointContextMusicConfig: {
                      pageType: "MUSIC_PAGE_TYPE_ARTIST",
                    },
                  },
                },
              },
            },
            { text: " • " },
            {
              text: "Whenever You Need Somebody",
              navigationEndpoint: {
                browseEndpoint: {
                  browseId: "MPREb_12345",
                  browseEndpointContextSupportedConfigs: {
                    browseEndpointContextMusicConfig: {
                      pageType: "MUSIC_PAGE_TYPE_ALBUM",
                    },
                  },
                },
              },
            },
            { text: " • " },
            { text: "3:33" },
          ],
        },
      },
    },
  ],
  ...overrides,
});

describe("ytmusic parser", () => {
  it("parses mm:ss and hh:mm:ss durations to milliseconds", () => {
    expect(parseDurationMs("3:33")).toBe(213_000);
    expect(parseDurationMs("1:02:05")).toBe(3_725_000);
    expect(parseDurationMs("invalid")).toBe(0);
  });

  it("handles malformed runs and non-string thumbnails defensively without throwing", () => {
    expect(extractText({ runs: [null, { text: 123 }, { text: "OK" }] })).toBe("OK");
    expect(pickThumbnails([null, { url: 42 }, { url: "" }])).toEqual({});
    const res = pickThumbnails([
      { url: "https://lh3.googleusercontent.com/cover=w60-h60-l90-rj", width: 60, height: 60 },
    ]);
    expect(res.cover).toBe("https://lh3.googleusercontent.com/cover=w300-h300-l90-rj");
    expect(res.coverOriginal).toBe("https://lh3.googleusercontent.com/cover=w1024-h1024-l90-rj");
  });

  it("parses song renderer and two-row song card", () => {
    const song = parseSongRenderer(makeSongRenderer());
    expect(song).toEqual({
      id: "dQw4w9WgXcQ",
      name: "Never Gonna Give You Up",
      artist: "Rick Astley",
      artists: [{ id: "UCuAXFkgsw1L7xaCfnd5JJOw", name: "Rick Astley" }],
      album: "Whenever You Need Somebody",
      albumId: "MPREb_12345",
      cover: "https://lh3.googleusercontent.com/abc=w300-h300-l90-rj",
      coverOriginal: "https://lh3.googleusercontent.com/abc=w1024-h1024-l90-rj",
      duration: 213_000,
      explicit: true,
    });

    const twoRowSong = parseSongRenderer({
      title: { runs: [{ text: "Two Row Song" }] },
      subtitle: { simpleText: "Singer X • 3:10" },
      navigationEndpoint: { watchEndpoint: { videoId: "vidTwoRow" } },
    });
    expect(twoRowSong).toMatchObject({
      id: "vidTwoRow",
      name: "Two Row Song",
      artist: "Singer X",
      duration: 190_000,
    });
    expect(normalizePlaylistBrowseId("RDCLAK5uy_abc")).toBe("RDCLAK5uy_abc");
    expect(normalizePlaylistBrowseId("PL123")).toBe("VLPL123");
  });

  it("rejects cross-category browse targets to prevent mis-classification", () => {
    const artistRow = {
      navigationEndpoint: {
        browseEndpoint: {
          browseId: "UCartistOnly",
          browseEndpointContextSupportedConfigs: {
            browseEndpointContextMusicConfig: { pageType: "MUSIC_PAGE_TYPE_ARTIST" },
          },
        },
      },
      flexColumns: [
        {
          musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: "Artist Only" }] } },
        },
      ],
    };
    expect(parseAlbumRenderer(artistRow)).toBeNull();
    expect(parsePlaylistRenderer(artistRow)).toBeNull();
    expect(parseArtistRenderer(artistRow)?.id).toBe("UCartistOnly");
  });

  it("parses search responses across all 4 categories with continuation pagination", () => {
    const wrapSearch = (items: unknown[], token?: string) => ({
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
                          contents: items,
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

    const songsRes = parseSearchResponse(
      wrapSearch([{ musicResponsiveListItemRenderer: makeSongRenderer() }], "tok_page2"),
      "songs",
      10,
      1,
    );
    expect(songsRes).toMatchObject({ total: 11, hasMore: true });
    expect((songsRes.songs as Array<{ id: string }>)[0].id).toBe("dQw4w9WgXcQ");

    const albumRes = parseSearchResponse(
      wrapSearch([
        {
          musicResponsiveListItemRenderer: {
            navigationEndpoint: { browseEndpoint: { browseId: "MPREb_album1" } },
            flexColumns: [
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: [{ text: "Test Album" }] },
                },
              },
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: {
                    runs: [
                      { text: "Album" },
                      { text: " • " },
                      { text: "Artist A" },
                      { text: " • " },
                      { text: "2024" },
                    ],
                  },
                },
              },
            ],
          },
        },
      ]),
      "albums",
      10,
    );
    expect((albumRes.albums as Array<{ id: string; year?: string }>)[0]).toMatchObject({
      id: "MPREb_album1",
      year: "2024",
    });

    const artistRes = parseSearchResponse(
      wrapSearch([
        {
          musicResponsiveListItemRenderer: {
            navigationEndpoint: { browseEndpoint: { browseId: "UCartist1" } },
            flexColumns: [
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: [{ text: "Artist One" }] },
                },
              },
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: [{ text: "1.2M subscribers" }] },
                },
              },
            ],
          },
        },
      ]),
      "artists",
      10,
    );
    expect((artistRes.artists as Array<{ id: string }>)[0].id).toBe("UCartist1");

    const playlistRes = parseSearchResponse(
      wrapSearch([
        {
          musicResponsiveListItemRenderer: {
            navigationEndpoint: { browseEndpoint: { browseId: "VLPL123" } },
            flexColumns: [
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: [{ text: "Chill Mix" }] },
                },
              },
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: [{ text: "Creator X" }, { text: " • " }, { text: "42 songs" }] },
                },
              },
            ],
          },
        },
      ]),
      "playlists",
      10,
    );
    expect((playlistRes.playlists as Array<{ id: string; trackCount?: number }>)[0]).toMatchObject({
      id: "VLPL123",
      trackCount: 42,
    });
  });

  it("parses album nested description, playlist continuation, account menu, and rejects empty browse", () => {
    expect(parseAlbumBrowseResponse({}, "MPREb_missing").code).toBe(404);
    expect(parseArtistBrowseResponse({}, "UCmissing").code).toBe(404);
    expect(parsePlaylistBrowseResponse({}, "PLmissing").code).toBe(404);

    const albumRes = parseAlbumBrowseResponse(
      {
        header: {
          musicResponsiveHeaderRenderer: {
            title: { runs: [{ text: "My Album" }] },
            description: {
              musicDescriptionShelfRenderer: {
                description: { runs: [{ text: "Nested album bio" }] },
              },
            },
          },
        },
      },
      "MPREb_test",
    );
    expect(albumRes).toMatchObject({
      code: 200,
      name: "My Album",
      description: "Nested album bio",
    });

    const cont = parsePlaylistContinuation({
      continuationContents: {
        musicPlaylistShelfContinuation: {
          contents: [{ musicResponsiveListItemRenderer: makeSongRenderer() }],
          continuations: [{ nextContinuationData: { continuation: "next_tok" } }],
        },
      },
    });
    expect(cont.songs).toHaveLength(1);
    expect(cont.continuation).toBe("next_tok");

    const profile = parseAccountMenuResponse({
      actions: [
        {
          openPopupAction: {
            popup: {
              multiPageMenuRenderer: {
                header: {
                  activeAccountHeaderRenderer: {
                    accountName: { runs: [{ text: "Alice" }] },
                    channelHandle: { runs: [{ text: "@alice" }] },
                    accountPhoto: {
                      thumbnails: [
                        { url: "https://lh3.googleusercontent.com/avatar=s88", width: 88 },
                      ],
                    },
                  },
                },
                sections: [
                  {
                    multiPageMenuSectionRenderer: {
                      items: [
                        {
                          compactLinkRenderer: { title: { runs: [{ text: "Paid memberships" }] } },
                        },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      ],
    });
    expect(profile).toEqual({
      userId: "@alice",
      nickname: "Alice",
      avatarUrl: "https://lh3.googleusercontent.com/avatar=w300-h300-l90-rj",
      isVip: false,
    });

    const premiumProfile = parseAccountMenuResponse({
      actions: [
        {
          openPopupAction: {
            popup: {
              multiPageMenuRenderer: {
                header: {
                  activeAccountHeaderRenderer: {
                    accountName: { runs: [{ text: "Bob" }] },
                    channelHandle: { runs: [{ text: "@bob" }] },
                    badges: [{ metadataBadgeRenderer: { icon: { iconType: "YOUTUBE_PREMIUM" } } }],
                  },
                },
              },
            },
          },
        },
      ],
    });
    expect(premiumProfile?.isVip).toBe(true);
  });
});
