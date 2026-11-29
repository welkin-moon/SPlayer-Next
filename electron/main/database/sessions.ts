/**
 * 第三方音源账号会话（cookies）存储
 *
 * 表：account_sessions(platform PK, cookies JSON, updated_at)
 * - cookies 字段以 JSON 字符串存 Record<string, string>
 */

import { getDb } from "./index";
import type { Platform } from "@shared/types/platform";

interface SessionRow {
  platform: string;
  cookies: string;
  updated_at: number;
}

/** 持久化虚拟设备标识在 account_sessions 中的键前缀（与登录态隔离，登出不清除） */
const DEVICE_KEY_PREFIX = "device:";

/**
 * 读取 account_sessions 中指定键的 JSON 映射
 * @param key - 主键（平台名或 device:<platform>）
 * @returns 键值映射；不存在或解析失败时返回空对象
 */
const readSessionRow = (key: string): Record<string, string> => {
  const row = getDb()
    .prepare("SELECT cookies FROM account_sessions WHERE platform = ?")
    .get(key) as Pick<SessionRow, "cookies"> | undefined;
  if (!row) return {};
  try {
    const parsed = JSON.parse(row.cookies) as Record<string, string>;
    return parsed ?? {};
  } catch {
    return {};
  }
};

/**
 * 写入 account_sessions 中指定键的 JSON 映射
 * @param key - 主键（平台名或 device:<platform>）
 * @param values - 键值映射
 */
const writeSessionRow = (key: string, values: Record<string, string>): void => {
  getDb()
    .prepare(
      `INSERT INTO account_sessions (platform, cookies, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(platform) DO UPDATE SET
         cookies = excluded.cookies,
         updated_at = excluded.updated_at`,
    )
    .run(key, JSON.stringify(values), Date.now());
};

/** 读取某平台的 cookies；未登录返回空对象 */
export const getSessionCookies = (platform: Platform): Record<string, string> =>
  readSessionRow(platform);

/** 整体替换某平台的 cookies（登出传 {} 即可） */
export const saveSessionCookies = (platform: Platform, cookies: Record<string, string>): void => {
  writeSessionRow(platform, cookies);
};

/** 清除某平台的 cookies（登出） */
export const clearSessionCookies = (platform: Platform): void => {
  saveSessionCookies(platform, {});
};

/**
 * 读取某平台的持久化虚拟设备信息
 * @param platform - 平台标识
 * @returns 设备信息键值映射
 */
export const getDeviceSession = (platform: Platform): Record<string, string> =>
  readSessionRow(`${DEVICE_KEY_PREFIX}${platform}`);

/**
 * 保存某平台的持久化虚拟设备信息
 * @param platform - 平台标识
 * @param values - 设备信息键值映射
 */
export const saveDeviceSession = (platform: Platform, values: Record<string, string>): void => {
  writeSessionRow(`${DEVICE_KEY_PREFIX}${platform}`, values);
};
