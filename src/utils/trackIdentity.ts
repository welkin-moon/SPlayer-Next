import type { Track, TrackSource } from "@shared/types/player";
import { PLATFORM_SHORT_NAME, isPlatform } from "@shared/types/platform";
import type { CoverItem } from "@/types/artist";

/**
 * 构造插件来源的无歧义唯一筛选键
 * @param pluginId - 插件 ID
 * @param source - 插件内来源标识
 * @returns 唯一来源键
 */
export const makePluginSourceKey = (pluginId: string, source: string): string =>
  JSON.stringify(["plugin", pluginId, source]);

/**
 * 获取曲目对应的来源唯一键（内置平台为平台标识，插件含 pluginId 与 source）
 * @param track - 曲目对象
 * @returns 来源唯一键
 */
export const getTrackSourceKey = (track: Track): string => {
  if (track.source === "plugin" && track.plugin) {
    return makePluginSourceKey(track.plugin.pluginId, track.plugin.source);
  }
  return track.source;
};

/**
 * 生成曲目跨来源无歧义唯一标识，避免不同平台或不同插件同 ID 冲突
 * @param track - 曲目对象
 * @returns 唯一键
 */
export const getTrackUniqueKey = (track: Track): string =>
  JSON.stringify(
    track.source === "streaming"
      ? [track.source, track.id, track.serverId, track.originalId, track.serverRevision ?? 0]
      : [getTrackSourceKey(track), track.id],
  );

/**
 * 判断两条曲目是否指向同一来源的同一首歌
 * @param a - 曲目 A
 * @param b - 曲目 B
 * @returns 是否为同一曲目身份
 */
export const isSameTrackIdentity = (
  a: Track | null | undefined,
  b: Track | null | undefined,
): boolean => {
  if (!a || !b) return false;
  return getTrackUniqueKey(a) === getTrackUniqueKey(b);
};

/**
 * 生成封面卡片的跨来源无歧义唯一标识
 * @param item - 封面条目
 * @returns 唯一键
 */
export const getCoverUniqueKey = (item: CoverItem): string =>
  JSON.stringify([item.source ?? "", item.id]);

/**
 * 获取曲目用于徽标展示的简短来源名
 * @param track - 曲目对象
 * @returns 来源短标签
 */
export const getTrackSourceLabel = (track: Track): string => {
  if (isPlatform(track.source)) return PLATFORM_SHORT_NAME[track.source];
  if (track.source === "plugin") {
    return track.plugin?.source?.toUpperCase() || "PLG";
  }
  return track.source.toUpperCase();
};

/**
 * 获取封面卡片来源的简短展示名
 * @param source - 封面来源
 * @returns 来源短标签，未知或非在线平台时返回空字符串
 */
export const getCoverSourceLabel = (source: TrackSource | undefined): string => {
  if (!source) return "";
  if (isPlatform(source)) return PLATFORM_SHORT_NAME[source];
  if (source === "plugin") return "PLG";
  return "";
};
