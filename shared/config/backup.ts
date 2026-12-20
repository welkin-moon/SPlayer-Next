import { z } from "zod/v4";
import { defaultSystemConfig } from "../defaults/settings";
import { defaultHotkeyBindings } from "../defaults/hotkeys";
import { ALL_PLATFORMS, type Platform } from "../types/platform";
import type { RepeatMode, ShuffleMode } from "../types/player";
import { PLUGIN_GRANTS } from "../types/plugin";
import { UPDATE_CHANNELS } from "../types/settings";

/** 备份文件标识 */
export const CONFIG_BACKUP_TYPE = "splayer-settings" as const;

/** 当前导出的备份 schema 版本 */
export const CONFIG_BACKUP_SCHEMA_VERSION = 2 as const;

/** 主进程配置迁移版本元键 */
export const CONFIG_META_VERSION_KEY = "__configVersion" as const;

/** 便携模式下需要剥离的主进程本机字段路径 */
export const PORTABLE_EXCLUDED_MAIN_PATHS = [
  "windowStates",
  "player.outputDevice",
  "library.scanDirs",
  "library.hiddenFolders",
  "download.dir",
  "cache.dir",
  "localLyric.repoDirs",
  "system.onboardingCompleted",
  "system.agreedAgreementVersion",
  CONFIG_META_VERSION_KEY,
] as const;

/** 渲染端 status store 允许备份的界面偏好键 */
export const STATUS_UI_PREF_KEYS = [
  "repeatMode",
  "shuffleMode",
  "searchPlatform",
  "sortPreferences",
] as const;

/** 渲染端 settings store 允许备份的顶层分区 */
const RENDERER_SETTINGS_ALLOWED_KEYS = new Set([
  "locale",
  "appearance",
  "player",
  "preset",
  "lyric",
]);

/** 渲染端 settings store 持久化中可能混入的运行时窗口标记 */
const RENDERER_SETTINGS_RUNTIME_KEYS = new Set([
  "isDesktopLyricOpen",
  "isDynamicIslandOpen",
  "isTaskbarLyricOpen",
  "isDesktopWidgetOpen",
]);

/** 严格禁止进入备份的渲染端存储分区 */
const EXCLUDED_RENDERER_SECTIONS = new Set(["user", "data"]);

/** 拒绝作为对象键的原型链保留名 */
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PORTABLE_EXCLUDED_MAIN_SET = new Set<string>(PORTABLE_EXCLUDED_MAIN_PATHS);
const PLUGIN_GRANT_SET = new Set<string>(PLUGIN_GRANTS);

const EQUALIZER_PRESETS = [
  "flat",
  "custom",
  "pop",
  "rock",
  "classical",
  "electronic",
  "bass",
  "vocal",
  "dance",
  "soft",
] as const;

const SORT_KEYS = [
  "library",
  "folders",
  "liked.local",
  "liked.online",
  "collection.album",
  "collection.playlist",
  "collection.radio",
  "collection.cloud",
  "artist",
  "history",
  "cloud",
] as const;

const SORT_FIELDS = [
  "none",
  "title",
  "artist",
  "album",
  "path",
  "duration",
  "size",
  "mtime",
  "ctime",
  "track",
] as const;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

/** 备份包含的可恢复区块标识 */
export type ConfigBackupSection = "main" | "settings" | "theme" | "status";

/** 校验清理告警类型 */
export type ConfigBackupWarningCode =
  "unknown_key" | "invalid_value" | "redacted_secret" | "excluded_section";

/** 单条校验告警 */
export interface ConfigBackupWarning {
  /** 告警分类 */
  code: ConfigBackupWarningCode;
  /** 对应字段路径 */
  path: string;
}

/** 备份中的图片背景设置 */
export interface ConfigBackupImageBackground {
  src?: string;
  blur?: number;
  dim?: number;
  scale?: number;
}

/** 备份中的主题配置 */
export interface ConfigBackupThemeState {
  mode?: "light" | "dark" | "system";
  source?: "default" | "custom" | "cover" | "solid";
  customColor?: string;
  globalTint?: boolean;
  appearanceStyle?: "solid" | "image";
  imageBackground?: ConfigBackupImageBackground;
  imageBackgroundColor?: string | null;
}

/** 备份中的列表排序偏好 */
export interface ConfigBackupSortPreference {
  field: (typeof SORT_FIELDS)[number];
  order: "asc" | "desc";
}

/** 备份中的界面偏好（来自 status store） */
export interface ConfigBackupStatusPreferences {
  repeatMode?: RepeatMode;
  shuffleMode?: ShuffleMode;
  searchPlatform?: Platform;
  sortPreferences?: Record<string, ConfigBackupSortPreference>;
}

/** 备份中的渲染端数据 */
export interface ConfigBackupRendererPayload {
  settings?: Record<string, unknown>;
  theme?: ConfigBackupThemeState;
  status?: ConfigBackupStatusPreferences;
}

/** 导出选项 */
export interface ConfigExportOptions {
  /** 便携模式，剥离本机路径、设备与窗口状态 */
  portable: boolean;
  /** 是否包含主题配置 */
  includeTheme: boolean;
  /** 是否包含界面偏好 */
  includeUiPrefs: boolean;
}

/** 渲染端发起导出时的请求参数 */
export interface ConfigExportRequest {
  /** 应用版本号 */
  appVersion: string;
  /** 导出选项 */
  options: ConfigExportOptions;
  /** 渲染端各 store 持久化数据 */
  renderer: ConfigBackupRendererPayload;
}

/** 导出文件结果 */
export interface ConfigExportResult {
  ok: boolean;
  reason?: "canceled" | "writeFailed";
}

/** 写入磁盘的 v2 备份载荷 */
export interface ConfigBackupPayloadV2 {
  type: typeof CONFIG_BACKUP_TYPE;
  schemaVersion: typeof CONFIG_BACKUP_SCHEMA_VERSION;
  appVersion: string;
  exportedAt: number;
  portable: boolean;
  main: Record<string, unknown>;
  renderer: ConfigBackupRendererPayload;
}

/** 校验并清洗后的备份载荷 */
export interface ConfigBackupValidatedPayload {
  type: typeof CONFIG_BACKUP_TYPE;
  schemaVersion: 1 | 2;
  appVersion: string;
  exportedAt: number | null;
  portable: boolean;
  main: Record<string, unknown>;
  renderer: ConfigBackupRendererPayload;
}

/** 导入预览元数据 */
export interface ConfigBackupPreview {
  schemaVersion: 1 | 2;
  appVersion: string;
  exportedAt: number | null;
  portable: boolean;
  sections: ConfigBackupSection[];
  warnings: ConfigBackupWarning[];
  fileName?: string;
}

/** 导入文件 IPC 返回结果 */
export type ConfigImportResult =
  | {
      ok: true;
      data: ConfigBackupValidatedPayload;
      preview: ConfigBackupPreview;
    }
  | {
      ok: false;
      reason: "canceled" | "readFailed" | "parseFailed" | "invalidPayload";
    };

/** 主进程整盘替换选项 */
export interface ConfigReplaceOptions {
  /** 是否按便携备份恢复，为 true 时保留本机路径、设备与窗口状态 */
  portable?: boolean;
}

/** 构建备份载荷的入参 */
export interface CreateConfigBackupInput {
  main: unknown;
  renderer?: ConfigBackupRendererPayload;
  appVersion: string;
  exportedAt?: number;
  portable?: boolean;
  includeTheme?: boolean;
  includeUiPrefs?: boolean;
}

/** 主进程配置清洗选项 */
export interface SanitizeMainConfigOptions {
  /** 是否按便携模式剥离本机字段 */
  portable?: boolean;
  /** 告警路径前缀 */
  pathPrefix?: string;
  /** 是否允许待迁移的旧 alpha 更新通道 */
  allowLegacyAlphaChannel?: boolean;
}

/** 主进程配置清洗结果 */
export interface SanitizeMainConfigResult {
  data: Record<string, unknown>;
  warnings: ConfigBackupWarning[];
  configVersion?: number;
}

/** 备份解析结果 */
export type ParseConfigBackupResult =
  | {
      ok: true;
      data: ConfigBackupValidatedPayload;
      preview: ConfigBackupPreview;
    }
  | {
      ok: false;
      error: string;
    };

const finiteNumberSchema = z.number().finite();
const portSchema = z.number().int().min(1).max(65535);
const nullableStringSchema = z.string().nullable();
const nullableFiniteNumberSchema = z.number().finite().nullable();

/** 按点号路径校验主进程叶子字段的专用 Zod 规则 */
const MAIN_FIELD_SCHEMAS: Record<string, z.ZodType> = {
  "player.outputDevice": nullableStringSchema,
  "player.volume": finiteNumberSchema.min(0).max(1),
  "player.fadeDuration": finiteNumberSchema.min(0),
  "player.audioOutputMode": z.enum(["shared", "exclusive"]),
  "player.equalizer.preset": z.enum(EQUALIZER_PRESETS),
  "player.equalizer.bands": z.array(finiteNumberSchema.min(-15).max(15)).length(10),
  "player.equalizer.preamp": finiteNumberSchema.min(-12).max(12),
  "media.discord.displayMode": z.enum(["name", "state", "details"]),
  "library.scanDirs": z.array(z.string()),
  "library.hiddenFolders": z.array(z.string()),
  "library.minDurationMs": finiteNumberSchema.min(0),
  "library.artistSeparators": z.array(z.string()),
  "localLyric.repoDirs": z.array(z.string()),
  "desktopLyric.orientation": z.enum(["horizontal", "vertical"]),
  "desktopLyric.align": z.enum(["left", "center", "right", "justify"]),
  "dynamicIsland.scale": finiteNumberSchema.min(0.5).max(2),
  "dynamicIsland.transition": z.enum(["bounce", "smooth"]),
  "taskbarLyric.position": z.enum(["auto", "left", "right"]),
  "taskbarLyric.colorMode": z.enum(["taskbar", "taskbarInverse", "light", "dark"]),
  "desktopWidget.preset": z.enum(["compact", "medium", "large"]),
  "desktopWidget.theme": z.enum(["dark", "light", "cover"]),
  "desktopWidget.pinMode": z.enum(["alwaysOnTop", "normal", "desktop"]),
  "desktopWidget.opacity": finiteNumberSchema.min(0.4).max(1),
  "cache.dir": nullableStringSchema,
  "cache.songCache.sizeLimitGb": finiteNumberSchema.min(0),
  "cache.motionCoverSizeLimitMb": finiteNumberSchema.min(0),
  "download.dir": nullableStringSchema,
  "download.quality": z.enum([
    "jymaster",
    "vivid",
    "sky",
    "jyeffect",
    "hi-res",
    "lossless",
    "hq",
    "sq",
    "lq",
  ]),
  "download.folderScheme": z.enum(["none", "artist", "artist-album"]),
  "download.overwritePolicy": z.enum(["rename", "overwrite", "skip"]),
  "download.lyricFileFormat": z.enum(["lrc", "enhanced-lrc"]),
  "externalApi.port": portSchema,
  "mcp.port": portSchema,
  "system.uiZoom": finiteNumberSchema.min(50).max(200),
  "system.agreedAgreementVersion": z.number().int().min(0),
  "system.kugouLoginVersion": z.enum(["standard", "concept"]),
  "system.networkProxy.protocol": z.enum(["off", "http", "https", "socks5"]),
  "system.networkProxy.port": portSchema,
  "system.ytmusicProxy.mode": z.enum(["follow", "direct", "http", "https", "socks5"]),
  "system.ytmusicProxy.port": portSchema,
  "system.neteaseScrobbleMode": z.enum(["legacy", "ncbl"]),
  "windowStates.main.x": nullableFiniteNumberSchema,
  "windowStates.main.y": nullableFiniteNumberSchema,
  "windowStates.desktopLyric.x": nullableFiniteNumberSchema,
  "windowStates.desktopLyric.y": nullableFiniteNumberSchema,
  "windowStates.dynamicIsland.mode": z.enum(["snapped", "floating"]),
  "windowStates.dynamicIsland.x": nullableFiniteNumberSchema,
  "windowStates.dynamicIsland.y": nullableFiniteNumberSchema,
  "windowStates.desktopWidget.x": nullableFiniteNumberSchema,
  "windowStates.desktopWidget.y": nullableFiniteNumberSchema,
  "plugins.priority.musicUrl": z.array(z.string()),
};

const localeSchema = z.enum(["zh-CN", "en-US"]);
const themeModeSchema = z.enum(["light", "dark", "system"]);
const themeSourceSchema = z.enum(["default", "custom", "cover", "solid"]);
const appearanceStyleSchema = z.enum(["solid", "image"]);
const hexColorSchema = z.string().regex(HEX_COLOR_RE);
const repeatModeSchema = z.enum(["list", "one"]);
const shuffleModeSchema = z.enum(["off", "on"]);
const platformSchema = z.enum(ALL_PLATFORMS as [Platform, ...Platform[]]);
const sortKeySet = new Set<string>(SORT_KEYS);
const sortPreferenceSchema = z.object({
  field: z.enum(SORT_FIELDS),
  order: z.enum(["asc", "desc"]),
});

/**
 * 判断值是否为普通键值对象（排除 null 与数组）
 * @param value - 待检测值
 * @returns 是否为普通对象
 */
export const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * 拼接告警路径
 * @param prefix - 前缀路径
 * @param path - 相对路径
 * @returns 完整路径
 */
const joinPath = (prefix: string, path: string): string => (prefix ? `${prefix}.${path}` : path);

/**
 * 清洗动态键值表 `player.lyricOffsets`
 * @param value - 原始值
 * @param fullPath - 完整告警路径
 * @param warnings - 告警收集数组
 * @returns 合法映射或 undefined
 */
const sanitizeLyricOffsets = (
  value: unknown,
  fullPath: string,
  warnings: ConfigBackupWarning[],
): Record<string, number> | undefined => {
  if (!isPlainRecord(value)) {
    warnings.push({ code: "invalid_value", path: fullPath });
    return undefined;
  }
  const result: Record<string, number> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: `${fullPath}.${key}` });
      continue;
    }
    const offset = value[key];
    if (typeof offset === "number" && Number.isFinite(offset)) {
      result[key] = offset;
    } else {
      warnings.push({ code: "invalid_value", path: `${fullPath}.${key}` });
    }
  }
  return result;
};

/**
 * 清洗动态键值表 `plugins.enabled`
 * @param value - 原始值
 * @param fullPath - 完整告警路径
 * @param warnings - 告警收集数组
 * @returns 合法映射或 undefined
 */
const sanitizePluginsEnabled = (
  value: unknown,
  fullPath: string,
  warnings: ConfigBackupWarning[],
): Record<string, boolean> | undefined => {
  if (!isPlainRecord(value)) {
    warnings.push({ code: "invalid_value", path: fullPath });
    return undefined;
  }
  const result: Record<string, boolean> = {};
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: `${fullPath}.${key}` });
      continue;
    }
    const enabled = value[key];
    if (typeof enabled === "boolean") {
      result[key] = enabled;
    } else {
      warnings.push({ code: "invalid_value", path: `${fullPath}.${key}` });
    }
  }
  return result;
};

/**
 * 清洗动态键值表 `plugins.permissions`
 * @param value - 原始值
 * @param fullPath - 完整告警路径
 * @param warnings - 告警收集数组
 * @returns 合法权限映射或 undefined
 */
const sanitizePluginsPermissions = (
  value: unknown,
  fullPath: string,
  warnings: ConfigBackupWarning[],
): Record<string, Record<string, boolean>> | undefined => {
  if (!isPlainRecord(value)) {
    warnings.push({ code: "invalid_value", path: fullPath });
    return undefined;
  }
  const result: Record<string, Record<string, boolean>> = {};
  for (const pluginId of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(pluginId)) {
      warnings.push({ code: "unknown_key", path: `${fullPath}.${pluginId}` });
      continue;
    }
    const perms = value[pluginId];
    if (!isPlainRecord(perms)) {
      warnings.push({ code: "invalid_value", path: `${fullPath}.${pluginId}` });
      continue;
    }
    const cleanPerms: Record<string, boolean> = {};
    for (const grant of Object.keys(perms)) {
      if (FORBIDDEN_OBJECT_KEYS.has(grant) || !PLUGIN_GRANT_SET.has(grant)) {
        warnings.push({ code: "unknown_key", path: `${fullPath}.${pluginId}.${grant}` });
        continue;
      }
      const allowed = perms[grant];
      if (typeof allowed === "boolean") {
        cleanPerms[grant] = allowed;
      } else {
        warnings.push({ code: "invalid_value", path: `${fullPath}.${pluginId}.${grant}` });
      }
    }
    result[pluginId] = cleanPerms;
  }
  return result;
};

/**
 * 清洗动态键值表 `plugins.perPlugin`
 * @param value - 原始值
 * @param fullPath - 完整告警路径
 * @param warnings - 告警收集数组
 * @returns 合法插件配置映射或 undefined
 */
const sanitizePluginsPerPlugin = (
  value: unknown,
  fullPath: string,
  warnings: ConfigBackupWarning[],
): Record<string, Record<string, boolean | number | string>> | undefined => {
  if (!isPlainRecord(value)) {
    warnings.push({ code: "invalid_value", path: fullPath });
    return undefined;
  }
  const result: Record<string, Record<string, boolean | number | string>> = {};
  for (const pluginId of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(pluginId)) {
      warnings.push({ code: "unknown_key", path: `${fullPath}.${pluginId}` });
      continue;
    }
    const settings = value[pluginId];
    if (!isPlainRecord(settings)) {
      warnings.push({ code: "invalid_value", path: `${fullPath}.${pluginId}` });
      continue;
    }
    const cleanSettings: Record<string, boolean | number | string> = {};
    for (const key of Object.keys(settings)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        warnings.push({ code: "unknown_key", path: `${fullPath}.${pluginId}.${key}` });
        continue;
      }
      const item = settings[key];
      if (
        typeof item === "boolean" ||
        typeof item === "string" ||
        (typeof item === "number" && Number.isFinite(item))
      ) {
        cleanSettings[key] = item;
      } else {
        warnings.push({ code: "invalid_value", path: `${fullPath}.${pluginId}.${key}` });
      }
    }
    result[pluginId] = cleanSettings;
  }
  return result;
};

/**
 * 递归比对默认值清洗主进程配置节点
 * @param inputNode - 输入对象节点
 * @param defaultNode - 默认配置对应节点
 * @param relPath - 相对主配置的字段路径
 * @param options - 清洗选项
 * @param warnings - 告警收集数组
 * @returns 清洗后的对象节点
 */
const sanitizeMainNode = (
  inputNode: Record<string, unknown>,
  defaultNode: Record<string, unknown>,
  relPath: string,
  options: Required<SanitizeMainConfigOptions>,
  warnings: ConfigBackupWarning[],
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};

  for (const key of Object.keys(inputNode)) {
    const childRel = relPath ? `${relPath}.${key}` : key;
    const fullPath = joinPath(options.pathPrefix, childRel);

    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }

    // 顶层 __configVersion 已在入口单独处理
    if (!relPath && key === CONFIG_META_VERSION_KEY) {
      continue;
    }

    // mcp.accessKey 始终禁止导出与覆盖导入
    if (childRel === "mcp.accessKey") {
      if (inputNode[key] !== undefined) {
        warnings.push({ code: "redacted_secret", path: fullPath });
      }
      continue;
    }

    if (options.portable && PORTABLE_EXCLUDED_MAIN_SET.has(childRel)) {
      continue;
    }

    if (!Object.prototype.hasOwnProperty.call(defaultNode, key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }

    const rawValue = inputNode[key];
    const defaultValue = defaultNode[key];

    if (childRel === "update.channel") {
      const allowed = options.allowLegacyAlphaChannel
        ? [...UPDATE_CHANNELS, "alpha"]
        : [...UPDATE_CHANNELS];
      if (typeof rawValue === "string" && allowed.includes(rawValue)) {
        result[key] = rawValue;
      } else {
        warnings.push({ code: "invalid_value", path: fullPath });
      }
      continue;
    }

    if (childRel === "player.lyricOffsets") {
      const cleaned = sanitizeLyricOffsets(rawValue, fullPath, warnings);
      if (cleaned !== undefined) result[key] = cleaned;
      continue;
    }
    if (childRel === "plugins.enabled") {
      const cleaned = sanitizePluginsEnabled(rawValue, fullPath, warnings);
      if (cleaned !== undefined) result[key] = cleaned;
      continue;
    }
    if (childRel === "plugins.permissions") {
      const cleaned = sanitizePluginsPermissions(rawValue, fullPath, warnings);
      if (cleaned !== undefined) result[key] = cleaned;
      continue;
    }
    if (childRel === "plugins.perPlugin") {
      const cleaned = sanitizePluginsPerPlugin(rawValue, fullPath, warnings);
      if (cleaned !== undefined) result[key] = cleaned;
      continue;
    }
    if (childRel === "hotkeys.bindings") {
      if (!isPlainRecord(rawValue)) {
        warnings.push({ code: "invalid_value", path: fullPath });
        continue;
      }
      const nested = sanitizeMainNode(
        rawValue,
        defaultHotkeyBindings as unknown as Record<string, unknown>,
        childRel,
        options,
        warnings,
      );
      if (Object.keys(nested).length > 0) {
        result[key] = nested;
      }
      continue;
    }

    // 快捷键绑定叶子支持 string | null
    if (relPath.startsWith("hotkeys.bindings.") && (key === "inApp" || key === "global")) {
      const parsed = nullableStringSchema.safeParse(rawValue);
      if (parsed.success) {
        result[key] = parsed.data;
      } else {
        warnings.push({ code: "invalid_value", path: fullPath });
      }
      continue;
    }

    const customSchema = MAIN_FIELD_SCHEMAS[childRel];
    if (customSchema) {
      const parsed = customSchema.safeParse(rawValue);
      if (parsed.success) {
        result[key] = parsed.data;
      } else {
        warnings.push({ code: "invalid_value", path: fullPath });
      }
      continue;
    }

    if (isPlainRecord(defaultValue)) {
      if (!isPlainRecord(rawValue)) {
        warnings.push({ code: "invalid_value", path: fullPath });
        continue;
      }
      const nested = sanitizeMainNode(rawValue, defaultValue, childRel, options, warnings);
      if (Object.keys(nested).length > 0) {
        result[key] = nested;
      }
      continue;
    }

    if (typeof defaultValue === "boolean") {
      if (typeof rawValue === "boolean") result[key] = rawValue;
      else warnings.push({ code: "invalid_value", path: fullPath });
      continue;
    }

    if (typeof defaultValue === "number") {
      if (typeof rawValue === "number" && Number.isFinite(rawValue)) result[key] = rawValue;
      else warnings.push({ code: "invalid_value", path: fullPath });
      continue;
    }

    if (typeof defaultValue === "string") {
      if (typeof rawValue === "string") result[key] = rawValue;
      else warnings.push({ code: "invalid_value", path: fullPath });
      continue;
    }

    warnings.push({ code: "invalid_value", path: fullPath });
  }

  return result;
};

/**
 * 校验并清洗主进程配置对象
 * @param input - 原始主进程配置对象
 * @param options - 清洗选项
 * @returns 清洗结果、告警列表与迁移版本号
 */
export const sanitizeMainConfig = (
  input: unknown,
  options: SanitizeMainConfigOptions = {},
): SanitizeMainConfigResult => {
  const warnings: ConfigBackupWarning[] = [];
  const pathPrefix = options.pathPrefix ?? "";
  const portable = options.portable ?? false;

  if (!isPlainRecord(input)) {
    warnings.push({ code: "invalid_value", path: pathPrefix || "main" });
    return { data: {}, warnings };
  }

  let configVersion: number | undefined;
  if (Object.prototype.hasOwnProperty.call(input, CONFIG_META_VERSION_KEY)) {
    const rawVersion = input[CONFIG_META_VERSION_KEY];
    if (typeof rawVersion === "number" && Number.isInteger(rawVersion) && rawVersion >= 0) {
      configVersion = rawVersion;
    } else if (!portable) {
      warnings.push({
        code: "invalid_value",
        path: joinPath(pathPrefix, CONFIG_META_VERSION_KEY),
      });
    }
  }

  const allowLegacyAlphaChannel =
    options.allowLegacyAlphaChannel ?? (configVersion === undefined || configVersion < 1);

  const sanitized = sanitizeMainNode(
    input,
    defaultSystemConfig as unknown as Record<string, unknown>,
    "",
    {
      portable,
      pathPrefix,
      allowLegacyAlphaChannel,
    },
    warnings,
  );

  if (!portable && configVersion !== undefined) {
    sanitized[CONFIG_META_VERSION_KEY] = configVersion;
  }

  return { data: sanitized, warnings, configVersion };
};

/**
 * 递归清洗普通 JSON 值，过滤原型链保留键与非有限数值
 * @param value - 原始值
 * @param fullPath - 当前告警路径
 * @param warnings - 告警收集数组
 * @returns 清洗后的值或 undefined
 */
const sanitizePlainJsonValue = (
  value: unknown,
  fullPath: string,
  warnings: ConfigBackupWarning[],
): unknown => {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    warnings.push({ code: "invalid_value", path: fullPath });
    return undefined;
  }
  if (Array.isArray(value)) {
    const list: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      const cleaned = sanitizePlainJsonValue(value[i], `${fullPath}[${i}]`, warnings);
      if (cleaned !== undefined) list.push(cleaned);
    }
    return list;
  }
  if (isPlainRecord(value)) {
    const obj: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        warnings.push({ code: "unknown_key", path: `${fullPath}.${key}` });
        continue;
      }
      const cleaned = sanitizePlainJsonValue(value[key], `${fullPath}.${key}`, warnings);
      if (cleaned !== undefined) obj[key] = cleaned;
    }
    return obj;
  }
  warnings.push({ code: "invalid_value", path: fullPath });
  return undefined;
};

/**
 * 清洗渲染端 settings store 持久化对象
 * @param input - 原始 settings 数据
 * @param portable - 是否为便携模式
 * @param warnings - 告警收集数组
 * @returns 清洗后的 settings 对象或 undefined
 */
const sanitizeRendererSettings = (
  input: unknown,
  portable: boolean,
  warnings: ConfigBackupWarning[],
): Record<string, unknown> | undefined => {
  if (input === undefined) return undefined;
  if (!isPlainRecord(input)) {
    warnings.push({ code: "invalid_value", path: "renderer.settings" });
    return undefined;
  }
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const fullPath = `renderer.settings.${key}`;
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }
    if (key === "system") {
      warnings.push({ code: "excluded_section", path: fullPath });
      continue;
    }
    // 兼容旧版 v1 备份中 Pinia 顺带落盘的运行时窗口可见标记
    if (RENDERER_SETTINGS_RUNTIME_KEYS.has(key)) {
      continue;
    }
    if (!RENDERER_SETTINGS_ALLOWED_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }
    if (key === "locale") {
      const parsed = localeSchema.safeParse(input[key]);
      if (parsed.success) result.locale = parsed.data;
      else warnings.push({ code: "invalid_value", path: fullPath });
      continue;
    }
    const sectionVal = input[key];
    if (!isPlainRecord(sectionVal)) {
      warnings.push({ code: "invalid_value", path: fullPath });
      continue;
    }
    const cleaned = sanitizePlainJsonValue(sectionVal, fullPath, warnings) as Record<
      string,
      unknown
    >;
    if (key === "player" && portable && "outputDevice" in cleaned) {
      delete cleaned.outputDevice;
    }
    if (Object.keys(cleaned).length > 0) {
      result[key] = cleaned;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * 清洗渲染端 theme store 持久化对象
 * @param input - 原始 theme 数据
 * @param portable - 是否为便携模式
 * @param warnings - 告警收集数组
 * @returns 清洗后的 theme 对象或 undefined
 */
const sanitizeRendererTheme = (
  input: unknown,
  portable: boolean,
  warnings: ConfigBackupWarning[],
): ConfigBackupThemeState | undefined => {
  if (input === undefined) return undefined;
  if (!isPlainRecord(input)) {
    warnings.push({ code: "invalid_value", path: "renderer.theme" });
    return undefined;
  }
  const result: ConfigBackupThemeState = {};
  for (const key of Object.keys(input)) {
    const fullPath = `renderer.theme.${key}`;
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }
    const value = input[key];
    switch (key) {
      case "mode": {
        const parsed = themeModeSchema.safeParse(value);
        if (parsed.success) result.mode = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "source": {
        const parsed = themeSourceSchema.safeParse(value);
        if (parsed.success) result.source = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "customColor": {
        const parsed = hexColorSchema.safeParse(value);
        if (parsed.success) result.customColor = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "globalTint": {
        if (typeof value === "boolean") result.globalTint = value;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "appearanceStyle": {
        const parsed = appearanceStyleSchema.safeParse(value);
        if (parsed.success) result.appearanceStyle = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "imageBackground": {
        if (!isPlainRecord(value)) {
          warnings.push({ code: "invalid_value", path: fullPath });
          break;
        }
        const imgBg: ConfigBackupImageBackground = {};
        for (const imgKey of Object.keys(value)) {
          const imgPath = `${fullPath}.${imgKey}`;
          if (FORBIDDEN_OBJECT_KEYS.has(imgKey)) {
            warnings.push({ code: "unknown_key", path: imgPath });
            continue;
          }
          const imgVal = value[imgKey];
          if (imgKey === "src") {
            if (portable) {
              imgBg.src = "";
            } else if (typeof imgVal === "string") {
              imgBg.src = imgVal;
            } else {
              warnings.push({ code: "invalid_value", path: imgPath });
            }
          } else if (imgKey === "blur") {
            if (typeof imgVal === "number" && Number.isFinite(imgVal) && imgVal >= 0) {
              imgBg.blur = imgVal;
            } else {
              warnings.push({ code: "invalid_value", path: imgPath });
            }
          } else if (imgKey === "dim") {
            if (
              typeof imgVal === "number" &&
              Number.isFinite(imgVal) &&
              imgVal >= 0 &&
              imgVal <= 1
            ) {
              imgBg.dim = imgVal;
            } else {
              warnings.push({ code: "invalid_value", path: imgPath });
            }
          } else if (imgKey === "scale") {
            if (typeof imgVal === "number" && Number.isFinite(imgVal) && imgVal >= 1) {
              imgBg.scale = imgVal;
            } else {
              warnings.push({ code: "invalid_value", path: imgPath });
            }
          } else {
            warnings.push({ code: "unknown_key", path: imgPath });
          }
        }
        if (Object.keys(imgBg).length > 0) result.imageBackground = imgBg;
        break;
      }
      case "imageBackgroundColor": {
        if (portable) {
          result.imageBackgroundColor = null;
        } else if (value === null || (typeof value === "string" && HEX_COLOR_RE.test(value))) {
          result.imageBackgroundColor = value;
        } else {
          warnings.push({ code: "invalid_value", path: fullPath });
        }
        break;
      }
      default:
        warnings.push({ code: "unknown_key", path: fullPath });
        break;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * 清洗渲染端 status store 中的界面偏好白名单字段
 * @param input - 原始 status 数据
 * @param warnings - 告警收集数组
 * @returns 清洗后的界面偏好对象或 undefined
 */
const sanitizeRendererStatus = (
  input: unknown,
  warnings: ConfigBackupWarning[],
): ConfigBackupStatusPreferences | undefined => {
  if (input === undefined) return undefined;
  if (!isPlainRecord(input)) {
    warnings.push({ code: "invalid_value", path: "renderer.status" });
    return undefined;
  }
  const result: ConfigBackupStatusPreferences = {};
  for (const key of Object.keys(input)) {
    const fullPath = `renderer.status.${key}`;
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: fullPath });
      continue;
    }
    const value = input[key];
    switch (key) {
      case "repeatMode": {
        const parsed = repeatModeSchema.safeParse(value);
        if (parsed.success) result.repeatMode = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "shuffleMode": {
        const parsed = shuffleModeSchema.safeParse(value);
        if (parsed.success) result.shuffleMode = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "searchPlatform": {
        const parsed = platformSchema.safeParse(value);
        if (parsed.success) result.searchPlatform = parsed.data;
        else warnings.push({ code: "invalid_value", path: fullPath });
        break;
      }
      case "sortPreferences": {
        if (!isPlainRecord(value)) {
          warnings.push({ code: "invalid_value", path: fullPath });
          break;
        }
        const sortPrefs: Record<string, ConfigBackupSortPreference> = {};
        for (const sortKey of Object.keys(value)) {
          const sortPath = `${fullPath}.${sortKey}`;
          if (FORBIDDEN_OBJECT_KEYS.has(sortKey) || !sortKeySet.has(sortKey)) {
            warnings.push({ code: "unknown_key", path: sortPath });
            continue;
          }
          const parsed = sortPreferenceSchema.safeParse(value[sortKey]);
          if (parsed.success) {
            sortPrefs[sortKey] = parsed.data;
          } else {
            warnings.push({ code: "invalid_value", path: sortPath });
          }
        }
        result.sortPreferences = sortPrefs;
        break;
      }
      default:
        warnings.push({ code: "unknown_key", path: fullPath });
        break;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

/**
 * 从原始 status 持久化状态中提取允许导出的界面偏好字段
 * @param statusRaw - localStorage 中读取的 status 对象
 * @returns 仅包含白名单字段的界面偏好对象
 */
export const pickStatusUiPreferences = (
  statusRaw: unknown,
): ConfigBackupStatusPreferences | undefined => {
  if (!isPlainRecord(statusRaw)) return undefined;
  const picked: Record<string, unknown> = {};
  for (const key of STATUS_UI_PREF_KEYS) {
    if (key in statusRaw) picked[key] = statusRaw[key];
  }
  return sanitizeRendererStatus(picked, []);
};

/**
 * 构建安全、可移植的 v2 配置备份载荷
 * 始终剥离 `mcp.accessKey` 与登录/搜索历史数据
 * @param input - 导出入参
 * @returns v2 备份载荷
 */
export const createConfigBackup = (input: CreateConfigBackupInput): ConfigBackupPayloadV2 => {
  const portable = input.portable ?? true;
  const includeTheme = input.includeTheme ?? true;
  const includeUiPrefs = input.includeUiPrefs ?? true;

  const { data: sanitizedMain } = sanitizeMainConfig(input.main, {
    portable,
    allowLegacyAlphaChannel: false,
  });

  const renderer: ConfigBackupRendererPayload = {};
  if (input.renderer?.settings !== undefined) {
    const cleanSettings = sanitizeRendererSettings(input.renderer.settings, portable, []);
    if (cleanSettings) renderer.settings = cleanSettings;
  }
  if (includeTheme && input.renderer?.theme !== undefined) {
    const cleanTheme = sanitizeRendererTheme(input.renderer.theme, portable, []);
    if (cleanTheme) renderer.theme = cleanTheme;
  }
  if (includeUiPrefs && input.renderer?.status !== undefined) {
    const cleanStatus = pickStatusUiPreferences(input.renderer.status);
    if (cleanStatus) renderer.status = cleanStatus;
  }

  return {
    type: CONFIG_BACKUP_TYPE,
    schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
    appVersion: input.appVersion,
    exportedAt: input.exportedAt ?? Date.now(),
    portable,
    main: sanitizedMain,
    renderer,
  };
};

const ENVELOPE_KNOWN_KEYS = new Set([
  "type",
  "schemaVersion",
  "appVersion",
  "exportedAt",
  "portable",
  "main",
  "renderer",
]);

/**
 * 校验并解析导入的备份文件，兼容 v1 与 v2 格式
 * @param raw - JSON.parse 后的原始对象
 * @returns 校验结果，成功时返回清洗后的载荷与预览元数据
 */
export const parseConfigBackup = (raw: unknown): ParseConfigBackupResult => {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "invalid_root" };
  }
  if (raw.type !== CONFIG_BACKUP_TYPE) {
    return { ok: false, error: "invalid_type" };
  }

  let schemaVersion: 1 | 2;
  if (raw.schemaVersion === undefined || raw.schemaVersion === 1) {
    schemaVersion = 1;
  } else if (raw.schemaVersion === 2) {
    schemaVersion = 2;
  } else {
    return { ok: false, error: "unsupported_schema_version" };
  }

  if (!isPlainRecord(raw.main)) {
    return { ok: false, error: "invalid_main" };
  }

  let appVersion = "unknown";
  if (raw.appVersion !== undefined) {
    if (typeof raw.appVersion !== "string" || raw.appVersion.trim() === "") {
      return { ok: false, error: "invalid_app_version" };
    }
    appVersion = raw.appVersion;
  } else if (schemaVersion === 2) {
    return { ok: false, error: "invalid_app_version" };
  }

  let exportedAt: number | null = null;
  if (raw.exportedAt !== undefined) {
    if (
      typeof raw.exportedAt !== "number" ||
      !Number.isFinite(raw.exportedAt) ||
      raw.exportedAt < 0
    ) {
      return { ok: false, error: "invalid_exported_at" };
    }
    exportedAt = raw.exportedAt;
  } else if (schemaVersion === 2) {
    return { ok: false, error: "invalid_exported_at" };
  }

  let portable = false;
  if (schemaVersion === 2) {
    if (typeof raw.portable !== "boolean") {
      return { ok: false, error: "invalid_portable" };
    }
    portable = raw.portable;
  }

  if (raw.renderer !== undefined && !isPlainRecord(raw.renderer)) {
    return { ok: false, error: "invalid_renderer" };
  }

  const warnings: ConfigBackupWarning[] = [];
  for (const key of Object.keys(raw)) {
    if (!ENVELOPE_KNOWN_KEYS.has(key)) {
      warnings.push({ code: "unknown_key", path: key });
    }
  }

  const mainResult = sanitizeMainConfig(raw.main, {
    portable,
    pathPrefix: "main",
  });
  warnings.push(...mainResult.warnings);

  const renderer: ConfigBackupRendererPayload = {};
  if (isPlainRecord(raw.renderer)) {
    for (const key of Object.keys(raw.renderer)) {
      if (FORBIDDEN_OBJECT_KEYS.has(key)) {
        warnings.push({ code: "unknown_key", path: `renderer.${key}` });
        continue;
      }
      if (EXCLUDED_RENDERER_SECTIONS.has(key)) {
        warnings.push({ code: "excluded_section", path: `renderer.${key}` });
        continue;
      }
      if (key === "settings") {
        const clean = sanitizeRendererSettings(raw.renderer.settings, portable, warnings);
        if (clean) renderer.settings = clean;
      } else if (key === "theme") {
        const clean = sanitizeRendererTheme(raw.renderer.theme, portable, warnings);
        if (clean) renderer.theme = clean;
      } else if (key === "status") {
        const clean = sanitizeRendererStatus(raw.renderer.status, warnings);
        if (clean) renderer.status = clean;
      } else {
        warnings.push({ code: "unknown_key", path: `renderer.${key}` });
      }
    }
  }

  const sections: ConfigBackupSection[] = ["main"];
  if (renderer.settings) sections.push("settings");
  if (renderer.theme) sections.push("theme");
  if (renderer.status) sections.push("status");

  return {
    ok: true,
    data: {
      type: CONFIG_BACKUP_TYPE,
      schemaVersion,
      appVersion,
      exportedAt,
      portable,
      main: mainResult.data,
      renderer,
    },
    preview: {
      schemaVersion,
      appVersion,
      exportedAt,
      portable,
      sections,
      warnings,
    },
  };
};

/**
 * 合并待恢复的渲染端 settings 状态，便携模式下保留本机音频输出设备
 * @param currentRaw - 当前 localStorage 中已有的 settings 对象
 * @param importedSettings - 清洗后的待导入 settings 对象
 * @param portable - 是否为便携备份
 * @returns 可直接写回 localStorage 的 settings 对象
 */
export const mergeRestoredSettingsState = (
  currentRaw: unknown,
  importedSettings: Record<string, unknown>,
  portable: boolean,
): Record<string, unknown> => {
  const next = structuredClone(importedSettings);
  if (portable && isPlainRecord(currentRaw) && isPlainRecord(currentRaw.player)) {
    if ("outputDevice" in currentRaw.player) {
      const nextPlayer = isPlainRecord(next.player) ? next.player : {};
      nextPlayer.outputDevice = currentRaw.player.outputDevice;
      next.player = nextPlayer;
    }
  }
  return next;
};

/**
 * 将备份中的界面偏好合并到本机 status 状态，保留播放队列索引与音量等运行态
 * @param currentRaw - 当前 localStorage 中已有的 status 对象
 * @param importedStatus - 清洗后的界面偏好
 * @returns 合并后的 status 对象
 */
export const mergeRestoredStatusState = (
  currentRaw: unknown,
  importedStatus: ConfigBackupStatusPreferences,
): Record<string, unknown> => {
  const base = isPlainRecord(currentRaw) ? structuredClone(currentRaw) : {};
  for (const key of STATUS_UI_PREF_KEYS) {
    const val = importedStatus[key];
    if (val !== undefined) {
      base[key] = structuredClone(val);
    }
  }
  return base;
};
