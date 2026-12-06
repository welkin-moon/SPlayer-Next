import { ytmusic } from "@/apis/ytmusic";
import type { PlatformProfile } from "@shared/types/platform";

/**
 * 查询当前 YouTube Music 登录状态与账号资料，网络异常时抛出以区分未登录状态
 * @returns 登录账号资料，明确未登录时返回 null
 */
export const fetchYTMusicLoginStatus = async (): Promise<PlatformProfile | null> => {
  const result = await ytmusic.user_detail({});
  if (result.code === 503 || result.networkError) {
    throw new Error(result.message || "network_error");
  }
  return result.loggedIn ? (result.profile ?? null) : null;
};

/**
 * 清除 YouTube Music 会话 Cookie
 */
export const logoutYTMusic = async (): Promise<void> => {
  await window.api.apis.clearSession("ytmusic");
};

/**
 * 验证并原子替换 YouTube Music 登录 Cookie
 * @param cookie - 完整 Cookie（Header String / Cookie-Editor JSON / Netscape cookies.txt）
 * @returns 是否验证并保存成功，具体错误码抛出供界面给出针对性提示
 */
export const setYTMusicCookie = async (cookie: string): Promise<boolean> => {
  const result = await window.api.apis.setCookie("ytmusic", cookie);
  if (!result.ok) {
    if (
      result.error.startsWith("network_error") ||
      result.error === "missing_sapisid" ||
      result.error === "incomplete_cookie"
    ) {
      throw new Error(result.error);
    }
    return false;
  }
  return true;
};
