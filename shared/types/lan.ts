import type { LyricLine } from "lyric-kit";
import type { PlaybackStatusSnapshot } from "./music";
import type { Track, TrackSource } from "./player";

export interface LanInterface {
  name: string;
  address: string;
}

export interface LanStatus {
  address: string;
  pairingCode: string;
  pairingExpiresAt: number;
}

export interface LanTrackRef {
  id: string;
  source: TrackSource;
  extId?: string;
  mediaId?: string;
  title?: string;
  duration?: number;
  artists?: string[];
}

export interface LanPlayback extends PlaybackStatusSnapshot {
  track: Track | null;
  speed: number;
  lyricOffsetMs: number;
  lyricVersion: number;
}

export interface LanLyrics {
  version: number;
  lines: LyricLine[];
}
