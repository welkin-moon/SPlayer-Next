import type { AudioQuality, Track } from "@shared/types/player";
import { netease as neteaseApi } from "@/apis/netease";
import { isLanClient } from "@/lan/client";

/** 避免一个歌单发起过大的 song/url 请求，每轮只并发两个批次。 */
const MASTER_PROBE_BATCH = 50;
const MASTER_PROBE_CONCURRENCY = 2;

/**
 * 歌单 Tag 反映当前账号可获得的最高档位，不改变当前播放流的 quality。
 * 完整母带必须由 song/url 确认，未知/试听流不冒充 Master。
 */
export const withVerifiedNeteaseMaster = async (tracks: Track[]): Promise<Track[]> => {
  // LAN browsers are remote controllers, not audio clients: never request signed URLs there.
  // The desktop resolves the actual stream only when playback is commanded.
  if (isLanClient()) return tracks;
  const ids = [
    ...new Set(
      tracks
        .filter((track) => track.source === "netease")
        .map((track) => track.id)
        .filter(Boolean),
    ),
  ];
  if (ids.length === 0) return tracks;

  const verified = new Map<string, { size?: number; quality?: AudioQuality }>();
  const waveSize = MASTER_PROBE_BATCH * MASTER_PROBE_CONCURRENCY;
  for (let offset = 0; offset < ids.length; offset += waveSize) {
    const chunks: string[][] = [];
    for (let i = offset; i < Math.min(ids.length, offset + waveSize); i += MASTER_PROBE_BATCH) {
      chunks.push(ids.slice(i, i + MASTER_PROBE_BATCH));
    }
    const responses = await Promise.allSettled(
      chunks.map((chunk) => neteaseApi.song_url({ id: chunk.join(","), level: "jymaster" })),
    );
    for (const response of responses) {
      if (response.status !== "fulfilled" || !Array.isArray(response.value?.data)) continue;
      for (const audio of response.value.data) {
        if (
          !audio?.url ||
          audio.level !== "jymaster" ||
          audio.freeTrialInfo != null ||
          audio.id == null
        )
          continue;
        const size = Number(audio.size);
        const metadata = audio as typeof audio & { sr?: unknown; br?: unknown; type?: unknown };
        const sampleRate = Number(metadata.sr);
        const bitRate = Number(metadata.br);
        // song/url 的 encodeType 可能是 mp3，实际流格式以 type 为准。
        const codec =
          typeof metadata.type === "string" && metadata.type.trim()
            ? metadata.type.toLowerCase()
            : "unknown";
        const validSampleRate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
        const validBitRate = Number.isFinite(bitRate) && bitRate > 0 ? bitRate : 0;
        const quality: AudioQuality | undefined =
          codec !== "unknown" || validSampleRate || validBitRate
            ? {
                sampleRate: validSampleRate,
                bitRate: validBitRate,
                channels: 0,
                bitsPerSample: 0,
                codec,
                level: "jymaster",
              }
            : undefined;
        verified.set(String(audio.id), {
          ...(Number.isFinite(size) && size > 0 ? { size } : {}),
          ...(quality ? { quality } : {}),
        });
      }
    }
  }
  if (verified.size === 0) return tracks;
  return tracks.map((track) => {
    if (track.source !== "netease" || !verified.has(track.id)) return track;
    const { size, quality } = verified.get(track.id)!;
    return {
      ...track,
      availableMaster: true,
      ...(size ? { qualitySizes: { ...track.qualitySizes, jymaster: size } } : {}),
      ...(quality ? { qualitySpecs: { ...track.qualitySpecs, jymaster: quality } } : {}),
    };
  });
};
