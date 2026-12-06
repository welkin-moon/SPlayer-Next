import type { TransitionMode } from "./automix";
import type { Platform } from "./platform";
import type { Track, PlayerState, RepeatMode, ShuffleMode, TransitionPreference } from "./player";
import type { OnlineQualityLevel } from "./plugin";

/** 渲染端全屏播放器布局 */
export type RendererPlayerLayout = "classic" | "fullCover" | "fullLyric" | "apple";

/** 渲染端持有并开放给外部控制的播放配置子集 */
export interface RendererPlaybackSettings {
  songLevel: OnlineQualityLevel;
  allowTrialPlay: boolean;
  preloadNextTrack: boolean;
  transitionMode: TransitionMode;
  transitionPreference: TransitionPreference;
  pauseOnDeviceSwitch: boolean;
  rememberDeviceVolume: boolean;
  layout: RendererPlayerLayout;
}

/** 渲染端播放配置局部更新载荷 */
export type RendererPlaybackSettingsPatch = Partial<RendererPlaybackSettings>;

export interface PlaybackStatusSnapshot {
  state: PlayerState;
  positionMs: number;
  durationMs: number;
  volume: number;
  isFinished: boolean;
  /** 当前曲目在整个队列中的索引，无当前队列项时为 -1 */
  currentIndex: number;
  repeat: RepeatMode;
  shuffle: ShuffleMode;
}

/** 播放队列分页参数 */
export interface PlaybackQueueOptions {
  offset?: number;
  limit?: number;
}

/** 按当前播放顺序读取的队列快照 */
export interface PlaybackQueueSnapshot {
  tracks: Track[];
  total: number;
  /** 当前曲目在整个队列中的索引，无当前队列项时为 -1 */
  currentIndex: number;
  offset: number;
}

export interface OnlineSearchOptions {
  platform: Platform;
  query: string;
  page?: number;
  limit?: number;
}

export interface OnlineSearchResult {
  platform: Platform;
  page: number;
  total: number;
  hasMore: boolean;
  tracks: Track[];
}
