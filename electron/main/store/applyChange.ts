import { store } from "@main/store";
import { systemLog } from "@main/utils/logger";
import {
  enable as enableMedia,
  disable as disableMedia,
  reloadDiscordConfig,
  setVolume as setMediaVolume,
} from "@main/services/media";
import { reloadConfig as reloadLastfmConfig } from "@main/services/lastfm";
import {
  setFadeDuration,
  setNormalizationEnabled,
  setEqualizerEnabled,
  setEqualizerBands,
  setPreampGain,
  setExclusiveMode,
  setVolume,
  syncEngineProxy,
} from "@main/services/engine";
import { applyGlobalFetchProxy, applySessionsProxy } from "@main/utils/proxy";
import {
  setTaskbarProgress,
  applyMainWindowZoom,
  applyDesktopLyricLock,
  applyDesktopLyricAlwaysOnTop,
  applyDynamicIslandAlwaysOnTop,
  applyDynamicIslandSnapCentered,
  applyDynamicIslandNotchFusion,
  applyDynamicIslandNonOcclusive,
  applyTaskbarLyricLayout,
  applyDesktopWidgetLock,
  applyDesktopWidgetPinMode,
  applyDesktopWidgetPreset,
} from "@main/window";
import type {
  DesktopWidgetPinMode,
  DesktopWidgetPreset,
  EqualizerSettings,
} from "@shared/types/settings";
import { clampWidgetOpacity } from "@main/window/desktopWidgetBounds";
import { broadcast } from "@main/utils/broadcast";
import { isWin } from "@main/utils/config";
import { startServer, stopServer } from "@main/server";
import { startMcpServer, stopMcpServer } from "@main/services/mcp/http";
import { setOrpheusProtocolRegistered } from "@main/services/orpheus";
import { setTaskbarThumbnailEnabled } from "@main/services/thumbnail";
import { syncUpdateChannel } from "@main/services/updater";
import { refreshPowerBlocker } from "@main/utils/powerBlocker";
import { pruneLocalLyricRepos } from "@main/services/localLyricRepo";
import { cancelKugouQrLogin } from "@main/apis/kugou/modules/login_qr";
import { syncVocalSettings } from "@main/ipc/vocalBalance";

/**
 * 应用配置写入后的主进程副作用
 * @param keyPath - 配置路径
 * @param value - 新值
 * @param previousEqualizer - 整组均衡器保存前的配置
 */
export const applyConfigChange = (
  keyPath: string,
  value: unknown,
  previousEqualizer?: EqualizerSettings,
): void => {
  switch (keyPath) {
    case "system":
    case "system.vocalSeparationEnabled":
    case "system.keepVocalBalanceOnTrackChange":
      syncVocalSettings();
      break;
    case "localLyric":
    case "localLyric.repoDirs":
    case "localLyric.enableLocalLyricOverride":
      pruneLocalLyricRepos();
      break;
    case "player.keepScreenAwake":
      refreshPowerBlocker();
      break;
    case "player.fadeEnabled":
    case "player.fadeDuration": {
      const { fadeEnabled, fadeDuration } = store.get("player");
      setFadeDuration(fadeEnabled ? fadeDuration : 0);
      break;
    }
    case "player.volume":
      setVolume(value as number);
      setMediaVolume(value as number);
      break;
    case "update.channel":
      syncUpdateChannel();
      break;
    case "system.kugouLoginVersion":
      cancelKugouQrLogin();
      break;
    case "media.systemMediaControls":
      value ? enableMedia() : disableMedia();
      break;
    case "media.discord.enabled":
    case "media.discord.showWhenPaused":
    case "media.discord.displayMode":
      reloadDiscordConfig();
      break;
    case "lastfm.enabled":
    case "lastfm.scrobble":
    case "lastfm.nowPlaying":
    case "lastfm.loveSync":
      reloadLastfmConfig();
      break;
    case "player.loudnessNormalization":
      setNormalizationEnabled(value as boolean);
      break;
    case "player.equalizer": {
      const { enabled, bands, preamp } = store.get("player.equalizer");
      if (bands.some((gain, index) => gain !== previousEqualizer?.bands[index])) {
        setEqualizerBands(bands);
      }
      if (preamp !== previousEqualizer?.preamp) setPreampGain(preamp);
      if (enabled !== previousEqualizer?.enabled) setEqualizerEnabled(enabled);
      break;
    }
    case "player.equalizer.enabled":
      setEqualizerEnabled(value as boolean);
      break;
    case "player.equalizer.bands":
      setEqualizerBands(value as number[]);
      break;
    case "player.equalizer.preamp":
      setPreampGain(value as number);
      break;
    case "player.audioOutputMode":
      // 独占模式仅 Windows 引擎支持；切模式后重建输出立即生效
      if (isWin) {
        setExclusiveMode(value === "exclusive");
      }
      break;
    case "system.taskbarProgress":
      if (!value) setTaskbarProgress(-1);
      break;
    case "system.taskbarThumbnailCover":
      setTaskbarThumbnailEnabled(value as boolean);
      break;
    case "system.registerOrpheusProtocol":
      setOrpheusProtocolRegistered(value as boolean);
      break;
    case "externalApi.enabled":
      void (value ? startServer() : stopServer());
      break;
    case "mcp.enabled":
      void (value ? startMcpServer() : stopMcpServer());
      break;
    case "system.uiZoom":
      applyMainWindowZoom();
      break;
    case "desktopLyric.locked":
      applyDesktopLyricLock(value as boolean);
      break;
    case "desktopLyric.alwaysOnTop":
      applyDesktopLyricAlwaysOnTop(value as boolean);
      break;
    case "dynamicIsland.alwaysOnTop":
      applyDynamicIslandAlwaysOnTop(value as boolean);
      break;
    case "dynamicIsland.snapCentered":
      applyDynamicIslandSnapCentered(value as boolean);
      break;
    case "dynamicIsland.notchFusion":
      applyDynamicIslandNotchFusion(value as boolean);
      break;
    case "dynamicIsland.nonOcclusive":
      applyDynamicIslandNonOcclusive(value as boolean);
      break;
    case "taskbarLyric.position":
    case "taskbarLyric.autoMaxWidth":
    case "taskbarLyric.autoAdjustOccupiedSpace":
    case "taskbarLyric.maxWidth":
    case "taskbarLyric.leftMargin":
    case "taskbarLyric.rightMargin":
      if (isWin) applyTaskbarLyricLayout();
      break;
    case "desktopWidget.preset":
      applyDesktopWidgetPreset(value as DesktopWidgetPreset);
      break;
    case "desktopWidget.pinMode":
      applyDesktopWidgetPinMode(value as DesktopWidgetPinMode);
      break;
    case "desktopWidget.locked":
      applyDesktopWidgetLock(value as boolean);
      break;
    case "desktopWidget.opacity": {
      const clamped = clampWidgetOpacity(Number(value));
      if (clamped !== value) store.set("desktopWidget.opacity", clamped);
      break;
    }
  }
  if (keyPath.startsWith("system.networkProxy")) {
    syncEngineProxy();
    applyGlobalFetchProxy().catch((err) => systemLog.warn("[proxy] apply fetch proxy failed", err));
    applySessionsProxy().catch((err) => systemLog.warn("[proxy] apply sessions proxy failed", err));
  }
  // 桌面歌词配置变更广播到所有窗口
  if (keyPath.startsWith("desktopLyric.")) {
    broadcast("desktopLyric:configChange", store.get("desktopLyric"));
  }
  // 灵动岛配置变更广播到所有窗口
  if (keyPath.startsWith("dynamicIsland.")) {
    broadcast("dynamicIsland:configChange", store.get("dynamicIsland"));
  }
  // 任务栏歌词配置变更广播到所有窗口（仅 Windows）
  if (isWin && keyPath.startsWith("taskbarLyric.")) {
    broadcast("taskbarLyric:configChange", store.get("taskbarLyric"));
  }
  // 桌面小组件配置变更广播到所有窗口
  if (keyPath.startsWith("desktopWidget.")) {
    broadcast("desktopWidget:configChange", store.get("desktopWidget"));
  }
};

/**
 * 写入配置项、应用主进程副作用并向窗口广播变更
 * @param keyPath - 配置路径
 * @param value - 新值
 */
export const setConfigValue = (keyPath: string, value: unknown): void => {
  const previousEqualizer =
    keyPath === "player.equalizer" ? store.get("player.equalizer") : undefined;
  store.setAndFlush(keyPath, value);
  try {
    applyConfigChange(keyPath, value, previousEqualizer);
  } catch (error) {
    systemLog.error(`[config] 应用已保存的配置失败: ${keyPath}`, error);
  }
  broadcast("config:changed", { keyPath, value });
};
