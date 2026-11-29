import { coreLog } from "@main/utils/logger";
import type { YTMSongUrlResponse } from "@shared/types/platform/ytmusic";
import { YTM_PLAYER_CLIENT_ORDER } from "../core/config";
import { requestInnerTube } from "../core/request";
import { pickAudioFormats } from "../core/stream";
import { rememberYTMusicStreamMeta } from "../core/streamProxy";
import type {
  InnerTubePlayerResponse,
  YTMParams,
  YTMPreferContainer,
  YTMQualityLevel,
} from "../core/types";

const VALID_LEVELS = new Set<YTMQualityLevel>(["lq", "sq", "hq", "lossless", "hi-res"]);

/** 多客户端回退的总超时预算（毫秒） */
const SONG_URL_DEADLINE_MS = 20_000;

const normalizeLevel = (raw: unknown): YTMQualityLevel =>
  typeof raw === "string" && VALID_LEVELS.has(raw as YTMQualityLevel)
    ? (raw as YTMQualityLevel)
    : "hq";

const computeExpiresAt = (expiresInSeconds: string | undefined): number | undefined => {
  const sec = Number(expiresInSeconds);
  if (!Number.isFinite(sec) || sec <= 0) return undefined;
  return Date.now() + sec * 1000;
};

/**
 * 按客户端回退策略解析 YouTube Music 音频直链，区分网络传输错误与媒体不可用
 * @param params - 包含 id（videoId）与可选 level（音质档位）
 * @returns 包含受信任直链、备选流及过期时间的响应对象
 */
export const song_url = async (params: YTMParams): Promise<YTMSongUrlResponse> => {
  const videoId = String(params.id ?? "").trim();
  if (!videoId) {
    return { code: 400, message: "missing videoId" };
  }

  const level = normalizeLevel(params.level);
  const preferContainer: YTMPreferContainer = params.preferContainer === "m4a" ? "m4a" : "auto";
  const deadline = Date.now() + SONG_URL_DEADLINE_MS;
  let lastReason = "no playable audio stream";
  let transportFailures = 0;
  let businessFailures = 0;

  for (let i = 0; i < YTM_PLAYER_CLIENT_ORDER.length; i++) {
    const clientId = YTM_PLAYER_CLIENT_ORDER[i];
    const remainingMs = deadline - Date.now();
    if (remainingMs < 1500) {
      transportFailures++;
      lastReason = "song_url deadline exceeded";
      break;
    }

    const perClientBudget = Math.min(
      remainingMs,
      Math.max(4000, Math.floor(remainingMs / (YTM_PLAYER_CLIENT_ORDER.length - i))),
    );

    try {
      const res = await requestInnerTube<InnerTubePlayerResponse>(
        "player",
        {
          videoId,
          contentCheckOk: true,
          racyCheckOk: true,
        },
        { clientId, timeoutMs: perClientBudget },
      );

      const status = res.playabilityStatus?.status;
      if (status && status !== "OK") {
        businessFailures++;
        lastReason = `${clientId}: ${status} (${res.playabilityStatus?.reason ?? "unavailable"})`;
        coreLog.debug(`[ytmusic] player(${videoId}) ${lastReason}`);
        continue;
      }

      const formats = [
        ...(res.streamingData?.adaptiveFormats ?? []),
        ...(res.streamingData?.formats ?? []),
      ];
      const ranked = pickAudioFormats(formats, level, preferContainer);
      if (ranked.length > 0) {
        const [primary, ...rest] = ranked;
        const expiresAt = computeExpiresAt(res.streamingData?.expiresInSeconds);
        const fallbacks = rest.slice(0, 3).map((item) => item.url);
        rememberYTMusicStreamMeta(primary.url, {
          fallbacks,
          expiresAt,
          clientId,
          videoId,
          level,
          preferContainer,
        });
        return {
          code: 200,
          data: {
            ...primary,
            expiresAt,
            fallbacks,
            client: clientId,
          },
        };
      }

      const hasCipherOnly = formats.some((fmt) => Boolean(fmt.signatureCipher || fmt.cipher));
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
