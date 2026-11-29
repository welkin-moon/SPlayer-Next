import { describe, expect, it } from "vitest";
import {
  ytmAlbumToCoverItem,
  ytmArtistToCoverItem,
  ytmPlaylistToCoverItem,
  ytmSongToTrack,
} from "./ytmusic";

describe("ytmusic formatters", () => {
  it("formats YTMSong into Track", () => {
    const track = ytmSongToTrack({
      id: "vid123",
      name: "Song Title",
      artist: "Artist A / Artist B",
      artists: [
        { id: "UC1", name: "Artist A" },
        { id: "UC2", name: "Artist B" },
      ],
      album: "Album One",
      albumId: "MPREb_1",
      cover: "https://example.com/300.jpg",
      coverOriginal: "https://example.com/1024.jpg",
      duration: 185_000,
      explicit: true,
    });

    expect(track).toEqual({
      id: "vid123",
      source: "ytmusic",
      title: "Song Title",
      artists: [
        { id: "UC1", name: "Artist A" },
        { id: "UC2", name: "Artist B" },
      ],
      album: {
        id: "MPREb_1",
        name: "Album One",
        cover: "https://example.com/300.jpg",
      },
      duration: 185_000,
      explicit: true,
      cover: "https://example.com/300.jpg",
      coverOriginal: "https://example.com/1024.jpg",
    });
  });

  it("formats album, artist and playlist items into CoverItem", () => {
    expect(
      ytmAlbumToCoverItem({
        id: "MPREb_1",
        name: "Album One",
        cover: "https://example.com/a.jpg",
        artist: "Artist A",
        year: "2024",
        trackCount: 10,
      }),
    ).toEqual({
      id: "MPREb_1",
      title: "Album One",
      cover: "https://example.com/a.jpg",
      subtitle: "Artist A · 2024",
      trackCount: 10,
    });

    expect(
      ytmArtistToCoverItem({
        id: "UC1",
        name: "Artist A",
        cover: "https://example.com/ar.jpg",
        subscribers: "2M subscribers",
      }),
    ).toEqual({
      id: "UC1",
      title: "Artist A",
      cover: "https://example.com/ar.jpg",
      subtitle: "2M subscribers",
      trackCount: 0,
    });

    expect(
      ytmPlaylistToCoverItem({
        id: "VLPL1",
        name: "Roadtrip",
        cover: "https://example.com/p.jpg",
        creator: "Curator",
        trackCount: 25,
      }),
    ).toEqual({
      id: "VLPL1",
      title: "Roadtrip",
      cover: "https://example.com/p.jpg",
      subtitle: "Curator",
      trackCount: 25,
    });
  });
});
