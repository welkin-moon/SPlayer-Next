import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { store } from "@main/store";
import * as downloadManager from "@main/services/downloadManager";
import { trackSchema } from "@main/services/music";
import type { DownloadRequest, DownloadStatus, DownloadTask } from "@shared/types/download";
import type { Track } from "@shared/types/player";
import type { OnlineQualityLevel } from "@shared/types/plugin";
import { jsonContent, jsonResource, requireMainWindow } from "../helpers";

const DOWNLOAD_STATUS_SCHEMA = z.enum([
  "queued",
  "downloading",
  "done",
  "failed",
  "canceled",
  "interrupted",
]);

const DOWNLOAD_QUALITY_SCHEMA = z.enum([
  "jymaster",
  "vivid",
  "sky",
  "jyeffect",
  "hi-res",
  "lossless",
  "hq",
  "sq",
  "lq",
]);

const TRACK_SOURCE_SCHEMA = z.enum([
  "local",
  "streaming",
  "plugin",
  "netease",
  "qqmusic",
  "kugou",
  "ytmusic",
]);

/**
 * 统计各下载状态的任务数量
 * @param tasks - 全部下载任务列表
 * @returns 总数及各状态计数
 */
const countByStatus = (tasks: readonly DownloadTask[]) => {
  const counts: Record<DownloadStatus, number> = {
    queued: 0,
    downloading: 0,
    done: 0,
    failed: 0,
    canceled: 0,
    interrupted: 0,
  };
  for (const task of tasks) {
    counts[task.status] = (counts[task.status] ?? 0) + 1;
  }
  return { total: tasks.length, ...counts };
};

/**
 * 按当前下载配置构造主进程入队请求
 * @param taskId - 下载任务 ID
 * @param track - 待下载曲目
 * @param quality - 可选音质覆盖，缺省使用当前下载配置
 * @returns 完整的下载请求载荷
 */
const buildDownloadRequest = (
  taskId: string,
  track: Track,
  quality?: OnlineQualityLevel,
): DownloadRequest => {
  const settings = store.get("download");
  return {
    taskId,
    track,
    qualityLevel: quality ?? settings.quality,
    coverUrl: track.coverOriginal ?? track.cover,
    tagOptions: {
      embedCover: settings.embedCover,
      embedMeta: settings.embedMeta,
      embedLyric: settings.embedLyric,
      writeLrc: settings.writeLrc,
      saveTtml: settings.saveTtml,
    },
    usePlaybackForDownload: settings.usePlaybackForDownload,
    lyricFileFormat: settings.lyricFileFormat,
  };
};

/**
 * 读取脱敏后的下载配置与任务统计摘要（不暴露本地磁盘目录路径）
 * @returns 下载功能状态与统计信息
 */
const getDownloadSummary = () => {
  const settings = store.get("download");
  const tasks = downloadManager.list();
  return {
    enabled: settings.enabled,
    quality: settings.quality,
    usePlaybackForDownload: settings.usePlaybackForDownload,
    folderScheme: settings.folderScheme,
    overwritePolicy: settings.overwritePolicy,
    hasCustomDir: settings.dir !== null,
    counts: countByStatus(tasks),
  };
};

/**
 * 注册本地下载管理 MCP 工具与资源
 * @param server - MCP 服务实例
 */
export const registerDownloadTools = (server: McpServer): void => {
  server.registerTool(
    "get_download_settings_and_status",
    {
      title: "获取下载设置与状态",
      description:
        "获取下载功能开关、默认音质、分类/覆盖策略以及各状态任务计数摘要（不暴露磁盘绝对路径）",
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    () => jsonContent(getDownloadSummary()),
  );

  server.registerTool(
    "list_downloads",
    {
      title: "列出下载任务",
      description:
        "分页列出下载任务，可按 status 筛选（queued/downloading/done/failed/canceled/interrupted）",
      inputSchema: {
        status: DOWNLOAD_STATUS_SCHEMA.optional(),
        offset: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(50),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    ({ status, offset, limit }) => {
      const all = downloadManager.list();
      const filtered = status ? all.filter((task) => task.status === status) : all;
      return jsonContent({
        total: filtered.length,
        offset,
        limit,
        tasks: filtered.slice(offset, offset + limit),
      });
    },
  );

  server.registerTool(
    "start_download",
    {
      title: "发起曲目下载",
      description:
        "将一组非本地曲目加入下载队列（最多 50 首），可指定目标音质 quality。需要主窗口在线以解析音源与歌词",
      inputSchema: {
        tracks: z.array(trackSchema).min(1).max(50),
        quality: DOWNLOAD_QUALITY_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    ({ tracks, quality }) => {
      requireMainWindow();
      const downloadable = tracks.filter((track) => track.source !== "local");
      if (downloadable.length === 0) {
        throw new Error("本地曲目无需下载，请传入在线、流媒体或插件来源的曲目");
      }
      const requests = downloadable.map((track) =>
        buildDownloadRequest(randomUUID(), track, quality),
      );
      const enqueueResults = downloadManager.enqueueMany(requests);
      let cursor = 0;
      const results = tracks.map((track) => {
        if (track.source === "local") {
          return { trackId: track.id, title: track.title, ok: false, reason: "local" as const };
        }
        const req = requests[cursor];
        const res = enqueueResults[cursor];
        cursor++;
        return {
          taskId: req.taskId,
          trackId: track.id,
          title: track.title,
          ok: res.ok,
          reason: res.reason,
        };
      });
      return jsonContent({ ok: true, results });
    },
  );

  server.registerTool(
    "cancel_download",
    {
      title: "取消下载任务",
      description: "取消正在下载或排队中的指定下载任务",
      inputSchema: {
        taskId: z.string().trim().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ taskId }) => {
      downloadManager.cancel(taskId);
      return jsonContent({ ok: true, taskId });
    },
  );

  server.registerTool(
    "retry_download",
    {
      title: "重试下载任务",
      description:
        "按原任务 ID 重新入队失败、已取消或中断的下载任务，可覆盖下载音质。需要主窗口在线以解析音源",
      inputSchema: {
        taskId: z.string().trim().min(1),
        quality: DOWNLOAD_QUALITY_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    ({ taskId, quality }) => {
      requireMainWindow();
      const task = downloadManager.list().find((item) => item.taskId === taskId);
      if (!task) {
        throw new Error(`下载任务不存在: ${taskId}`);
      }
      if (task.status === "queued" || task.status === "downloading") {
        throw new Error(`下载任务正在进行中，无法重试: ${taskId}`);
      }
      if (task.status === "done") {
        throw new Error(`下载任务已完成，无需重试: ${taskId}`);
      }
      const req = buildDownloadRequest(task.taskId, task.track, quality ?? task.qualityLevel);
      const result = downloadManager.enqueue(req);
      return jsonContent({ ok: result.ok, taskId, reason: result.reason });
    },
  );

  server.registerTool(
    "remove_download",
    {
      title: "删除下载任务与文件",
      description: "删除下载记录，并一并删除已落盘的音频文件及同名歌词文件",
      inputSchema: {
        taskId: z.string().trim().min(1),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    ({ taskId }) => {
      downloadManager.remove(taskId);
      return jsonContent({ ok: true, taskId });
    },
  );

  server.registerTool(
    "clear_finished_downloads",
    {
      title: "清空已结束下载记录",
      description: "清除所有已完成、失败、取消或中断的下载记录（保留队列中与下载中的任务）",
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    () => {
      downloadManager.clearFinished();
      return jsonContent({ ok: true });
    },
  );

  server.registerTool(
    "lookup_downloaded_track",
    {
      title: "查询已下载曲目",
      description: "按来源与曲目 ID 查询是否存在仍有效的已下载本地音频文件",
      inputSchema: {
        source: TRACK_SOURCE_SCHEMA,
        id: z.string().trim().min(1),
        serverId: z.string().trim().min(1).optional(),
        originalId: z.string().trim().min(1).optional(),
        serverRevision: z.number().int().nonnegative().optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ source, id, serverId, originalId, serverRevision }) => {
      const filePath = await downloadManager.lookupDownloadedFile({
        source,
        id,
        serverId,
        originalId,
        serverRevision,
      });
      return jsonContent({ found: filePath !== null, filePath });
    },
  );

  server.registerResource(
    "downloads-summary",
    "splayer://downloads/summary",
    {
      title: "SPlayer 下载摘要",
      description: "本地下载功能设置状态、各状态任务数量以及最近下载任务",
      mimeType: "application/json",
    },
    (uri) => {
      const summary = getDownloadSummary();
      const recentTasks = downloadManager.list().slice(0, 10);
      return jsonResource(uri, { ...summary, recentTasks });
    },
  );
};
