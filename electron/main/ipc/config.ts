import fs from "node:fs/promises";
import path from "node:path";
import { dialog, ipcMain } from "electron";
import { store } from "@main/store";
import { setConfigValue } from "@main/store/applyChange";
import { pruneLocalLyricRepos } from "@main/services/localLyricRepo";
import type { ConfigPath } from "@main/store/types";
import { systemLog } from "@main/utils/logger";
import { syncVocalSettings } from "./vocalBalance";
import { getUpdateState, syncUpdateChannel } from "@main/services/updater";
import { UPDATE_CHANNELS } from "@shared/types/settings";
import {
  createConfigBackup,
  isPlainRecord,
  parseConfigBackup,
  type ConfigExportRequest,
  type ConfigExportResult,
  type ConfigImportResult,
  type ConfigReplaceOptions,
} from "@shared/config/backup";
import { refreshPowerBlocker } from "@main/utils/powerBlocker";

/** 注册配置相关 IPC */
export const registerConfigIpc = (): void => {
  ipcMain.handle("config:get", (_event, keyPath: string) => store.get(keyPath as ConfigPath));
  ipcMain.handle("config:set", (_event, keyPath: string, value: unknown) => {
    if (keyPath === "update.channel" && getUpdateState().phase === "installing") {
      throw new Error("安装启动中，无法切换更新通道");
    }
    if (keyPath === "update.channel" && !UPDATE_CHANNELS.some((channel) => channel === value)) {
      throw new Error(`无效的更新通道: ${String(value)}`);
    }
    setConfigValue(keyPath, value);
  });
  ipcMain.handle("config:getAll", () => store.store);
  ipcMain.handle("config:reset", () => {
    if (getUpdateState().phase === "installing") throw new Error("安装启动中，无法重置配置");
    store.clear();
    pruneLocalLyricRepos();
    syncVocalSettings();
    syncUpdateChannel();
    refreshPowerBlocker();
    return store.store;
  });

  /** 替换整盘配置 */
  ipcMain.handle(
    "config:replaceAll",
    (_event, payload: unknown, options?: ConfigReplaceOptions) => {
      if (getUpdateState().phase === "installing") throw new Error("安装启动中，无法替换配置");
      if (!isPlainRecord(payload)) throw new Error("无效的配置数据");
      store.replaceAll(payload, options);
      pruneLocalLyricRepos();
      syncVocalSettings();
      syncUpdateChannel();
      refreshPowerBlocker();
      return store.store;
    },
  );

  /** 备份 */
  ipcMain.handle(
    "config:exportToFile",
    async (_event, request: ConfigExportRequest): Promise<ConfigExportResult> => {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const result = await dialog.showSaveDialog({
        title: "导出设置备份",
        defaultPath: `splayer-settings-${stamp}.json`,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, reason: "canceled" };
      const payload = createConfigBackup({
        main: store.store,
        renderer: request?.renderer,
        appVersion: request?.appVersion || "unknown",
        portable: request?.options?.portable ?? true,
        includeTheme: request?.options?.includeTheme ?? true,
        includeUiPrefs: request?.options?.includeUiPrefs ?? true,
      });
      try {
        await fs.writeFile(result.filePath, JSON.stringify(payload, null, 2), "utf-8");
        systemLog.info(`[config] settings exported to ${result.filePath}`);
        return { ok: true };
      } catch (err) {
        systemLog.error("[config] exportToFile failed", err);
        return { ok: false, reason: "writeFailed" };
      }
    },
  );

  /** 恢复前的读取与校验预览 */
  ipcMain.handle("config:importFromFile", async (): Promise<ConfigImportResult> => {
    const result = await dialog.showOpenDialog({
      title: "选择设置备份文件",
      filters: [{ name: "JSON", extensions: ["json"] }],
      properties: ["openFile"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return { ok: false, reason: "canceled" };
    }
    const filePath = result.filePaths[0];
    let text: string;
    try {
      text = await fs.readFile(filePath, "utf-8");
    } catch (err) {
      systemLog.error("[config] importFromFile read failed", err);
      return { ok: false, reason: "readFailed" };
    }
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      systemLog.error("[config] importFromFile parse failed", err);
      return { ok: false, reason: "parseFailed" };
    }
    const parsed = parseConfigBackup(raw);
    if (!parsed.ok) {
      systemLog.warn(`[config] importFromFile invalid payload: ${parsed.error}`);
      return { ok: false, reason: "invalidPayload" };
    }
    return {
      ok: true,
      data: parsed.data,
      preview: {
        ...parsed.preview,
        fileName: path.win32.basename(filePath),
      },
    };
  });
};
