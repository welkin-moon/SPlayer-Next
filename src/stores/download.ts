/**
 * 下载任务镜像 store
 *
 * 权威态在主进程；本 store 拉取全量后订阅 onState/onProgress 增量更新，供下载页与侧边栏角标使用。
 * 用 shallowRef 持有任务数组，进度更新只替换对应元素。
 */

import type { DownloadTask, DownloadProgress, DownloadStatus } from "@shared/types/download";
import type { Ref } from "vue";
import type { QualityLevel } from "@/utils/quality";
import { isSameTrackIdentity } from "@/utils/trackIdentity";
import type { Track } from "@shared/types/player";
import { isPlatform } from "@shared/types/platform";
import { buildSongCacheKey } from "@shared/utils/songCacheKey";
import { useSettingsStore } from "@/stores/settings";
import { initDownloadResolver } from "@/services/download/resolver";

export const useDownloadStore = defineStore("download", () => {
  /** 是否尚未结束 */
  const isActive = (status: DownloadStatus): boolean =>
    status === "queued" || status === "downloading";

  /** 活跃队列：下载中置顶，其余按实际入队顺序 */
  const compareActive = (a: DownloadTask, b: DownloadTask): number => {
    if (a.status !== b.status) return a.status === "downloading" ? -1 : 1;
    return a.createdAt - b.createdAt;
  };

  /** 已结束历史：最新完成的在前 */
  const compareHistory = (a: DownloadTask, b: DownloadTask): number =>
    (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt);

  const activeTasks = shallowRef<DownloadTask[]>([]);
  const historyTasks = shallowRef<DownloadTask[]>([]);
  const initialized = ref(false);
  const unsubscribers: Array<() => void> = [];

  /** 进行中任务数（侧边栏角标） */
  const activeCount = computed(() => activeTasks.value.length);

  // 流媒体曲目的 id 已包含服务器 ID，可与在线歌曲共用来源和 ID 匹配
  const downloadedIds = computed(() => {
    const ids = new Set<string>();
    for (const task of historyTasks.value) {
      if (task.status === "done" && task.filePath) ids.add(`${task.track.source}:${task.track.id}`);
    }
    return ids;
  });

  const isDownloaded = (track: Track): boolean =>
    downloadedIds.value.has(`${track.source}:${track.id}`);

  /** 替换或插入一条任务 */
  const applyTask = (task: DownloadTask): void => {
    const active = activeTasks.value.filter((item) => item.taskId !== task.taskId);
    const history = historyTasks.value.filter((item) => item.taskId !== task.taskId);
    if (isActive(task.status)) {
      activeTasks.value = [...active, task].sort(compareActive);
      historyTasks.value = history;
      return;
    }
    activeTasks.value = active;
    historyTasks.value = [task, ...history].sort(compareHistory);
  };

  /** 更新进度 */
  const applyProgress = (data: DownloadProgress): void => {
    const idx = activeTasks.value.findIndex((item) => item.taskId === data.taskId);
    if (idx === -1) return;
    const next = activeTasks.value.slice();
    next[idx] = { ...next[idx], received: data.received, total: data.total };
    activeTasks.value = next;
  };

  /** 拉取全量并订阅增量 */
  const init = async (): Promise<void> => {
    if (initialized.value) return;
    initialized.value = true;
    unsubscribers.push(initDownloadResolver());
    const tasks = await window.api.download.list();
    activeTasks.value = tasks.filter((task) => isActive(task.status)).sort(compareActive);
    historyTasks.value = tasks.filter((task) => !isActive(task.status)).sort(compareHistory);
    unsubscribers.push(window.api.download.onState(applyTask));
    unsubscribers.push(window.api.download.onProgress(applyProgress));
  };

  const cancel = (taskId: string): void => void window.api.download.cancel(taskId);

  const remove = (taskId: string): void => {
    activeTasks.value = activeTasks.value.filter((item) => item.taskId !== taskId);
    historyTasks.value = historyTasks.value.filter((item) => item.taskId !== taskId);
    void window.api.download.remove(taskId);
  };

  const clearFinished = (): void => {
    historyTasks.value = [];
    void window.api.download.clearFinished();
  };

  onScopeDispose(() => {
    for (const off of unsubscribers) off();
    unsubscribers.length = 0;
  });

  return {
    activeTasks,
    historyTasks,
    activeCount,
    isDownloaded,
    init,
    cancel,
    remove,
    clearFinished,
  };
});

/**
 * 菜单打开时查询仍在磁盘上的同档下载文件
 * @param track - 当前菜单的曲目
 * @param open - 菜单是否打开
 * @param menuLevels - 菜单中可见的档位
 * @returns 本轮已验证的下载档位
 */
export const useDownloadedQualityLevels = (
  track: Ref<Track | null | undefined>,
  open: Ref<boolean>,
  menuLevels: Ref<readonly QualityLevel[]>,
) => {
  const downloads = useDownloadStore();
  const levels = shallowRef<ReadonlySet<QualityLevel>>(new Set());
  const query = computed(() => {
    const current = track.value;
    if (!open.value || !current || !isPlatform(current.source) || current.source === "ytmusic")
      return null;
    const candidates = new Set<QualityLevel>();
    for (const task of downloads.historyTasks) {
      if (
        task.status === "done" &&
        task.filePath &&
        task.resolvedQualityLevel &&
        isSameTrackIdentity(task.track, current)
      ) {
        candidates.add(task.resolvedQualityLevel);
      }
    }
    return {
      source: current.source,
      id: current.id,
      candidates: menuLevels.value.filter((level) => candidates.has(level)),
    };
  });
  watch(
    open,
    (opened) => {
      if (opened) void downloads.init().catch(() => undefined);
    },
    { immediate: true },
  );
  watch(
    () => JSON.stringify(query.value),
    async (_key, _oldKey, onCleanup) => {
      levels.value = new Set();
      if (!query.value) return;
      const { source, id, candidates } = query.value;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      const checked = await Promise.all(
        candidates.map(async (qualityLevel) => {
          const file = await window.api.download
            .lookup({ source, id, qualityLevel })
            .catch(() => null);
          return file?.filePath && file.resolvedQualityLevel === qualityLevel ? qualityLevel : null;
        }),
      );
      if (!cancelled) levels.value = new Set(checked.filter((level) => level !== null));
    },
    { immediate: true },
  );
  return levels;
};

/**
 * 菜单打开时集中查询已验证键对应的完整歌曲缓存
 * @param track - 当前菜单的曲目
 * @param open - 菜单是否打开
 * @param menuLevels - 菜单中可见的档位
 * @returns 本轮已验证的缓存档位
 */
export const useCachedQualityLevels = (
  track: Ref<Track | null | undefined>,
  open: Ref<boolean>,
  menuLevels: Ref<readonly QualityLevel[]>,
) => {
  const settings = useSettingsStore();
  const levels = shallowRef<ReadonlySet<QualityLevel>>(new Set());
  const lookups = computed(() => {
    const current = track.value;
    if (
      !open.value ||
      !settings.system.cache?.songCache?.enabled ||
      !current ||
      !isPlatform(current.source) ||
      current.source === "ytmusic"
    )
      return [];
    return menuLevels.value.flatMap((level) => {
      const key = buildSongCacheKey(current, level, true);
      return key ? [{ key, level }] : [];
    });
  });
  watch(
    () => JSON.stringify(lookups.value),
    async (_key, _oldKey, onCleanup) => {
      levels.value = new Set();
      if (!lookups.value.length) return;
      let cancelled = false;
      onCleanup(() => {
        cancelled = true;
      });
      const checked = await Promise.all(
        lookups.value.map(async ({ key, level }) => {
          const path = await window.api.cache.song.lookup(key).catch(() => null);
          return path ? level : null;
        }),
      );
      if (!cancelled) levels.value = new Set(checked.filter((level) => level !== null));
    },
    { immediate: true },
  );
  return levels;
};
