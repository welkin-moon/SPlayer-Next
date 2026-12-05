import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod/v4";
import { store } from "@main/store";
import { setConfigValue } from "@main/store/applyChange";
import { getPlayer } from "@main/services/engine";
import { cancelPendingReinit } from "@main/services/device";
import * as mediaService from "@main/services/media";
import * as nowPlaying from "@main/services/nowPlaying";
import { playerControl } from "@main/services/playerControl";
import { sendToMain } from "@main/utils/broadcast";
import { toMs } from "@main/utils/time";
import {
  EQUALIZER_FREQUENCIES,
  EQUALIZER_PRESETS,
  matchEqualizerPreset,
} from "@shared/constants/equalizer";
import type { RendererPlaybackSettings, RendererPlaybackSettingsPatch } from "@shared/types/music";
import type { PlayerState } from "@shared/types/player";
import type { EqualizerPreset } from "@shared/types/settings";
import { jsonContent, jsonResource, requireMainWindow } from "../helpers";

const SETTINGS_SECTION_SCHEMA = z.enum([
  "playback",
  "audio",
  "download",
  "lyric",
  "proxy",
  "cache",
]);

const EQUALIZER_PRESET_SCHEMA = z.enum([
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
]);

const QUALITY_SCHEMA = z.enum([
  "jymaster",
  "vivid",
  "sky",
  "jyeffect",
  "hi-res",
  "lossless",
  "hq",
  "sq",
  "lq",
]);

const SAFE_FILE_TEMPLATE_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !/[\\/]|\.\./.test(value), {
    message: "文件名模板不能包含路径分隔符或上级目录引用",
  });

const SAFE_PROXY_HOST_SCHEMA = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((value) => !/[\s@/:]/.test(value), {
    message: "代理主机名不能包含协议、路径、空格或认证信息",
  });

/**
 * 主进程 SystemConfig 严格写入白名单
 * 明确排除 mcp.*、externalApi.*、update.*、凭据与磁盘路径配置
 */
const MAIN_SETTINGS_ALLOWLIST: Record<string, z.ZodType> = {
  "player.autoPlay": z.boolean(),
  "player.rememberLastTrack": z.boolean(),
  "player.fadeEnabled": z.boolean(),
  "player.fadeDuration": z.number().int().min(0).max(5000),
  "player.keepScreenAwake": z.boolean(),
  "player.volume": z.number().finite().min(0).max(1),
  "player.loudnessNormalization": z.boolean(),
  "player.audioOutputMode": z.enum(["shared", "exclusive"]),
  "download.enabled": z.boolean(),
  "download.quality": QUALITY_SCHEMA,
  "download.usePlaybackForDownload": z.boolean(),
  "download.reusePlaybackCache": z.boolean(),
  "download.antiConflictMode": z.boolean(),
  "download.fileTemplate": SAFE_FILE_TEMPLATE_SCHEMA,
  "download.folderScheme": z.enum(["none", "artist", "artist-album"]),
  "download.overwritePolicy": z.enum(["rename", "overwrite", "skip"]),
  "download.embedCover": z.boolean(),
  "download.embedMeta": z.boolean(),
  "download.embedLyric": z.boolean(),
  "download.writeLrc": z.boolean(),
  "download.saveTtml": z.boolean(),
  "download.lyricFileFormat": z.enum(["lrc", "enhanced-lrc"]),
  "lyric.enableOnlineTTMLLyric": z.boolean(),
  "lyric.amllDbServer": z.string().max(300),
  "localLyric.enableLocalLyricOverride": z.boolean(),
  "desktopLyric.orientation": z.enum(["horizontal", "vertical"]),
  "desktopLyric.showTranslation": z.boolean(),
  "desktopLyric.doubleLine": z.boolean(),
  "desktopLyric.wordByWord": z.boolean(),
  "desktopLyric.alwaysOnTop": z.boolean(),
  "desktopLyric.locked": z.boolean(),
  "dynamicIsland.doubleLine": z.boolean(),
  "dynamicIsland.showTranslation": z.boolean(),
  "dynamicIsland.wordByWord": z.boolean(),
  "dynamicIsland.alwaysOnTop": z.boolean(),
  "taskbarLyric.doubleLine": z.boolean(),
  "taskbarLyric.showTranslation": z.boolean(),
  "taskbarLyric.wordByWord": z.boolean(),
  "taskbarLyric.showCover": z.boolean(),
  "system.networkProxy.protocol": z.enum(["off", "http", "https", "socks5"]),
  "system.networkProxy.host": SAFE_PROXY_HOST_SCHEMA,
  "system.networkProxy.port": z.number().int().min(1).max(65535),
  "system.ytmusicProxy.mode": z.enum(["follow", "direct", "http", "https", "socks5"]),
  "system.ytmusicProxy.host": SAFE_PROXY_HOST_SCHEMA,
  "system.ytmusicProxy.port": z.number().int().min(1).max(65535),
  "system.neteaseRealIp": z.boolean(),
  "system.neteaseScrobbleEnabled": z.boolean(),
  "system.neteaseScrobbleMode": z.enum(["legacy", "ncbl"]),
  "cache.songCache.enabled": z.boolean(),
  "cache.songCache.cacheStreaming": z.boolean(),
  "cache.songCache.sizeLimitGb": z.number().finite().min(0).max(500),
  "cache.motionCoverSizeLimitMb": z.number().int().min(50).max(5000),
};

/** 渲染端 Pinia 播放配置白名单（键名使用 player.<field> 统一风格） */
const RENDERER_SETTINGS_ALLOWLIST: Record<
  string,
  { field: keyof RendererPlaybackSettings; schema: z.ZodType }
> = {
  "player.songLevel": { field: "songLevel", schema: QUALITY_SCHEMA },
  "player.allowTrialPlay": { field: "allowTrialPlay", schema: z.boolean() },
  "player.preloadNextTrack": { field: "preloadNextTrack", schema: z.boolean() },
  "player.transitionMode": {
    field: "transitionMode",
    schema: z.enum(["none", "crossfade", "automix"]),
  },
  "player.transitionPreference": {
    field: "transitionPreference",
    schema: z.enum(["conservative", "standard", "eager"]),
  },
  "player.pauseOnDeviceSwitch": { field: "pauseOnDeviceSwitch", schema: z.boolean() },
  "player.rememberDeviceVolume": { field: "rememberDeviceVolume", schema: z.boolean() },
  "player.layout": {
    field: "layout",
    schema: z.enum(["classic", "fullCover", "fullLyric", "apple"]),
  },
};

/**
 * 脱敏代理主机字符串，剥离可能嵌入的 user:pass@ 认证段
 * @param host - 原始代理主机名
 * @returns 不含认证信息的主机名
 */
const redactProxyHost = (host: string): string => {
  const atIndex = host.lastIndexOf("@");
  return atIndex >= 0 ? host.slice(atIndex + 1) : host;
};

/**
 * 尝试读取渲染端播放配置，窗口不可用时返回 null 而不中断主进程配置读取
 * @returns 渲染端播放配置快照或 null
 */
const readRendererSettingsSafe = async (): Promise<RendererPlaybackSettings | null> => {
  try {
    return await playerControl.getRendererSettings();
  } catch {
    return null;
  }
};

/**
 * 读取指定分区或全部白名单分区配置，严格脱敏且不暴露密钥或本地路径
 * @param section - 可选配置分区名
 * @returns 对应分区或全部分区的配置快照
 */
const readSettingsSection = async (
  section?: z.infer<typeof SETTINGS_SECTION_SCHEMA>,
): Promise<Record<string, unknown>> => {
  const config = store.store;
  const readPlayback = async () => {
    const renderer = await readRendererSettingsSafe();
    return {
      autoPlay: config.player.autoPlay,
      rememberLastTrack: config.player.rememberLastTrack,
      fadeEnabled: config.player.fadeEnabled,
      fadeDuration: config.player.fadeDuration,
      keepScreenAwake: config.player.keepScreenAwake,
      rendererAvailable: renderer !== null,
      ...(renderer ?? {}),
    };
  };
  const readAudio = () => {
    const player = getPlayer();
    return {
      outputDevice: config.player.outputDevice,
      volume: config.player.volume,
      loudnessNormalization: config.player.loudnessNormalization,
      audioOutputMode: config.player.audioOutputMode,
      equalizer: config.player.equalizer,
      speed: player.getSpeed(),
      pitch: player.getPitch(),
      pitchSync: player.getPitchSync(),
    };
  };
  const readDownload = () => ({
    enabled: config.download.enabled,
    quality: config.download.quality,
    usePlaybackForDownload: config.download.usePlaybackForDownload,
    reusePlaybackCache: config.download.reusePlaybackCache,
    antiConflictMode: config.download.antiConflictMode,
    fileTemplate: config.download.fileTemplate,
    folderScheme: config.download.folderScheme,
    overwritePolicy: config.download.overwritePolicy,
    embedCover: config.download.embedCover,
    embedMeta: config.download.embedMeta,
    embedLyric: config.download.embedLyric,
    writeLrc: config.download.writeLrc,
    saveTtml: config.download.saveTtml,
    lyricFileFormat: config.download.lyricFileFormat,
  });
  const readLyric = () => ({
    enableOnlineTTMLLyric: config.lyric.enableOnlineTTMLLyric,
    amllDbServer: config.lyric.amllDbServer,
    enableLocalLyricOverride: config.localLyric.enableLocalLyricOverride,
    desktopLyric: config.desktopLyric,
    dynamicIsland: config.dynamicIsland,
    taskbarLyric: config.taskbarLyric,
  });
  const readProxy = () => ({
    networkProxy: {
      protocol: config.system.networkProxy.protocol,
      host: redactProxyHost(config.system.networkProxy.host),
      port: config.system.networkProxy.port,
    },
    ytmusicProxy: {
      mode: config.system.ytmusicProxy.mode,
      host: redactProxyHost(config.system.ytmusicProxy.host),
      port: config.system.ytmusicProxy.port,
    },
    neteaseRealIp: config.system.neteaseRealIp,
    neteaseScrobbleEnabled: config.system.neteaseScrobbleEnabled,
    neteaseScrobbleMode: config.system.neteaseScrobbleMode,
  });
  const readCache = () => ({
    songCache: config.cache.songCache,
    motionCoverSizeLimitMb: config.cache.motionCoverSizeLimitMb,
  });

  if (section === "playback") return { playback: await readPlayback() };
  if (section === "audio") return { audio: readAudio() };
  if (section === "download") return { download: readDownload() };
  if (section === "lyric") return { lyric: readLyric() };
  if (section === "proxy") return { proxy: readProxy() };
  if (section === "cache") return { cache: readCache() };

  return {
    playback: await readPlayback(),
    audio: readAudio(),
    download: readDownload(),
    lyric: readLyric(),
    proxy: readProxy(),
    cache: readCache(),
  };
};

/**
 * 原子校验并分类待更新的配置补丁，遇到任一非白名单键或非法值时直接拒绝
 * @param changes - 点号路径到目标值的映射
 * @returns 已通过校验的主进程与渲染端配置补丁
 */
const validateSettingsPatch = (
  changes: Record<string, unknown>,
): {
  mainChanges: Array<[string, unknown]>;
  rendererPatch: RendererPlaybackSettingsPatch;
  updatedKeys: string[];
} => {
  const keys = Object.keys(changes);
  if (keys.length === 0) {
    throw new Error("至少需要提供一个待修改的配置项");
  }
  const mainChanges: Array<[string, unknown]> = [];
  const rendererPatch: RendererPlaybackSettingsPatch = {};
  const forbiddenKeys: string[] = [];

  for (const key of keys) {
    if (Object.hasOwn(MAIN_SETTINGS_ALLOWLIST, key)) {
      const parsed = MAIN_SETTINGS_ALLOWLIST[key].parse(changes[key]);
      mainChanges.push([key, parsed]);
      continue;
    }
    if (Object.hasOwn(RENDERER_SETTINGS_ALLOWLIST, key)) {
      const entry = RENDERER_SETTINGS_ALLOWLIST[key];
      const parsed = entry.schema.parse(changes[key]);
      (rendererPatch as Record<string, unknown>)[entry.field] = parsed;
      continue;
    }
    forbiddenKeys.push(key);
  }

  if (forbiddenKeys.length > 0) {
    throw new Error(`禁止或不支持通过 MCP 修改以下配置项: ${forbiddenKeys.join(", ")}`);
  }

  return { mainChanges, rendererPatch, updatedKeys: keys };
};

/**
 * 注册音频设备、音效、喜欢与配置读写 MCP 工具及资源
 * @param server - MCP 服务实例
 */
export const registerSettingsTools = (server: McpServer): void => {
  server.registerTool(
    "get_audio_devices",
    {
      title: "获取音频输出设备",
      description: "列出系统全部音频输出设备、当前默认设备及应用已选设备 ID",
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    () => {
      const player = getPlayer();
      return jsonContent({
        devices: player.getOutputDevices(),
        defaultDeviceName: player.getDefaultDeviceName() ?? null,
        selectedDeviceId: player.getSelectedDeviceName() ?? null,
        configuredDeviceId: store.get("player.outputDevice"),
      });
    },
  );

  server.registerTool(
    "set_output_device",
    {
      title: "切换音频输出设备",
      description:
        "切换播放器音频输出设备。deviceId 传具体设备 ID（来自 get_audio_devices）或 null（跟随系统默认）",
      inputSchema: {
        deviceId: z.string().trim().min(1).nullable(),
        pauseBeforeSwitch: z.boolean().default(false),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ deviceId, pauseBeforeSwitch }) => {
      const player = getPlayer();
      if (deviceId !== null) {
        const devices = player.getOutputDevices();
        if (!devices.some((device) => device.id === deviceId)) {
          throw new Error(`未找到音频输出设备: ${deviceId}`);
        }
      }
      cancelPendingReinit();
      if (pauseBeforeSwitch) {
        player.pauseImmediately();
      }
      await player.setOutputDevice(deviceId ?? undefined);
      setConfigValue("player.outputDevice", deviceId);
      playerControl.syncOutputDevice(deviceId);
      return jsonContent({ ok: true, deviceId });
    },
  );

  server.registerTool(
    "set_playback_speed_pitch",
    {
      title: "调整倍速与变调",
      description:
        "调整播放速度（0.5~2.0）、音调偏移（半音 -12~12）或音调同步开关（true 为变速保音调），至少提供其中一项",
      inputSchema: {
        speed: z.number().finite().min(0.5).max(2.0).optional(),
        pitch: z.number().finite().min(-12).max(12).optional(),
        pitchSync: z.boolean().optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ speed, pitch, pitchSync }) => {
      if (speed === undefined && pitch === undefined && pitchSync === undefined) {
        throw new Error("至少需要提供 speed、pitch 或 pitchSync 之一");
      }
      const player = getPlayer();
      if (speed !== undefined) {
        player.setSpeed(speed);
        mediaService.setRate(speed);
        nowPlaying.onSpeedChange(speed);
        const status = player.getStatus();
        sendToMain("player:event", {
          type: "status",
          data: {
            state: status.state as PlayerState,
            position: toMs(status.position),
            duration: toMs(status.duration),
            volume: status.volume,
            speed: player.getSpeed(),
            isFinished: status.isFinished,
          },
        });
      }
      if (pitch !== undefined) {
        player.setPitch(pitch);
      }
      if (pitchSync !== undefined) {
        player.setPitchSync(pitchSync);
      }
      return jsonContent({
        ok: true,
        speed: player.getSpeed(),
        pitch: player.getPitch(),
        pitchSync: player.getPitchSync(),
      });
    },
  );

  server.registerTool(
    "get_equalizer",
    {
      title: "获取均衡器设置",
      description: "读取 10 频段均衡器的开关状态、预设名称、各频段增益（dB）与前级增益",
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    () => {
      const equalizer = store.get("player.equalizer");
      return jsonContent({
        ...equalizer,
        frequencies: EQUALIZER_FREQUENCIES,
      });
    },
  );

  server.registerTool(
    "set_equalizer",
    {
      title: "设置均衡器",
      description:
        "启用/关闭 10 频段均衡器，或应用预设（flat/pop/rock/classical/electronic/bass/vocal/dance/soft/custom）、自定义 10 段增益（[-15, 15] dB）与前级增益（[-12, 12] dB）",
      inputSchema: {
        enabled: z.boolean().optional(),
        preset: EQUALIZER_PRESET_SCHEMA.optional(),
        bands: z.array(z.number().finite().min(-15).max(15)).length(10).optional(),
        preamp: z.number().finite().min(-12).max(12).optional(),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    ({ enabled, preset, bands, preamp }) => {
      if (
        enabled === undefined &&
        preset === undefined &&
        bands === undefined &&
        preamp === undefined
      ) {
        throw new Error("至少需要提供 enabled、preset、bands 或 preamp 之一");
      }
      if (bands !== undefined) {
        setConfigValue("player.equalizer.bands", bands);
        const resolvedPreset: EqualizerPreset = preset ?? matchEqualizerPreset(bands);
        setConfigValue("player.equalizer.preset", resolvedPreset);
      } else if (preset !== undefined) {
        if (preset !== "custom") {
          setConfigValue("player.equalizer.bands", [...EQUALIZER_PRESETS[preset]]);
        }
        setConfigValue("player.equalizer.preset", preset);
      }
      if (preamp !== undefined) {
        setConfigValue("player.equalizer.preamp", preamp);
      }
      if (enabled !== undefined) {
        setConfigValue("player.equalizer.enabled", enabled);
      }
      return jsonContent({
        ok: true,
        equalizer: store.get("player.equalizer"),
      });
    },
  );

  server.registerTool(
    "toggle_like",
    {
      title: "切换当前歌曲喜欢状态",
      description: "收藏或取消收藏当前正在播放的歌曲（需要主窗口在线）",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    () => {
      requireMainWindow();
      const snapshot = nowPlaying.lightSnapshot();
      if (!snapshot.track) {
        throw new Error("当前没有正在播放的曲目");
      }
      playerControl.toggleLike();
      return jsonContent({
        ok: true,
        track: {
          id: snapshot.track.id,
          source: snapshot.track.source,
          title: snapshot.track.title,
        },
      });
    },
  );

  server.registerTool(
    "get_settings",
    {
      title: "读取应用配置",
      description:
        "按分区读取允许暴露的播放与应用配置（playback/audio/download/lyric/proxy/cache），缺省返回全部安全分区。严禁暴露密钥、凭据、MCP/外部 API/更新配置或本地磁盘路径",
      inputSchema: {
        section: SETTINGS_SECTION_SCHEMA.optional(),
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
    async ({ section }) => jsonContent(await readSettingsSection(section)),
  );

  server.registerTool(
    "update_settings",
    {
      title: "更新应用配置",
      description:
        "按点号路径批量更新白名单内的主进程与渲染端播放配置（如 player.autoPlay、player.fadeEnabled、player.songLevel、player.transitionMode、download.quality、cache.songCache.enabled、system.networkProxy.protocol）。任何非白名单键（如 mcp.*、externalApi.*、update.*、download.dir、cache.dir、library.scanDirs、localLyric.repoDir）都会被整批拒绝",
      inputSchema: {
        changes: z.record(z.string(), z.unknown()),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ changes }) => {
      const { mainChanges, rendererPatch, updatedKeys } = validateSettingsPatch(changes);
      const hasRendererChanges = Object.keys(rendererPatch).length > 0;
      if (hasRendererChanges) {
        // 先校验窗口可用并提交渲染端配置，避免主进程与渲染端出现半写入状态
        requireMainWindow();
        await playerControl.updateRendererSettings(rendererPatch);
      }
      for (const [keyPath, value] of mainChanges) {
        setConfigValue(keyPath, value);
      }
      return jsonContent({ ok: true, updated: updatedKeys });
    },
  );

  server.registerResource(
    "settings-playback",
    "splayer://settings/playback",
    {
      title: "SPlayer 播放与音频配置",
      description: "播放行为与音频处理相关的脱敏配置快照",
      mimeType: "application/json",
    },
    async (uri) => {
      const [playbackSection, audioSection] = await Promise.all([
        readSettingsSection("playback"),
        readSettingsSection("audio"),
      ]);
      return jsonResource(uri, { ...playbackSection, ...audioSection });
    },
  );
};
