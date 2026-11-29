/**
 * 安装级虚拟设备信息
 * - deviceId：52 位大写十六进制字符，持久化到 sessions 表，跨重启与播放/下载保持一致
 * - anonymous token：匿名态下注入 header 的 MUSIC_A（由 register_anonimous 接口返回后刷新）
 */

import { randomBytes } from "node:crypto";
import { getDeviceSession, getSessionCookies, saveDeviceSession } from "@main/database/sessions";

const generate = (): string => randomBytes(26).toString("hex").toUpperCase();

let deviceId = "";
let hydrated = false;
let anonymousToken = "";

/**
 * 将 deviceId 写入持久化设备表；数据库未初始化时静默回退到内存态
 * @param id - 要保存的设备标识
 * @returns 是否成功持久化
 */
const persistDeviceId = (id: string): boolean => {
  try {
    const current = getDeviceSession("netease");
    saveDeviceSession("netease", { ...current, deviceId: id });
    return true;
  } catch {
    return false;
  }
};

/**
 * 获取当前安装的持久化 deviceId，首次使用时从 sessions 表加载或生成并保存
 * @returns 52 位大写十六进制设备标识（或外部显式设置的标识）
 */
export const getDeviceId = (): string => {
  if (hydrated && deviceId) return deviceId;
  try {
    const stored = getDeviceSession("netease").deviceId?.trim();
    if (stored) {
      deviceId = stored;
      hydrated = true;
      return deviceId;
    }
    // 兼容旧版：首次迁移时沿用登录会话里已保存的 deviceId
    const legacy = getSessionCookies("netease").deviceId?.trim();
    const next = legacy || deviceId || generate();
    const current = getDeviceSession("netease");
    saveDeviceSession("netease", { ...current, deviceId: next });
    deviceId = next;
    hydrated = true;
    return deviceId;
  } catch {
    if (!deviceId) deviceId = generate();
    return deviceId;
  }
};

/**
 * 更新当前虚拟设备标识并尝试持久化
 * @param id - 新的设备标识
 */
export const setDeviceId = (id: string): void => {
  const trimmed = id.trim();
  if (!trimmed) return;
  deviceId = trimmed;
  if (persistDeviceId(trimmed)) hydrated = true;
};

/**
 * 重新生成虚拟设备标识并尝试持久化
 * @returns 新生成的 52 位大写十六进制设备标识
 */
export const regenerateDeviceId = (): string => {
  deviceId = generate();
  if (persistDeviceId(deviceId)) hydrated = true;
  return deviceId;
};

/**
 * 读取当前内存缓存的匿名态 MUSIC_A 令牌
 * @returns 匿名令牌字符串
 */
export const getAnonymousToken = (): string => anonymousToken;

/**
 * 更新内存缓存的匿名态 MUSIC_A 令牌
 * @param token - 匿名令牌字符串
 */
export const setAnonymousToken = (token: string): void => {
  anonymousToken = token;
};
