import type { DownloadedAudio, DownloadTask, DownloadTrackIdentity } from "@shared/types/download";
import type { Track } from "@shared/types/player";
import { getDb } from "./index";

/** sqlite 原始行 */
interface RawRow {
  task_id: string;
  track_json: string;
  quality_level: string;
  status: string;
  received: number;
  total: number;
  file_path: string | null;
  error_code: string | null;
  tag_warning: number;
  created_at: number;
  finished_at: number | null;
}

/**
 * 读取任务快照，旧记录缺少实得档位时保留未知状态
 * @param raw - SQLite 下载记录
 * @returns 下载任务
 */
const toTask = (raw: RawRow): DownloadTask => {
  const { downloadResolvedQuality, ...track } = JSON.parse(raw.track_json) as Track & {
    downloadResolvedQuality?: DownloadTask["resolvedQualityLevel"];
  };
  return {
    taskId: raw.task_id,
    track,
    resolvedQualityLevel: downloadResolvedQuality,
    qualityLevel: raw.quality_level as DownloadTask["qualityLevel"],
    status: raw.status as DownloadTask["status"],
    received: raw.received,
    total: raw.total,
    filePath: raw.file_path ?? undefined,
    errorCode: raw.error_code ?? undefined,
    tagWarning: raw.tag_warning === 1,
    createdAt: raw.created_at,
    finishedAt: raw.finished_at ?? undefined,
  };
};

/**
 * 写入任务及实得档位，沿用 track_json 以兼容既有 SQLite 表
 * @param task - 下载任务
 */
export const upsert = (task: DownloadTask): void => {
  getDb()
    .prepare(
      `INSERT INTO download_tasks
         (task_id, track_json, quality_level, status, received, total, file_path, error_code, tag_warning, created_at, finished_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(task_id) DO UPDATE SET
         track_json = excluded.track_json,
         quality_level = excluded.quality_level,
         status = excluded.status,
         received = excluded.received,
         total = excluded.total,
         file_path = excluded.file_path,
         error_code = excluded.error_code,
         tag_warning = excluded.tag_warning,
         finished_at = excluded.finished_at`,
    )
    .run(
      task.taskId,
      JSON.stringify({ ...task.track, downloadResolvedQuality: task.resolvedQualityLevel }),
      task.qualityLevel,
      task.status,
      task.received,
      task.total,
      task.filePath ?? null,
      task.errorCode ?? null,
      task.tagWarning ? 1 : 0,
      task.createdAt,
      task.finishedAt ?? null,
    );
};

/** 按 id 查 */
export const findById = (taskId: string): DownloadTask | null => {
  const raw = getDb().prepare("SELECT * FROM download_tasks WHERE task_id = ?").get(taskId) as
    RawRow | undefined;
  return raw ? toTask(raw) : null;
};

/** 列出全部任务，最新在前 */
export const listAll = (): DownloadTask[] => {
  const rows = getDb()
    .prepare("SELECT * FROM download_tasks ORDER BY created_at DESC")
    .all() as RawRow[];
  return rows.map(toTask);
};

/**
 * 精确查询歌曲的已完成文件路径
 * @param track - 歌曲身份，流媒体需匹配服务器和原始 ID
 * @returns 按完成时间倒序排列的候选文件路径
 */
export const listCompletedAudio = (track: DownloadTrackIdentity): DownloadedAudio[] => {
  const rows = getDb()
    .prepare(
      `SELECT file_path AS filePath,
         json_extract(track_json, '$.downloadResolvedQuality') AS resolvedQualityLevel
       FROM download_tasks
       WHERE status = 'done' AND file_path IS NOT NULL
         AND json_extract(track_json, '$.source') = ?
         AND json_extract(track_json, '$.id') = ?
         AND (? != 'streaming' OR (
           json_extract(track_json, '$.serverId') = ?
           AND json_extract(track_json, '$.originalId') = ?
           AND coalesce(json_extract(track_json, '$.serverRevision'), 0) = ?
         ))
         AND (? IS NULL OR json_extract(track_json, '$.downloadResolvedQuality') = ?)
       ORDER BY finished_at DESC, created_at DESC, task_id DESC`,
    )
    .all(
      track.source,
      track.id,
      track.source,
      track.serverId ?? null,
      track.originalId ?? null,
      track.serverRevision ?? 0,
      track.qualityLevel ?? null,
      track.qualityLevel ?? null,
    ) as Array<{
    filePath: string;
    resolvedQualityLevel: DownloadedAudio["resolvedQualityLevel"] | null;
  }>;
  return rows.map(({ filePath, resolvedQualityLevel }) => ({
    filePath,
    resolvedQualityLevel: resolvedQualityLevel ?? undefined,
  }));
};

/**
 * 保留历史路径查询入口
 * @param track - 歌曲身份及可选的实得档位
 * @returns 已完成的候选路径
 */
export const listCompletedPaths = (track: DownloadTrackIdentity): string[] =>
  listCompletedAudio(track).map(({ filePath }) => filePath);

/**
 * 文件覆盖前作废旧记录对该路径的音质证明
 * @param filePath - 即将覆盖的下载路径
 */
export const clearPathQuality = (filePath: string): void => {
  getDb()
    .prepare(
      `UPDATE download_tasks
     SET track_json = json_remove(track_json, '$.downloadResolvedQuality')
     WHERE file_path = ? AND json_type(track_json, '$.downloadResolvedQuality') IS NOT NULL`,
    )
    .run(filePath);
};

/**
 * 查询用于去重的已完成任务，流媒体与 YTM 沿用原文件或选流偏好语义
 * @param quality - 查询档位
 * @returns 候选下载任务
 */
export const listCompletedByQuality = (quality: string): DownloadTask[] => {
  const rows = getDb()
    .prepare(
      `SELECT * FROM download_tasks WHERE status = 'done' AND CASE
         WHEN json_extract(track_json, '$.source') IN ('streaming', 'ytmusic') THEN quality_level
         ELSE json_extract(track_json, '$.downloadResolvedQuality') END = ?`,
    )
    .all(quality) as RawRow[];
  return rows.map(toTask);
};

/** 删除一条 */
export const remove = (taskId: string): void => {
  getDb().prepare("DELETE FROM download_tasks WHERE task_id = ?").run(taskId);
};

/** 删除全部已结束（非进行中）任务 */
export const clearFinished = (): void => {
  getDb().prepare("DELETE FROM download_tasks WHERE status NOT IN ('queued','downloading')").run();
};

/** 启动时把残留的进行中任务重置为中断 */
export const markInterrupted = (): void => {
  getDb()
    .prepare(
      "UPDATE download_tasks SET status = 'interrupted' WHERE status IN ('queued','downloading')",
    )
    .run();
};
