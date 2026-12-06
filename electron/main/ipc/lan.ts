import { ipcMain } from "electron";
import { getMainWindow } from "@main/window";
import { getLanStatus, listLanInterfaces, startLan, stopLan } from "@main/services/lan";

/** 仅允许主窗口开启、停止和查看局域网配对 */
export const registerLanIpc = (): void => {
  const actions: Array<[string, (address: string, port?: number, password?: string) => unknown]> = [
    ["lan:listInterfaces", () => listLanInterfaces()],
    ["lan:status", () => getLanStatus()],
    ["lan:start", (address, port, password) => startLan(address, port, password)],
    ["lan:stop", () => stopLan()],
  ];
  for (const [channel, action] of actions) {
    ipcMain.handle(channel, (event, address: string, port?: number, password?: string) => {
      const window = getMainWindow();
      if (event.sender !== window?.webContents || event.senderFrame !== event.sender.mainFrame) {
        throw new Error("主窗口不可用");
      }
      return action(address, port, password);
    });
  }
};
