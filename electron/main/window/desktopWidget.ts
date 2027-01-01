import { BrowserWindow, Menu, screen, type MenuItemConstructorOptions } from "electron";
import { join } from "path";
import { is } from "@electron-toolkit/utils";
import { createWindow } from "./create";
import { focusMainWindow, getMainWindow } from "./main";
import {
  clampWidgetPosition,
  clampWidgetSizeToWorkArea,
  computeDefaultWidgetPosition,
  getDesktopWidgetPresetSize,
  resizeWidgetBoundsAnchored,
  snapWidgetPositionToWorkArea,
} from "./desktopWidgetBounds";
import { setTrayDesktopWidget } from "@main/services/tray";
import { store } from "@main/store";
import { broadcast } from "@main/utils/broadcast";
import { isWin } from "@main/utils/config";
import { t } from "@main/utils/i18n";
import { isAppQuitting } from "@main/utils/lifecycle";
import { nativeLog } from "@main/utils/logger";
import { loadNativeModule } from "@main/utils/nativeLoader";
import type {
  DesktopWidgetPinMode,
  DesktopWidgetPreset,
  DesktopWidgetTheme,
} from "@shared/types/settings";

type DesktopWidgetNative = typeof import("@splayer/desktop-widget");

let desktopWidgetWindow: BrowserWindow | null = null;
let nativeModule: DesktopWidgetNative | null | undefined;
let pinnedHwndPtr: number | null = null;
let screenListenersBound = false;

/**
 * 权威尺寸缓存
 * 所有 setBounds 写宽高均以此为准，避免 Windows 高 DPI 下 DIP 与物理像素换算造成尺寸漂移
 */
const cachedSize = { width: 340, height: 160 };

/** 懒加载桌面小组件贴靠桌面层原生模块（仅 Windows） */
const loadDesktopWidgetNative = (): DesktopWidgetNative | null => {
  if (!isWin) return null;
  if (nativeModule !== undefined) return nativeModule;
  nativeModule = loadNativeModule<DesktopWidgetNative>("desktop-widget.node", "desktop-widget");
  return nativeModule;
};

/**
 * 提取窗口原生 HWND 指针数值
 * @param win - 目标窗口
 * @returns HWND 指针数值，提取失败返回 null
 */
const getHwndPtr = (win: BrowserWindow): number | null => {
  if (!isWin) return null;
  try {
    const big = win.getNativeWindowHandle().readBigUInt64LE(0);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    return Number(big);
  } catch {
    return null;
  }
};

/** 若当前已启用桌面层贴靠，则解除子类并恢复扩展样式 */
const releaseDesktopPin = (): void => {
  if (pinnedHwndPtr === null) return;
  const ptr = pinnedHwndPtr;
  pinnedHwndPtr = null;
  try {
    loadDesktopWidgetNative()?.unpinWindowFromDesktop(ptr);
  } catch (error) {
    nativeLog.warn("解除桌面小组件桌面层贴靠失败", error);
  }
};

/** 获取当前小组件窗口所在显示器 */
const getWidgetDisplay = (win: BrowserWindow): Electron.Display => {
  const b = win.getBounds();
  return screen.getDisplayNearestPoint({
    x: b.x + Math.round(cachedSize.width / 2),
    y: b.y + Math.round(cachedSize.height / 2),
  });
};

/** 保存当前窗口坐标到配置存储 */
const saveWindowPosition = (x: number, y: number): void => {
  store.set("windowStates.desktopWidget", {
    ...store.get("windowStates.desktopWidget"),
    x: Math.round(x),
    y: Math.round(y),
  });
};

/** 显示器分辨率或数量变化时，重新将窗口约束到有效工作区内 */
const handleDisplayChange = (): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;
  const display = getWidgetDisplay(win);
  const config = store.get("desktopWidget");
  const size = clampWidgetSizeToWorkArea(
    getDesktopWidgetPresetSize(config.preset),
    display.workArea,
  );
  cachedSize.width = size.width;
  cachedSize.height = size.height;
  const current = win.getBounds();
  const clamped = clampWidgetPosition({ x: current.x, y: current.y }, cachedSize, display.workArea);
  if (
    clamped.x !== current.x ||
    clamped.y !== current.y ||
    current.width !== cachedSize.width ||
    current.height !== cachedSize.height
  ) {
    win.setBounds({
      x: clamped.x,
      y: clamped.y,
      width: cachedSize.width,
      height: cachedSize.height,
    });
    saveWindowPosition(clamped.x, clamped.y);
  }
};

/** 绑定显示器变化监听 */
const bindScreenListeners = (): void => {
  if (screenListenersBound) return;
  screenListenersBound = true;
  screen.on("display-metrics-changed", handleDisplayChange);
  screen.on("display-removed", handleDisplayChange);
};

/** 解绑显示器变化监听 */
const unbindScreenListeners = (): void => {
  if (!screenListenersBound) return;
  screenListenersBound = false;
  screen.off("display-metrics-changed", handleDisplayChange);
  screen.off("display-removed", handleDisplayChange);
};

/**
 * 应用窗口层级模式（置顶 / 常规 / 贴靠桌面层）
 * @param pinMode - 目标层级模式
 */
export const applyDesktopWidgetPinMode = (pinMode: DesktopWidgetPinMode): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;

  if (pinMode !== "desktop") {
    releaseDesktopPin();
  }

  if (pinMode === "alwaysOnTop") {
    win.setAlwaysOnTop(true, "screen-saver");
    return;
  }

  win.setAlwaysOnTop(false);
  if (pinMode === "desktop" && isWin) {
    const ptr = getHwndPtr(win);
    const mod = loadDesktopWidgetNative();
    if (ptr !== null && mod) {
      try {
        if (mod.pinWindowToDesktop(ptr)) {
          pinnedHwndPtr = ptr;
        }
      } catch (error) {
        nativeLog.warn("启用桌面小组件桌面层贴靠失败", error);
      }
    }
  }
};

/**
 * 应用小组件锁定状态
 * @param locked - 是否锁定位置
 */
export const applyDesktopWidgetLock = (locked: boolean): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;
  win.setMovable(!locked);
};

/**
 * 切换小组件尺寸预设并按靠近的屏幕边角锚定调整窗口大小
 * @param preset - 目标尺寸预设
 */
export const applyDesktopWidgetPreset = (preset: DesktopWidgetPreset): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;
  const display = getWidgetDisplay(win);
  const current = win.getBounds();
  const nextBounds = resizeWidgetBoundsAnchored(
    { x: current.x, y: current.y, width: cachedSize.width, height: cachedSize.height },
    getDesktopWidgetPresetSize(preset),
    display.workArea,
  );
  cachedSize.width = nextBounds.width;
  cachedSize.height = nextBounds.height;
  win.setBounds(nextBounds);
  saveWindowPosition(nextBounds.x, nextBounds.y);
};

/**
 * 拖拽移动小组件窗口，尺寸始终使用权威 cachedSize 写回
 * @param x - 目标左上角横坐标
 * @param y - 目标左上角纵坐标
 */
export const moveDesktopWidgetWindow = (x: number, y: number): void => {
  const win = getDesktopWidgetWindow();
  if (!win || store.get("desktopWidget").locked) return;
  const tx = Math.round(x);
  const ty = Math.round(y);
  const display = screen.getDisplayNearestPoint({
    x: tx + Math.round(cachedSize.width / 2),
    y: ty + Math.round(cachedSize.height / 2),
  });
  const clamped = clampWidgetPosition({ x: tx, y: ty }, cachedSize, display.workArea);
  win.setBounds({
    x: clamped.x,
    y: clamped.y,
    width: cachedSize.width,
    height: cachedSize.height,
  });
};

/** 拖拽结束后执行边缘磁吸对齐并持久化坐标 */
export const saveDesktopWidgetState = (): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;
  const current = win.getBounds();
  const display = getWidgetDisplay(win);
  const config = store.get("desktopWidget");
  const nextPos = snapWidgetPositionToWorkArea(
    { x: current.x, y: current.y },
    cachedSize,
    display.workArea,
    config.magneticSnap,
  );
  win.setBounds({
    x: nextPos.x,
    y: nextPos.y,
    width: cachedSize.width,
    height: cachedSize.height,
  });
  saveWindowPosition(nextPos.x, nextPos.y);
};

/** 写入单个小组件配置项并同步副作用与全窗口广播 */
const updateWidgetConfig = (
  key: "preset" | "theme" | "pinMode" | "locked" | "magneticSnap",
  value: DesktopWidgetPreset | DesktopWidgetTheme | DesktopWidgetPinMode | boolean,
): void => {
  store.set(`desktopWidget.${key}`, value);
  if (key === "preset") applyDesktopWidgetPreset(value as DesktopWidgetPreset);
  else if (key === "pinMode") applyDesktopWidgetPinMode(value as DesktopWidgetPinMode);
  else if (key === "locked") applyDesktopWidgetLock(value as boolean);
  broadcast("desktopWidget:configChange", store.get("desktopWidget"));
};

/** 弹出桌面小组件原生右键菜单 */
export const showDesktopWidgetContextMenu = (): void => {
  const win = getDesktopWidgetWindow();
  if (!win) return;
  const config = store.get("desktopWidget");
  const template: MenuItemConstructorOptions[] = [
    {
      label: t("widgetPreset"),
      submenu: [
        {
          label: t("widgetPresetCompact"),
          type: "radio",
          checked: config.preset === "compact",
          click: () => updateWidgetConfig("preset", "compact"),
        },
        {
          label: t("widgetPresetMedium"),
          type: "radio",
          checked: config.preset === "medium",
          click: () => updateWidgetConfig("preset", "medium"),
        },
        {
          label: t("widgetPresetLarge"),
          type: "radio",
          checked: config.preset === "large",
          click: () => updateWidgetConfig("preset", "large"),
        },
      ],
    },
    {
      label: t("widgetTheme"),
      submenu: [
        {
          label: t("widgetThemeDark"),
          type: "radio",
          checked: config.theme === "dark",
          click: () => updateWidgetConfig("theme", "dark"),
        },
        {
          label: t("widgetThemeLight"),
          type: "radio",
          checked: config.theme === "light",
          click: () => updateWidgetConfig("theme", "light"),
        },
        {
          label: t("widgetThemeCover"),
          type: "radio",
          checked: config.theme === "cover",
          click: () => updateWidgetConfig("theme", "cover"),
        },
      ],
    },
    {
      label: t("widgetPinMode"),
      submenu: [
        {
          label: t("widgetPinAlwaysOnTop"),
          type: "radio",
          checked: config.pinMode === "alwaysOnTop",
          click: () => updateWidgetConfig("pinMode", "alwaysOnTop"),
        },
        {
          label: t("widgetPinNormal"),
          type: "radio",
          checked: config.pinMode === "normal",
          click: () => updateWidgetConfig("pinMode", "normal"),
        },
        ...(isWin
          ? [
              {
                label: t("widgetPinDesktop"),
                type: "radio" as const,
                checked: config.pinMode === "desktop",
                click: () => updateWidgetConfig("pinMode", "desktop"),
              },
            ]
          : []),
      ],
    },
    { type: "separator" },
    {
      label: t("widgetLockPosition"),
      type: "checkbox",
      checked: config.locked,
      click: () => updateWidgetConfig("locked", !config.locked),
    },
    {
      label: t("widgetMagneticSnap"),
      type: "checkbox",
      checked: config.magneticSnap,
      click: () => updateWidgetConfig("magneticSnap", !config.magneticSnap),
    },
    { type: "separator" },
    {
      label: t("widgetOpenMainWindow"),
      click: () => focusMainWindow(),
    },
    {
      label: t("widgetSettings"),
      click: () => {
        focusMainWindow();
        getMainWindow()?.webContents.send("system:openSettings", {
          category: "externalLyric",
        });
      },
    },
    {
      label: t("widgetHide"),
      click: () => closeDesktopWidgetWindow(),
    },
  ];
  Menu.buildFromTemplate(template).popup({ window: win });
};

/**
 * 创建桌面小组件窗口，若窗口已存在则显示并置前
 * @returns 桌面小组件窗口实例
 */
export const createDesktopWidgetWindow = (): BrowserWindow => {
  if (desktopWidgetWindow && !desktopWidgetWindow.isDestroyed()) {
    desktopWidgetWindow.show();
    if (store.get("desktopWidget").pinMode !== "desktop") {
      desktopWidgetWindow.focus();
    }
    return desktopWidgetWindow;
  }

  const config = store.get("desktopWidget");
  const saved = store.get("windowStates.desktopWidget");
  const baseSize = getDesktopWidgetPresetSize(config.preset);
  const targetDisplay =
    saved.x !== null && saved.y !== null
      ? screen.getDisplayNearestPoint({
          x: saved.x + Math.round(baseSize.width / 2),
          y: saved.y + Math.round(baseSize.height / 2),
        })
      : screen.getPrimaryDisplay();

  const initialSize = clampWidgetSizeToWorkArea(baseSize, targetDisplay.workArea);
  cachedSize.width = initialSize.width;
  cachedSize.height = initialSize.height;

  const initialPos =
    saved.x !== null && saved.y !== null
      ? clampWidgetPosition({ x: saved.x, y: saved.y }, cachedSize, targetDisplay.workArea)
      : computeDefaultWidgetPosition(cachedSize, targetDisplay.workArea);

  desktopWidgetWindow = createWindow({
    width: cachedSize.width,
    height: cachedSize.height,
    x: initialPos.x,
    y: initialPos.y,
    minWidth: 1,
    minHeight: 1,
    title: "SPlayer-Nexts - Desktop Widget",
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: !config.locked,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    roundedCorners: false,
    alwaysOnTop: config.pinMode === "alwaysOnTop",
    skipTaskbar: true,
    backgroundColor: "#00000000",
    webPreferences: {
      disableDialogs: true,
      zoomFactor: 1.0,
    },
  });

  if (is.dev && process.env["ELECTRON_RENDERER_URL"]) {
    desktopWidgetWindow.loadURL(
      `${process.env["ELECTRON_RENDERER_URL"]}/windows/desktop-widget/index.html`,
    );
  } else {
    desktopWidgetWindow.loadFile(join(__dirname, "../renderer/windows/desktop-widget/index.html"));
  }

  desktopWidgetWindow.webContents.on("did-finish-load", () => {
    desktopWidgetWindow?.webContents.setZoomFactor(1.0);
  });

  desktopWidgetWindow.once("ready-to-show", () => {
    const win = getDesktopWidgetWindow();
    if (!win) return;
    const latestConfig = store.get("desktopWidget");
    if (latestConfig.pinMode === "desktop") {
      win.showInactive();
    } else {
      win.show();
    }
    applyDesktopWidgetPinMode(latestConfig.pinMode);
    bindScreenListeners();
  });

  setTrayDesktopWidget(true);
  broadcast("desktopWidget:visibilityChange", true);
  store.set("windowStates.desktopWidget.visible", true);

  desktopWidgetWindow.on("closed", () => {
    unbindScreenListeners();
    releaseDesktopPin();
    desktopWidgetWindow = null;
    setTrayDesktopWidget(false);
    broadcast("desktopWidget:visibilityChange", false);
    if (!isAppQuitting()) {
      store.set("windowStates.desktopWidget.visible", false);
    }
  });

  return desktopWidgetWindow;
};

/** 关闭桌面小组件窗口 */
export const closeDesktopWidgetWindow = (): void => {
  if (desktopWidgetWindow && !desktopWidgetWindow.isDestroyed()) {
    desktopWidgetWindow.close();
  }
};

/**
 * 切换桌面小组件窗口开关
 * @returns 切换后是否处于打开状态
 */
export const toggleDesktopWidgetWindow = (): boolean => {
  if (desktopWidgetWindow && !desktopWidgetWindow.isDestroyed()) {
    closeDesktopWidgetWindow();
    return false;
  }
  createDesktopWidgetWindow();
  return true;
};

/**
 * 获取当前桌面小组件窗口实例
 * @returns 窗口实例，未打开或已销毁返回 null
 */
export const getDesktopWidgetWindow = (): BrowserWindow | null => {
  if (desktopWidgetWindow && !desktopWidgetWindow.isDestroyed()) return desktopWidgetWindow;
  return null;
};
