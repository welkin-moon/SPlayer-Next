import { defaultSystemConfig } from "@shared/defaults/settings";
import { UPDATE_CHANNELS, type SystemConfig } from "@shared/types/settings";
import {
  CONFIG_META_VERSION_KEY,
  isPlainRecord,
  sanitizeMainConfig,
  type ConfigReplaceOptions,
} from "@shared/config/backup";
import { migrations } from "./migrations";

/**
 * 递归合并已校验的配置片段到默认值模板
 * 显式 null 值会覆盖默认值，避免空值合并误还原为默认字符串
 * @param defaults - 默认值节点
 * @param incoming - 经过 sanitizeMainConfig 清洗的节点
 * @returns 合并后的深拷贝对象
 */
const mergeValidated = (defaults: unknown, incoming: unknown): unknown => {
  if (incoming === undefined) return structuredClone(defaults);
  if (!isPlainRecord(defaults) || !isPlainRecord(incoming)) {
    return structuredClone(incoming);
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(defaults)) {
    result[key] = mergeValidated(defaults[key], incoming[key]);
  }
  for (const key of Object.keys(incoming)) {
    if (!Object.prototype.hasOwnProperty.call(result, key)) {
      result[key] = structuredClone(incoming[key]);
    }
  }
  return result;
};

/**
 * 在配置对象上顺序执行未应用的迁移
 * @param target - 待迁移的主进程配置对象
 * @param fromVersion - 当前配置已应用的迁移版本号
 */
export const applyPendingMigrations = (target: SystemConfig, fromVersion: number): void => {
  let currentVersion = fromVersion;
  const pending = migrations
    .filter((m) => m.version > currentVersion)
    .sort((a, b) => a.version - b.version);
  for (const m of pending) {
    m.migrate(target);
    currentVersion = m.version;
  }
  if (pending.length > 0) {
    (target as unknown as Record<string, unknown>)[CONFIG_META_VERSION_KEY] = currentVersion;
  }
};

/**
 * 构造整盘替换后的安全主进程配置
 * 校验类型并剥离未知键，执行缺失迁移，始终保留本机 `mcp.accessKey`
 * 当 `portable` 为 true 时额外保留本机路径、音频输出设备、窗口几何与首启状态
 * @param current - 当前生效的主进程配置
 * @param input - 待导入的主进程配置片段
 * @param options - 替换选项
 * @returns 替换后的完整主进程配置
 */
export const buildReplacedConfig = (
  current: SystemConfig,
  input: unknown,
  options: ConfigReplaceOptions = {},
): SystemConfig => {
  const portable = options.portable === true;
  const { data: sanitized, configVersion } = sanitizeMainConfig(input, { portable });
  const next = mergeValidated(defaultSystemConfig, sanitized) as SystemConfig;

  const initialVersion = portable ? 0 : (configVersion ?? 0);
  applyPendingMigrations(next, initialVersion);

  if (!UPDATE_CHANNELS.some((channel) => channel === next.update.channel)) {
    next.update.channel = defaultSystemConfig.update.channel;
  }

  // 始终保留本机 MCP 连接密钥，避免备份导入覆盖或清空密钥
  next.mcp.accessKey = current.mcp.accessKey;

  if (portable) {
    next.windowStates = structuredClone(current.windowStates);
    next.player.outputDevice = current.player.outputDevice;
    next.library.scanDirs = [...current.library.scanDirs];
    next.library.hiddenFolders = [...current.library.hiddenFolders];
    next.download.dir = current.download.dir;
    next.cache.dir = current.cache.dir;
    next.localLyric.repoDirs = [...current.localLyric.repoDirs];
    next.system.onboardingCompleted = current.system.onboardingCompleted;
    next.system.agreedAgreementVersion = current.system.agreedAgreementVersion;
  }

  return next;
};
