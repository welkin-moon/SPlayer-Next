import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";
import type { QualityLevel } from "@/utils/quality";
import { ytmusic } from "@/apis/ytmusic";

export type YTMusicPlayUrlResult =
  | {
      available: true;
      url: string;
      format?: string;
      size?: number;
      /** 当前签名 URL 对应格式的真实编码信息（非 HQ/SQ/LQ 偏好推断）。 */
      codec?: string;
      bitrate?: number;
      sampleRate?: number;
      channels?: number;
      expiresAt?: number;
      fallbacks?: string[];
      isTrial: false;
    }
  | { available: false; errorCode: ErrorCode };

/**
 * 解析 YouTube Music 音频播放与下载直链
 * @param track - 待解析的歌曲
 * @param level - 目标音质档位
 * @param options - 可选容器偏好（下载需写标签时优先 m4a）
 * @returns 直链解析结果（区分网络错误与媒体不可用）
 */
export const resolveYTMusicUrl = async (
  track: Track,
  level: QualityLevel,
  options?: { preferContainer?: "m4a" | "auto" },
): Promise<YTMusicPlayUrlResult> => {
  try {
    const result = await ytmusic.song_url({
      id: track.id,
      level,
      ...(options?.preferContainer ? { preferContainer: options.preferContainer } : {}),
    });
    if (result.code === 200 && result.data?.url) {
      return {
        available: true,
        url: result.data.url,
        format: result.data.ext,
        size: result.data.contentLength,
        ...(result.data.codec ? { codec: result.data.codec } : {}),
        ...(result.data.bitrate > 0 ? { bitrate: result.data.bitrate } : {}),
        ...(result.data.audioSampleRate && result.data.audioSampleRate > 0
          ? { sampleRate: result.data.audioSampleRate }
          : {}),
        ...(result.data.audioChannels && result.data.audioChannels > 0
          ? { channels: result.data.audioChannels }
          : {}),
        expiresAt: result.data.expiresAt,
        fallbacks: result.data.fallbacks,
        isTrial: false,
      };
    }
    if (result.streamLimit) {
      return { available: false, errorCode: ErrorCode.YTMUSIC_STREAM_LIMIT };
    }
    if (result.code === 503 || result.networkError) {
      return { available: false, errorCode: ErrorCode.NETWORK_ERROR };
    }
  } catch (error) {
    console.warn("[ytmusic] resolve URL failed:", error);
    return { available: false, errorCode: ErrorCode.NETWORK_ERROR };
  }
  return { available: false, errorCode: ErrorCode.URL_RESOLVE_FAILED };
};
