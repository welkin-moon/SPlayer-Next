import { ipcMain } from "electron";
import { getMainWindow } from "@main/window";
import {
  getLanStatus,
  listLanInterfaces,
  renewLanPairing,
  startLan,
  stopLan,
} from "@main/services/lan";

/** 仅允许主窗口开启、停止和查看局域网配对 */
export const registerLanIpc = (): void => {
  for (const [channel, action] of [
    ["lan:listInterfaces", listLanInterfaces],
    ["lan:status", getLanStatus],
    ["lan:renewPairing", renewLanPairing],
    ["lan:start", startLan],
    ["lan:stop", stopLan],
  ] as const) {
    ipcMain.handle(channel, (event, address: string, port?: number) => {
      const window = getMainWindow();
      if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
        throw new Error("主窗口不可用");
      }
      return action(address, port);
    });
  }
};
