import { dialog, ipcMain } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { getBackgroundsDir } from "@main/utils/config";
import { systemLog } from "@main/utils/logger";
import { readFileAutoEncoding } from "@main/utils/encoding";
import {
  BACKGROUND_TYPES,
  backgroundExtension,
  parseBackgroundUrl,
} from "@shared/utils/background";

const MAX_SIZE = { image: 30 * 1024 ** 2, html: 2 * 1024 ** 2, video: 512 * 1024 ** 2 };
let picking = false;

/**
 * 清理旧导入文件
 * @param current - 保留的文件名
 */
const clearImported = async (current?: string): Promise<void> => {
  const dir = getBackgroundsDir();
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    entries.map(async (entry) => {
      const name = entry.name.replace(/(\.html?)\.txt$/, "$1");
      if (
        !entry.isFile() ||
        entry.name === current ||
        !parseBackgroundUrl(`cache://backgrounds/${name}`)
      )
        return;
      await fs.unlink(path.join(dir, entry.name)).catch((error: unknown) => {
        systemLog.warn("[theme] background cleanup failed", error);
      });
    }),
  );
};

/** 注册本地背景导入和读取接口 */
export const registerThemeIpc = (): void => {
  ipcMain.handle("theme:pickBackgroundImage", async (): Promise<string | null> => {
    if (picking) return null;
    picking = true;
    try {
      const result = await dialog.showOpenDialog({
        properties: ["openFile"],
        filters: [{ name: "Background", extensions: Object.keys(BACKGROUND_TYPES) }],
      });
      const source = result.filePaths[0];
      if (result.canceled || !source) return null;
      const ext = backgroundExtension(path.basename(source));
      if (!ext) throw new Error("Invalid background extension");
      const kind = BACKGROUND_TYPES[ext];
      const stat = await fs.stat(source);
      if (!stat.isFile() || !stat.size || stat.size > MAX_SIZE[kind]) {
        throw new Error("Invalid background file size");
      }
      const name = `${randomUUID().replaceAll("-", "")}.${ext}`;
      // 以纯文本保存 HTML，避免缓存协议将其作为页面执行
      const filename = kind === "html" ? `${name}.txt` : name;
      const dir = getBackgroundsDir();
      await fs.mkdir(dir, { recursive: true });
      const dest = path.join(dir, filename);
      try {
        await fs.copyFile(source, dest);
        const copied = await fs.stat(dest);
        if (!copied.size || copied.size > MAX_SIZE[kind])
          throw new Error("Invalid copied background size");
      } catch (error) {
        await fs.unlink(dest).catch(() => {});
        throw error;
      }
      await clearImported(filename);
      return `cache://backgrounds/${name}`;
    } catch (error) {
      systemLog.warn("[theme] background import failed", error);
      throw new Error("Background import failed");
    } finally {
      picking = false;
    }
  });

  ipcMain.handle(
    "theme:readBackgroundHtml",
    async (_event, url: string): Promise<string | null> => {
      const asset = typeof url === "string" && parseBackgroundUrl(url);
      if (!asset || asset.kind !== "html") return null;
      const file = path.join(getBackgroundsDir(), `${asset.name}.txt`);
      try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > MAX_SIZE.html) return null;
        return await readFileAutoEncoding(file);
      } catch {
        return null;
      }
    },
  );

  ipcMain.handle("theme:clearBackgroundImages", async (): Promise<void> => {
    if (!picking) await clearImported();
  });
};
