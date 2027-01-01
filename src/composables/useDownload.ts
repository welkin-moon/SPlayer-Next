import type { Track, TrackSource } from "@shared/types/player";
import type { DownloadRequest, DownloadTagOptions, DownloadTask } from "@shared/types/download";
import {
  formatQualitySizeHint,
  formatQualitySpecTag,
  getAvailableQualityLevels,
  getEffectiveQualityLevel,
  QUALITY_LABELS,
  type QualityLevel,
} from "@/utils/quality";
import { useSettingsStore } from "@/stores/settings";
import { toast } from "@/composables/useToast";

/** 下载选项 */
interface EnqueueOptions {
  /** 临时音质，覆盖设置 */
  quality?: QualityLevel;
  /** 复用已有任务 id（重试） */
  taskId?: string;
}

/** 格式化下载菜单中单个音质档位的展示文案（无损按 bit-kHz-声道 展示） */
const formatDownloadOptionLabel = (quality: QualityLevel, track?: Track | null): string =>
  formatQualitySpecTag(track?.qualitySpecs?.[quality], quality) ?? QUALITY_LABELS[quality];

/**
 * 构建下载音质菜单项（按曲目来源能力过滤，已知体积时附带文件大小提示）
 * @param defaultLabel - 「跟随默认」项文案
 * @param keyPrefix - key 前缀；右键菜单用 "download:" 做路由，空音质表示默认
 * @param track - 可选曲目，用于过滤支持档位并附带文件大小提示
 * @param defaultQuality - 可选当前全局默认下载音质，用于展示「跟随默认」右侧提示
 * @returns 下载音质菜单项数组
 */
export const buildDownloadQualityItems = (
  defaultLabel: string,
  keyPrefix = "",
  track?: Track | null,
  defaultQuality?: QualityLevel,
): { key: string; label: string; hint?: string }[] => {
  const effectiveDefault = defaultQuality
    ? getEffectiveQualityLevel(defaultQuality, track?.source)
    : undefined;
  const defaultHint = effectiveDefault
    ? formatDownloadOptionLabel(effectiveDefault, track)
    : undefined;
  return [
    { key: keyPrefix, label: defaultLabel, ...(defaultHint ? { hint: defaultHint } : {}) },
    ...getAvailableQualityLevels(track?.source, "desc").map((quality) => {
      const hint = formatQualitySizeHint(track, quality);
      return {
        key: `${keyPrefix}${quality}`,
        label: formatDownloadOptionLabel(quality, track),
        ...(hint ? { hint } : {}),
      };
    }),
  ];
};

/**
 * 构建批量下载音质菜单项；选中曲目均为同一平台时自动按该平台能力收敛档位
 * @param defaultLabel - 「跟随默认」项文案
 * @param tracks - 待下载曲目列表
 * @param fallbackSource - 列表整体来源（兜底）
 * @param keyPrefix - key 前缀
 * @param defaultQuality - 当前全局默认下载音质
 * @returns 批量下载音质菜单项数组
 */
export const buildBatchDownloadQualityItems = (
  defaultLabel: string,
  tracks: readonly Track[],
  fallbackSource?: TrackSource,
  keyPrefix = "",
  defaultQuality?: QualityLevel,
): { key: string; label: string; hint?: string }[] => {
  const sources = new Set(
    tracks
      .filter((track) => track.source !== "local" && track.source !== "plugin")
      .map((track) => track.source),
  );
  const resolvedSource: TrackSource | undefined =
    sources.size === 1 ? [...sources][0] : fallbackSource;
  const effectiveDefault = defaultQuality
    ? getEffectiveQualityLevel(defaultQuality, resolvedSource)
    : undefined;
  const defaultHint = effectiveDefault
    ? (formatQualitySpecTag(undefined, effectiveDefault) ?? QUALITY_LABELS[effectiveDefault])
    : undefined;
  return [
    { key: keyPrefix, label: defaultLabel, ...(defaultHint ? { hint: defaultHint } : {}) },
    ...getAvailableQualityLevels(resolvedSource, "desc").map((quality) => ({
      key: `${keyPrefix}${quality}`,
      label: formatQualitySpecTag(undefined, quality) ?? QUALITY_LABELS[quality],
    })),
  ];
};

export const useDownload = () => {
  const { t } = useI18n();

  /**
   * 构建不含网络解析的下载请求
   * @returns 本地曲目返回 null
   */
  const prepareRequest = (track: Track, opts: EnqueueOptions): DownloadRequest | null => {
    if (track.source === "local") return null;
    const download = useSettingsStore().system.download;
    const requested = opts.quality ?? download.quality;
    const level =
      track.source === "streaming" ? requested : getEffectiveQualityLevel(requested, track.source);
    const tagOptions: DownloadTagOptions = {
      embedCover: download.embedCover,
      embedMeta: download.embedMeta,
      embedLyric: download.embedLyric,
      writeLrc: download.writeLrc,
      saveTtml: download.saveTtml,
    };
    return {
      taskId: opts.taskId ?? crypto.randomUUID(),
      track,
      qualityLevel: level,
      coverUrl: track.coverOriginal ?? track.cover,
      tagOptions,
      usePlaybackForDownload: download.usePlaybackForDownload,
      lyricFileFormat: download.lyricFileFormat,
    };
  };

  /**
   * 单曲下载（不等待完成）
   * @returns 是否成功入队
   */
  const enqueue = async (track: Track, opts: EnqueueOptions = {}): Promise<boolean> => {
    const req = prepareRequest(track, opts);
    if (!req) return false;
    const res = opts.taskId
      ? await window.api.download.retry(req)
      : await window.api.download.start(req);
    if (!res.ok) {
      toast.warning(
        res.reason === "downloaded" ? t("download.alreadyDownloaded") : t("download.alreadyQueued"),
      );
      return false;
    }
    if (opts.taskId === undefined) toast.success(t("download.started", { title: track.title }));
    return true;
  };

  /** 批量下载（支持覆盖本次批量下载音质） */
  const enqueueMany = async (tracks: Track[], opts: EnqueueOptions = {}): Promise<void> => {
    const requests = tracks
      .map((track) => prepareRequest(track, opts))
      .filter((req): req is DownloadRequest => req !== null);
    const results = await window.api.download.startMany(requests).catch(() => []);
    const count = results.filter((result) => result?.ok).length;
    if (count > 0) toast.success(t("download.enqueued", { count }));
  };

  /** 重试：用任务保存的完整 Track 重新入队（复用 taskId） */
  const retry = (task: DownloadTask): Promise<boolean> =>
    enqueue(task.track, { quality: task.qualityLevel, taskId: task.taskId });

  return { enqueue, enqueueMany, retry };
};
