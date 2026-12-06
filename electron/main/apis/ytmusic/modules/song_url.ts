import { coreLog } from "@main/utils/logger";
import { normalizeYTMusicQuality } from "@shared/utils/ytmusicTrack";
import type { YTMSongUrlResponse } from "@shared/types/platform/ytmusic";
import { YTM_PLAYER_CLIENT_ORDER } from "../core/config";
import { requestInnerTube } from "../core/request";
import { getYTMusicSessionSnapshot, isYTMusicSessionCurrent } from "../core/session";
import { getYTMusicStreamExpiry, pickAudioFormats } from "../core/stream";
import { getYTMusicPlaybackFormat, rememberYTMusicStreamMeta } from "../core/streamProxy";
import type { InnerTubePlayerResponse, YTMParams, YTMPreferContainer } from "../core/types";

/** 多客户端回退的总超时预算（毫秒） */
const SONG_URL_DEADLINE_MS = 20_000;

/**
 * 计算响应直链的截止时间
 * @param expiresInSeconds - 上游提供的有效秒数
 * @returns 绝对截止时间
 */
const computeExpiresAt = (expiresInSeconds: string | undefined): number | undefined => {
  const sec = Number(expiresInSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return Date.now() + sec * 1000;
};

/**
 * 按客户端回退策略解析 YouTube Music 音频直链，区分网络传输错误与媒体不可用
 * @param params - 包含歌曲 ID、选流偏好或待查询格式的已解析地址
 * @returns 包含受信任直链、备选流及过期时间的响应对象
 */
export const song_url = async (params: YTMParams): Promise<YTMSongUrlResponse> => {
  const videoId = String(params.id ?? "").trim();
  if (!videoId) {
    return { code: 400, message: "missing videoId" };
  }

  if (typeof params.playbackUrl === "string") {
    const playbackFormat = getYTMusicPlaybackFormat(videoId, params.playbackUrl);
    return playbackFormat ? { code: 200, playbackFormat } : { code: 404 };
  }

  const level = normalizeYTMusicQuality(params.level);
  const preferContainer: YTMPreferContainer = params.preferContainer === "m4a" ? "m4a" : "auto";
  const deadline = Date.now() + SONG_URL_DEADLINE_MS;
  const session = getYTMusicSessionSnapshot();
  // 保留登录会话优先。只在 WEB_REMIX 反馈临时“刷新页面”错误时尝试公开客户端；
  // 不绕过账号同时播放限制、地区和版权权限等明确拒绝。
  const signedIn = Object.keys(session.cookies).length > 0;
  const clients = signedIn
    ? (["WEB_REMIX", ...YTM_PLAYER_CLIENT_ORDER.filter((id) => id !== "WEB_REMIX")] as const)
    : YTM_PLAYER_CLIENT_ORDER;
  let allowPublicClientFallback = !signedIn;
  let lastReason = "no playable audio stream";
  let transportFailures = 0;
  let businessFailures = 0;

  for (let i = 0; i < clients.length; i++) {
    if (i > 0 && !allowPublicClientFallback) break;
    const clientId = clients[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1500) {
      transportFailures++;
      lastReason = "song_url deadline exceeded";
      break;
    }

    const perClientBudget = Math.min(
      remainingMs,
      Math.max(4000, Math.floor(remainingMs / (clients.length - i))),
    );

    try {
      const res = await requestInnerTube<InnerTubePlayerResponse>(
        "player",
        {
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        },
        {
          clientId,
          timeoutMs: perClientBudget,
          ...(clientId === "WEB_REMIX" ? { cookies: session.cookies } : {}),
        },
      );

      if (!isYTMusicSessionCurrent(session.generation))
        return { code: 409, message: "session changed" };
      const { status, reason, messages, errorScreen } = res.playabilityStatus ?? {};
      const renderer = errorScreen?.playerErrorMessageRenderer;
      const notices = [
        reason,
        ...(Array.isArray(messages) ? messages : []),
        renderer?.reason?.simpleText,
        renderer?.reason?.runs?.map(({ text }) => text).join(""),
        renderer?.subreason?.simpleText,
        renderer?.subreason?.runs?.map(({ text }) => text).join(""),
      ];
      if (
        notices.some(
          (text) =>
            typeof text === "string" &&
            /(?:account is being used (?:in another location|on another device)|too many devices streaming on your plan)/i.test(
              text,
            ),
        )
      ) {
        return { code: 409, streamLimit: true };
      }
      if (status && status !== "OK") {
        // 旧版 WEB_REMIX 有时将公开歌曲误报为“页面需要重新加载”。
        // 仅这种暂时客户端错误允许使用公开客户端重试。
        if (
          signedIn &&
          clientId === "WEB_REMIX" &&
          status === "UNPLAYABLE" &&
          notices.some(
            (text) =>
              typeof text === "string" &&
              /(?:page needs to be reloaded|reload (?:the|this) page|refresh (?:the|this) page)/i.test(
                text,
              ),
          )
        ) {
          allowPublicClientFallback = true;
        }
        businessFailures++;
        lastReason = `${clientId}: ${status} (${res.playabilityStatus?.reason ?? "unavailable"})`;
        coreLog.debug(`[ytmusic] player(${videoId}) ${lastReason}`);
        continue;
      }

      const formats = [
        ...(res.streamingData?.adaptiveFormats ?? []),
        ...(res.streamingData?.formats ?? []),
      ];
      const expiresAt = computeExpiresAt(res.streamingData?.expiresInSeconds);
      const now = Date.now();
      const ranked = pickAudioFormats(formats, level, preferContainer).filter(
        (format) => getYTMusicStreamExpiry(format.url, expiresAt) > now,
      );
      if (ranked.length > 0) {
        const [primary, ...rest] = ranked;
        const fallbacks = rest
          .filter(
            (item) =>
              primary.itag !== undefined &&
              item.itag === primary.itag &&
              item.mimeType === primary.mimeType &&
              primary.contentLength !== undefined &&
              item.contentLength === primary.contentLength,
          )
          .slice(0, 3)
          .map((item) => item.url);
        rememberYTMusicStreamMeta(primary.url, {
          fallbacks,
          playbackFormat: { itag: primary.itag, codec: primary.codec, bitrate: primary.bitrate },
          mimeType: primary.mimeType,
          contentLength: primary.contentLength,
          expiresAt,
          clientId,
          videoId,
          level,
          preferContainer,
        });
        const expiry = getYTMusicStreamExpiry(primary.url, expiresAt);
        return {
          code: 200,
          data: {
            ...primary,
            expiresAt: Number.isFinite(expiry) ? expiry : undefined,
            fallbacks,
            client: clientId,
          },
        };
      }

      const hasCipherOnly = formats.some(
        (fmt) =>
          Boolean(fmt.signatureCipher || fmt.cipher) &&
          typeof fmt.mimeType === "string" &&
          fmt.mimeType.toLowerCase().startsWith("audio/"),
      );
      const hasDrmFormats = formats.some((fmt) =>
        Boolean(fmt.drmFamilies?.length || fmt.drmTrackType || fmt.licenseInfos?.length),
      );
      // Signed-in WEB_REMIX currently returns only standard ciphered audio for some
      // publicly playable songs even when playabilityStatus=OK. No raw stream is usable.
      // Try another public client that provides its own direct URL rather than trying
      // to decipher signatures. Never retry if the response contains DRM information.
      if (signedIn && clientId === "WEB_REMIX" && hasCipherOnly && !hasDrmFormats) {
        allowPublicClientFallback = true;
      }
      businessFailures++;
      lastReason = hasCipherOnly
        ? `${clientId}: audio formats require signature deciphering`
        : `${clientId}: no trusted direct audio URL in adaptiveFormats`;
    } catch (error) {
      transportFailures++;
      lastReason = `${clientId}: ${error instanceof Error ? error.message : String(error)}`;
      coreLog.warn(`[ytmusic] player(${videoId}) via ${clientId} failed:`, error);
    }
  }

  if (transportFailures > 0 && businessFailures === 0) {
    return { code: 503, networkError: true, message: lastReason };
  }
  return { code: 404, message: lastReason };
};
