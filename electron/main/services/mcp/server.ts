import { appVersion } from "@main/utils/config";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { createMcpEndpoint as createHttpEndpoint, type McpEndpoint } from "./endpoint";
import { registerPlaybackTools } from "./tools/playback";
import { registerPlaylistTools } from "./tools/playlists";
import { registerDownloadTools } from "./tools/downloads";
import { registerSettingsTools } from "./tools/settings";

/**
 * 创建并注册 SPlayer MCP 工具与资源
 * @returns 供 HTTP 会话使用的 MCP 服务
 */
export const createMcpServer = (): McpServer => {
  const server = new McpServer({
    name: "splayer-nexts",
    version: appVersion,
  });

  registerPlaybackTools(server);
  registerPlaylistTools(server);
  registerDownloadTools(server);
  registerSettingsTools(server);

  return server;
};

/** 创建 SPlayer MCP HTTP 端点 */
export const createMcpEndpoint = (): McpEndpoint => createHttpEndpoint(createMcpServer);
