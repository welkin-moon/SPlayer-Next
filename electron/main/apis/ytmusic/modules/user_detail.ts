import { coreLog } from "@main/utils/logger";
import type { PlatformProfile } from "@shared/types/platform";
import type { YTMUserDetailResponse } from "@shared/types/platform/ytmusic";
import { asArray, asRecord, extractText, pickThumbnails } from "../core/parser";
import { requestInnerTube } from "../core/request";
import { getYTMusicSessionSnapshot, isYTMusicSessionCurrent } from "../core/session";
import type { YTMParams } from "../core/types";

const PREMIUM_BADGE_ICONS = new Set(["YOUTUBE_PREMIUM", "MUSIC_PREMIUM", "UNLIMITED"]);

/**
 * 解析 InnerTube account/account_menu 响应中的登录账号信息
 * 仅依据账号头部的 Premium 徽标或已激活会员标识判定 isVip，避免将升级推广入口误判为会员
 * @param data - InnerTube account_menu 原始响应
 * @returns 登录账号资料，未登录返回 null
 */
export const parseAccountMenuResponse = (data: unknown): PlatformProfile | null => {
  const root = asRecord(data);
  const actions = asArray(root?.actions);

  for (const action of actions) {
    const popup = asRecord(asRecord(asRecord(action)?.openPopupAction)?.popup);
    const menu = asRecord(popup?.multiPageMenuRenderer);
    const header = asRecord(asRecord(menu?.header)?.activeAccountHeaderRenderer);
    if (!header) continue;

    const nickname = extractText(header.accountName);
    if (!nickname) continue;

    const handle = extractText(header.channelHandle);
    const email = extractText(header.email);
    const userId = handle || email || nickname;
    const { cover } = pickThumbnails(asRecord(header.accountPhoto)?.thumbnails);

    const headerBadges = asArray(header.badges);
    const hasHeaderPremiumBadge = headerBadges.some((badge) => {
      const rec = asRecord(badge);
      const iconType =
        asRecord(asRecord(rec?.metadataBadgeRenderer)?.icon)?.iconType ??
        asRecord(asRecord(rec?.musicInlineBadgeRenderer)?.icon)?.iconType;
      const label = extractText(asRecord(rec?.metadataBadgeRenderer)?.label).toLowerCase();
      return (
        (typeof iconType === "string" && PREMIUM_BADGE_ICONS.has(iconType)) ||
        label.includes("premium")
      );
    });

    return {
      userId,
      nickname,
      avatarUrl: cover ?? "",
      isVip: hasHeaderPremiumBadge,
    };
  }

  return null;
};

/**
 * 使用指定候选 Cookie 独立验证登录态，不写入或污染当前已保存会话
 * @param cookies - 清洗后的候选 Cookie 字典
 * @returns 验证结果（成功含 profile、凭据无效或网络异常）
 */
export const verifyYTMusicCandidateCookies = async (
  cookies: Record<string, string>,
  persistSessionGeneration?: number,
): Promise<
  | { status: "valid"; profile: PlatformProfile }
  | { status: "invalid" }
  | { status: "network_error"; error: string }
> => {
  try {
    const data = await requestInnerTube(
      "account/account_menu",
      {
        deviceTheme: "DEVICE_THEME_SUPPORTED",
        userInterfaceTheme: "USER_INTERFACE_THEME_DARK",
      },
      { clientId: "WEB_REMIX", cookies, persistSessionGeneration },
    );
    const profile = parseAccountMenuResponse(data);
    return profile ? { status: "valid", profile } : { status: "invalid" };
  } catch (error) {
    return {
      status: "network_error",
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

/**
 * 校验当前 YouTube Music Cookie 登录态并返回用户资料，绑定会话代次防登出竞态
 * @param _params - 预留参数
 * @returns 登录状态与用户资料（区分未登录与网络错误）
 */
export const user_detail = async (_params: YTMParams): Promise<YTMUserDetailResponse> => {
  const snapshot = getYTMusicSessionSnapshot();
  if (!snapshot.cookies.SAPISID && !snapshot.cookies["__Secure-3PAPISID"]) {
    return { code: 200, loggedIn: false };
  }

  const verified = await verifyYTMusicCandidateCookies(snapshot.cookies, snapshot.generation);
  // 请求期间若发生登出或账号切换，丢弃过期响应
  if (!isYTMusicSessionCurrent(snapshot.generation)) {
    return { code: 200, loggedIn: false };
  }

  if (verified.status === "network_error") {
    coreLog.warn(`[ytmusic] user_detail network error: ${verified.error}`);
    return { code: 503, loggedIn: false, networkError: true, message: verified.error };
  }
  if (verified.status === "invalid") {
    coreLog.warn("[ytmusic] user_detail rejected saved cookies (account_menu missing active header)");
    return { code: 200, loggedIn: false };
  }
  return { code: 200, loggedIn: true, profile: verified.profile };
};
