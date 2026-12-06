import type { BrowserWindow } from "electron";
import { getMainWindow } from "@main/window";

/**
 * 将任意数据包装为 MCP JSON 文本工具返回
 * @param value - 可序列化的数据
 * @returns MCP 工具响应内容
 */
export const jsonContent = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value) }],
});

/**
 * 将任意数据包装为 MCP JSON 资源响应
 * @param uri - 资源 URI
 * @param value - 可序列化的数据
 * @returns MCP 资源内容
 */
export const jsonResource = (uri: URL, value: unknown) => ({
  contents: [
    {
      uri: uri.href,
      mimeType: "application/json",
      text: JSON.stringify(value),
    },
  ],
});

/**
 * 检查主窗口是否可用，不可用时抛出明确错误
 * @returns 可用的主窗口实例
 */
export const requireMainWindow = (): BrowserWindow => {
  const window = getMainWindow();
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
    throw new Error("Playback window is unavailable");
  }
  return window;
};
