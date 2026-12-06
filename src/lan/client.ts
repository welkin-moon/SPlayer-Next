import { ref } from "vue";
import type { LanTrackRef } from "@shared/types/lan";
import type { Track } from "@shared/types/player";

let enabled = false;
export const lanSession = ref(false);
export const lanPasswordProtected = ref(false);
export const lanError = ref("");

/** 判断当前渲染器是否由局域网网页入口启动 */
export const isLanClient = (): boolean => enabled;

/** 选择网页播放分支，保留桌面启动路径 */
export const enableLanClient = (): void => {
  enabled = true;
};

/**
 * 通过同源配对会话调用主进程
 * @param path - 局域网 API 路径
 * @param body - POST 请求体，缺省发 GET
 * @returns 经主进程投影的响应
 */
export const lanRequest = async <T>(path: string, body?: unknown): Promise<T> => {
  const response = await fetch(
    "/lan-api/" + path,
    body === undefined
      ? undefined
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (!response.ok) {
    if (response.status === 401 && path !== "pair") lanSession.value = false;
    throw new Error("LAN request failed: " + response.status);
  }
  return (await response.json()) as T;
};

/**
 * 把用户操作转发给 PC，并在操作失败时显示状态
 * @param op - 已注册的控制操作
 * @param payload - 对应操作的参数
 */
export const lanCommand = async (
  op: string,
  payload: Record<string, unknown> = {},
): Promise<void> => {
  try {
    await lanRequest("playback/command", { op, ...payload });
    lanError.value = "";
  } catch {
    lanError.value = "command";
  }
};

/**
 * 仅发送桌面端还原曲目所需的身份与显示字段
 * @param track - 页面选择的曲目
 * @returns 局域网播放命令曲目引用
 */
export const lanTrackRef = (track: Track): LanTrackRef => ({
  id: track.id,
  source: track.source,
  extId: track.extId,
  mediaId: track.mediaId,
  title: track.title,
  duration: track.duration,
  artists: track.artists.map((artist) => artist.name),
});
