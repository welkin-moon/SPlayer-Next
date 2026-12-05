import { randomUUID } from "node:crypto";
import { getMainWindow } from "@main/window";

/**
 * 从桌面渲染器读取本地红心列表
 * @returns 桌面 IndexedDB 中的曲目身份
 */
export const getLanLocalFavorites = async (): Promise<string[]> => {
  const window = getMainWindow();
  if (!window) throw new Error("desktop_unavailable");
  const requestId = randomUUID();
  const channel = "lan:favorites:" + requestId;
  const { ipc } = window.webContents;
  return new Promise((resolve, reject) => {
    /** 接收本次桌面数据并释放超时任务 */
    const receive = (_event: Electron.IpcMainEvent, ids: string[]): void => {
      clearTimeout(timeout);
      resolve(ids);
    };
    const timeout = setTimeout(() => {
      ipc.removeListener(channel, receive);
      reject(new Error("desktop_timeout"));
    }, 5000);
    ipc.once(channel, receive);
    window.webContents.send("player:event", { type: "lanLocalFavorites", data: { requestId } });
  });
};
