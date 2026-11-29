/**
 * 播放控制聚合入口
 *
 * 把"外部来源"（系统媒体、HTTP/WS 外部 API、插件）发起的播放控制
 * 收敛到一处：引擎直控 + 必要时通知渲染层补记账。
 */

import { randomUUID } from "node:crypto";
import { getMainWindow } from "@main/window";
import { queueQuerySchema } from "@main/services/music";
import { getPlayer } from "@main/services/engine";
import * as neteaseScrobble from "@main/services/neteaseScrobble";
import * as lastfm from "@main/services/lastfm";
import { sendToMain } from "@main/utils/broadcast";
import { toMs } from "@main/utils/time";
import type {
  PlaybackContext,
  ShuffleMode,
  RepeatMode,
  Track,
  PlayerState,
} from "@shared/types/player";
import type {
  PlaybackStatusSnapshot,
  PlaybackQueueOptions,
  PlaybackQueueSnapshot,
  RendererPlaybackSettings,
  RendererPlaybackSettingsPatch,
} from "@shared/types/music";
import { getTrayPlayMode } from "@main/services/tray";

let currentIndex = -1;

const RENDERER_REQUEST_TIMEOUT_MS = 5000;

/**
 * 向主窗口发起一次请求-响应交互，超时自动清理监听
 * @param channelPrefix - 响应通道前缀
 * @param timeoutMessage - 超时错误信息
 * @param buildEvent - 构造发往主窗口的播放事件
 * @returns 主窗口回传的响应数据
 */
const requestMainWindow = async <T>(
  channelPrefix: string,
  timeoutMessage: string,
  buildEvent: (requestId: string) => Record<string, unknown>,
): Promise<T> => {
  const window = getMainWindow();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error("Playback window is unavailable");
  }
  const requestId = randomUUID();
  const channel = `${channelPrefix}:${requestId}`;
  const ipc = window.webContents.ipc;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      ipc.removeListener(channel, receive);
      reject(new Error(timeoutMessage));
    }, RENDERER_REQUEST_TIMEOUT_MS);
    const receive = (_event: Electron.IpcMainEvent, payload: T): void => {
      clearTimeout(timer);
      resolve(payload);
    };
    ipc.once(channel, receive);
    window.webContents.send("player:event", buildEvent(requestId));
  });
};

/**
 * 跳转（毫秒）
 *
 * 返回的 Promise 透传引擎结果：WS/REST 等外部入口据此反馈失败；插件侧即发即忘，自行忽略即可。
 * @param positionMs - 目标位置（毫秒）
 */
const seek = (positionMs: number): Promise<void> => {
  sendToMain("player:event", { type: "seek", data: { position: positionMs } });
  return getPlayer().seek(positionMs / 1000);
};

/**
 * 向主窗口按需读取队列，超时自动移除响应监听
 * @param options - 队列偏移与返回条数
 * @returns 当前播放顺序的队列分页及播放索引
 */
const getQueue = async (options: PlaybackQueueOptions = {}): Promise<PlaybackQueueSnapshot> => {
  const query = queueQuerySchema.parse(options);
  return requestMainWindow<PlaybackQueueSnapshot>(
    "player:queue-response",
    "Reading the playback queue timed out",
    (requestId) => ({ type: "getQueue", data: { requestId, ...query } }),
  );
};

/**
 * 读取渲染进程持有的播放配置子集
 * @returns 渲染端播放配置快照
 */
const getRendererSettings = (): Promise<RendererPlaybackSettings> =>
  requestMainWindow<RendererPlaybackSettings>(
    "player:renderer-settings-response",
    "Reading renderer playback settings timed out",
    (requestId) => ({ type: "getRendererSettings", data: { requestId } }),
  );

/**
 * 更新渲染进程持有的播放配置子集
 * @param patch - 允许修改的渲染端播放配置补丁
 * @returns 更新后的渲染端播放配置快照
 */
const updateRendererSettings = (
  patch: RendererPlaybackSettingsPatch,
): Promise<RendererPlaybackSettings> =>
  requestMainWindow<RendererPlaybackSettings>(
    "player:renderer-settings-response",
    "Updating renderer playback settings timed out",
    (requestId) => ({ type: "updateRendererSettings", data: { requestId, patch } }),
  );

export const playerControl = {
  getQueue,
  getRendererSettings,
  updateRendererSettings,
  /**
   * 保存主窗口同步的队列索引，供各外部入口共用
   * @param index - 当前队列索引，无当前队列项时为 -1
   */
  syncQueueIndex: (index: number): void => {
    currentIndex = index;
  },
  /**
   * 读取播放状态并统一时间单位为毫秒
   * @returns 播放状态、当前队列索引、音量与播放模式
   */
  getStatus: (): PlaybackStatusSnapshot => {
    const status = getPlayer().getStatus();
    return {
      state: status.state as PlayerState,
      positionMs: toMs(status.position),
      durationMs: toMs(status.duration),
      volume: status.volume,
      isFinished: status.isFinished,
      currentIndex,
      ...getTrayPlayMode(),
    };
  },
  play: (): void =>
    void getPlayer()
      .play()
      .catch(() => {}),
  pause: (): void => getPlayer().pause(),
  stop: (): void => {
    neteaseScrobble.onStopped();
    lastfm.onStopped();
    getPlayer().stop();
  },
  next: (): void => sendToMain("player:event", { type: "next" }),
  prev: (): void => sendToMain("player:event", { type: "prev" }),
  setShuffle: (mode: ShuffleMode): void =>
    sendToMain("player:event", { type: "setShuffle", data: { mode } }),
  setRepeat: (mode: RepeatMode): void =>
    sendToMain("player:event", { type: "setRepeat", data: { mode } }),
  playTrack: (track: Track): void =>
    sendToMain("player:event", { type: "playTrack", data: { track } }),
  /**
   * 用指定曲目列表替换播放队列并从目标索引开始播放
   * @param tracks - 曲目数组
   * @param startIndex - 起始播放索引，缺省遵循当前随机模式
   * @param context - 可选播放来源上下文
   */
  playTracks: (tracks: Track[], startIndex?: number, context?: PlaybackContext): void =>
    sendToMain("player:event", { type: "playTracks", data: { tracks, startIndex, context } }),
  addToQueue: (tracks: Track[], position: "next" | "end"): void =>
    sendToMain("player:event", { type: "addToQueue", data: { tracks, position } }),
  /** 切换当前播放曲目的喜欢状态 */
  toggleLike: (): void => sendToMain("player:event", { type: "toggleLike" }),
  /**
   * 将主进程切换的输出设备 ID 同步到渲染进程设置
   * @param deviceId - 设备 ID，null 表示跟随系统默认
   */
  syncOutputDevice: (deviceId: string | null): void =>
    sendToMain("player:event", { type: "syncOutputDevice", data: { deviceId } }),
  seek,
  setVolume: (volume: number): void => getPlayer().setVolume(volume),
  /** 当前播放进度（毫秒） */
  getPosition: (): number => toMs(getPlayer().getPosition()),
};
