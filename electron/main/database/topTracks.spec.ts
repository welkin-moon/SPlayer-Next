import { describe, expect, it } from "vitest";
import type { Track } from "@shared/types/player";
import { mergeTopTracks } from "./topTracks";

const track = (
  source: Track["source"],
  id: string,
  title = "船歌优稳 Sea Shanties Resounding",
): Track => ({
  id,
  source,
  title,
  artists: [{ name: "HOYO-MiX" }],
  duration: 127262,
  ...(source === "local" ? { path: "E:/music/Sea Shanties Resounding.flac" } : {}),
});
const row = (data: Track, plays: number, last_played: number) => ({
  track_json: JSON.stringify(data),
  plays,
  last_played,
});

describe("most-played songs across sources", () => {
  it("merges local, official NetEase and disabled plugin history into one playable local entry", () => {
    const rows = [
      row(track("plugin", "plugin:disabled"), 21, 3),
      row(track("local", "E:/music/song.flac"), 20, 2),
      row(track("netease", "2756018746"), 5, 1),
      row(track("netease", "other", "Another Song"), 4, 4),
    ];
    const top = mergeTopTracks(rows, 6, () => true);
    expect(top).toHaveLength(2);
    expect(top[0].playCount).toBe(46);
    expect(top[0].track.source).toBe("local");
  });

  it("uses official NetEase when the local music file is unavailable", () => {
    const rows = [
      row(track("plugin", "plugin:disabled"), 21, 3),
      row(track("local", "E:/gone.flac"), 20, 2),
      row(track("netease", "2756018746"), 5, 1),
    ];
    const top = mergeTopTracks(rows, 6, () => false);
    expect(top).toHaveLength(1);
    expect(top[0].track.source).toBe("netease");
    expect(top[0].playCount).toBe(46);
  });

  it("never presents a plugin-only historical entry as playable", () => {
    expect(mergeTopTracks([row(track("plugin", "disabled"), 80, 1)], 6, () => true)).toEqual([]);
  });

  it("does not merge different recordings with distinct durations or artists", () => {
    const shorter = { ...track("netease", "a"), duration: 110000 };
    const otherArtist = { ...track("netease", "b"), artists: [{ name: "Someone else" }] };
    const top = mergeTopTracks(
      [row(track("netease", "2756018746"), 10, 3), row(shorter, 5, 2), row(otherArtist, 6, 1)],
      6,
      () => true,
    );
    expect(top).toHaveLength(3);
  });

  it("groups the same song across platform IDs with normalized whitespace", () => {
    const spaced = {
      ...track("netease", "2756018746"),
      title: " 船歌优稳   Sea Shanties Resounding ",
    };
    const top = mergeTopTracks(
      [row(track("netease", "base"), 5, 1), row(spaced, 7, 2)],
      6,
      () => false,
    );
    expect(top).toHaveLength(1);
    expect(top[0].playCount).toBe(12);
  });
});
