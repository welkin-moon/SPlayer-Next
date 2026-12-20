import type { Track } from "@shared/types/player";
import type { KGSongUrlResponse } from "@shared/types/platform/kugou";
import { ErrorCode } from "@shared/types/errors";
import {
  getQualityLevel,
  ONLINE_QUALITY_LEVELS,
  PLUGIN_QUALITY_ORDER,
  toPluginQuality,
  type QualityLevel,
} from "@/utils/quality";
import { kugouCall } from "@/apis/kugou";

export type KugouPlayUrlResult =
  | { available: true; url: string; isTrial: boolean; level?: QualityLevel; format?: string }
  | { available: false; errorCode: ErrorCode };

const clampQuality = (requested: QualityLevel, track: Track): QualityLevel => {
  const normalized = toPluginQuality(requested);
  if (!track.quality) return normalized;
  const available = toPluginQuality(getQualityLevel(track.quality));
  return PLUGIN_QUALITY_ORDER[
    Math.min(PLUGIN_QUALITY_ORDER.indexOf(normalized), PLUGIN_QUALITY_ORDER.indexOf(available))
  ];
};

/**
 * 解析 KG 单曲的播放地址、实际音质档位与试听状态
 * @param track - 要解析的 KG 曲目
 * @param level - 偏好的播放音质
 * @returns 直链、音质元数据与试听状态，或解析错误
 */
export const resolveKugouUrl = async (
  track: Track,
  level: QualityLevel,
): Promise<KugouPlayUrlResult> => {
  try {
    const result = await kugouCall<KGSongUrlResponse>("song_url", {
      hash: track.id,
      audioId: track.extId,
      albumId: track.album?.id,
      level: clampQuality(level, track),
      durationMs: track.duration,
    });
    if (result.code === 200 && result.data?.url) {
      return {
        available: true,
        url: result.data.url,
        isTrial: result.data.isTrial,
        level: ONLINE_QUALITY_LEVELS.find((item) => item === result.data?.level),
        format: result.data.format,
      };
    }
  } catch (error) {
    console.warn("[kugou] resolve URL failed:", error);
  }
  return { available: false, errorCode: ErrorCode.URL_RESOLVE_FAILED };
};
