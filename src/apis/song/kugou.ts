import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";
import { ONLINE_QUALITY_LEVELS, toPluginQuality, type QualityLevel } from "@/utils/quality";
import { kugouCall } from "@/apis/kugou";

export type KugouPlayUrlResult =
  | { available: true; url: string; isTrial: boolean; level?: QualityLevel; format?: string }
  | { available: false; errorCode: ErrorCode };

interface SongUrlResponse {
  code: number;
  data?: { url?: string; level?: string; format?: string };
}

/**
 * 解析 KG 单曲的播放 URL；将音质映射到通用 5 档后交由主进程模块处理实际可用档位与降级
 * @param track - 待解析曲目
 * @param level - 音质偏好
 * @returns 播放地址或失败原因
 */
export const resolveKugouUrl = async (
  track: Track,
  level: QualityLevel,
): Promise<KugouPlayUrlResult> => {
  try {
    const result = await kugouCall<SongUrlResponse>("song_url", {
      hash: track.id,
      audioId: track.extId,
      albumId: track.album?.id,
      level: toPluginQuality(level),
    });
    if (result.code === 200 && result.data?.url) {
      return {
        available: true,
        url: result.data.url,
        isTrial: false,
        level: ONLINE_QUALITY_LEVELS.find((level) => level === result.data?.level),
        format: result.data.format,
      };
    }
  } catch (error) {
    console.warn("[kugou] resolve URL failed:", error);
  }
  return { available: false, errorCode: ErrorCode.URL_RESOLVE_FAILED };
};
