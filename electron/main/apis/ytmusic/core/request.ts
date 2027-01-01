import { createHash } from "node:crypto";
import { fetchWithYTMusicProxy } from "@main/utils/proxy";
import { getYTMusicSessionSnapshot, mergeYTMusicResponseCookies } from "./session";
import { YTM_CLIENTS, YTM_REQUEST_TIMEOUT_MS } from "./config";
import type { YTMClientId } from "./types";

/**
 * 将 cookie 字典序列化为请求头字符串
 * @param cookies - 键值映射
 * @returns Cookie 请求头，无内容时返回空字符串
 */
const serializeCookies = (cookies: Record<string, string>): string =>
  Object.entries(cookies)
    .filter(([, value]) => Boolean(value))
    .map(([key, value]) => `${key}=${value}`)
    .join("; ");

/**
 * 计算 YouTube SAPISIDHASH 认证头，用于携带用户登录 cookie 时的接口鉴权
 * @param cookies - 用户 cookie 字典
 * @param origin - 请求 Origin
 * @returns Authorization 请求头，缺少 SAPISID 时返回 undefined
 */
export const buildSapisidAuth = (
  cookies: Record<string, string>,
  origin: string,
): string | undefined => {
  const sapisid = cookies["__Secure-3PAPISID"] || cookies.SAPISID;
  if (!sapisid) return undefined;
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHash("sha1").update(`${timestamp} ${sapisid} ${origin}`).digest("hex");
  return `SAPISIDHASH ${timestamp}_${digest}`;
};

export interface InnerTubeRequestOptions {
  clientId?: YTMClientId;
  timeoutMs?: number;
  /** 显式传入的 Cookie 快照，用于验证候选凭据或绑定多步请求到同一会话 */
  cookies?: Record<string, string>;
  /** 传入已持久化会话的代次时，将响应 Set-Cookie 中的轮换凭据写回 account_sessions */
  persistSessionGeneration?: number;
}

/**
 * 发起 YouTube Music InnerTube POST 请求，自动复用独立代理与会话 Cookie 快照
 * @param endpoint - 接口路径（如 search / browse / next / player / account/account_menu）
 * @param payload - 业务请求体（不含 context）
 * @param options - 客户端、超时或 Cookie 快照配置
 * @returns 解析后的 JSON 响应
 */
export const requestInnerTube = async <T = Record<string, unknown>>(
  endpoint: string,
  payload: Record<string, unknown>,
  options: InnerTubeRequestOptions | YTMClientId = "WEB_REMIX",
  legacyTimeoutMs?: number,
): Promise<T> => {
  const resolved: InnerTubeRequestOptions =
    typeof options === "string" ? { clientId: options, timeoutMs: legacyTimeoutMs } : options;
  const clientId = resolved.clientId ?? "WEB_REMIX";
  const timeoutMs = resolved.timeoutMs ?? YTM_REQUEST_TIMEOUT_MS;
  const profile = YTM_CLIENTS[clientId];
  const url = `${profile.baseUrl}/${endpoint}?prettyPrint=false`;

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent": profile.userAgent,
    Origin: profile.origin,
    Referer: profile.referer,
    "X-Origin": profile.origin,
    "X-YouTube-Client-Name": profile.clientNameHeader,
    "X-YouTube-Client-Version": String(profile.clientContext.clientVersion ?? ""),
  };

  let sessionGenerationForWriteback: number | undefined;
  if (clientId === "WEB_REMIX") {
    const snapshot = resolved.cookies ? undefined : getYTMusicSessionSnapshot();
    const cookies = resolved.cookies ?? snapshot!.cookies;
    sessionGenerationForWriteback = resolved.persistSessionGeneration ?? snapshot?.generation;
    const cookieHeader = serializeCookies(cookies);
    if (cookieHeader) {
      headers.Cookie = cookieHeader;
      const auth = buildSapisidAuth(cookies, profile.origin);
      if (auth) headers.Authorization = auth;
    }
  }

  // payload 放前面，确保受信任的 client context 不会被调用方意外覆盖
  const body = JSON.stringify({
    ...payload,
    context: {
      client: profile.clientContext,
    },
  });

  const response = await fetchWithYTMusicProxy(url, {
    method: "POST",
    headers,
    body,
    redirect: "error",
    signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
  });

  if (!response.ok) {
    throw new Error(`YTMusic InnerTube ${endpoint} (${clientId}) HTTP ${response.status}`);
  }

  if (clientId === "WEB_REMIX" && sessionGenerationForWriteback !== undefined) {
    const setCookies = response.headers.getSetCookie?.() ?? [];
    if (setCookies.length > 0) {
      mergeYTMusicResponseCookies(setCookies, sessionGenerationForWriteback);
    }
  }

  return (await response.json()) as T;
};
