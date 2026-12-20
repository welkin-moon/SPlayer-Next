import type { LocaleCode } from "@shared/types/settings";

interface MainMessages {
  prev: string;
  play: string;
  pause: string;
  next: string;
  addToLiked: string;
  removeFromLiked: string;
  shuffle: string;
  sequential: string;
  repeatList: string;
  repeatOne: string;
  openDesktopLyric: string;
  closeDesktopLyric: string;
  lockDesktopLyric: string;
  unlockDesktopLyric: string;
  openDynamicIsland: string;
  closeDynamicIsland: string;
  openTaskbarLyric: string;
  closeTaskbarLyric: string;
  openDesktopWidget: string;
  closeDesktopWidget: string;
  widgetPreset: string;
  widgetPresetCompact: string;
  widgetPresetMedium: string;
  widgetPresetLarge: string;
  widgetTheme: string;
  widgetThemeDark: string;
  widgetThemeLight: string;
  widgetThemeCover: string;
  widgetPinMode: string;
  widgetPinAlwaysOnTop: string;
  widgetPinNormal: string;
  widgetPinDesktop: string;
  widgetLockPosition: string;
  widgetMagneticSnap: string;
  widgetOpenMainWindow: string;
  widgetSettings: string;
  widgetHide: string;
  loginNetease: string;
  quit: string;
}

const messages: Record<LocaleCode, MainMessages> = {
  "zh-CN": {
    prev: "上一曲",
    play: "播放",
    pause: "暂停",
    next: "下一曲",
    addToLiked: "添加到我喜欢",
    removeFromLiked: "从我喜欢中移除",
    shuffle: "随机播放",
    sequential: "顺序播放",
    repeatList: "列表循环",
    repeatOne: "单曲循环",
    openDesktopLyric: "开启桌面歌词",
    closeDesktopLyric: "关闭桌面歌词",
    lockDesktopLyric: "锁定桌面歌词",
    unlockDesktopLyric: "解锁桌面歌词",
    openDynamicIsland: "开启灵动岛",
    closeDynamicIsland: "关闭灵动岛",
    openTaskbarLyric: "开启任务栏歌词",
    closeTaskbarLyric: "关闭任务栏歌词",
    openDesktopWidget: "开启桌面小组件",
    closeDesktopWidget: "关闭桌面小组件",
    widgetPreset: "小组件尺寸",
    widgetPresetCompact: "紧凑条",
    widgetPresetMedium: "标准卡片",
    widgetPresetLarge: "大卡片",
    widgetTheme: "外观主题",
    widgetThemeDark: "深色毛玻璃",
    widgetThemeLight: "浅色毛玻璃",
    widgetThemeCover: "封面色调",
    widgetPinMode: "窗口层级",
    widgetPinAlwaysOnTop: "始终置顶",
    widgetPinNormal: "常规层级",
    widgetPinDesktop: "贴靠桌面",
    widgetLockPosition: "锁定位置",
    widgetMagneticSnap: "边缘磁吸",
    widgetOpenMainWindow: "打开主窗口",
    widgetSettings: "小组件设置",
    widgetHide: "隐藏小组件",
    loginNetease: "登录 NCM",
    quit: "退出",
  },
  "en-US": {
    prev: "Previous",
    play: "Play",
    pause: "Pause",
    next: "Next",
    addToLiked: "Add to Liked",
    removeFromLiked: "Remove from Liked",
    shuffle: "Shuffle",
    sequential: "Sequential",
    repeatList: "Repeat All",
    repeatOne: "Repeat One",
    openDesktopLyric: "Open Desktop Lyric",
    closeDesktopLyric: "Close Desktop Lyric",
    lockDesktopLyric: "Lock Desktop Lyric",
    unlockDesktopLyric: "Unlock Desktop Lyric",
    openDynamicIsland: "Open Dynamic Island",
    closeDynamicIsland: "Close Dynamic Island",
    openTaskbarLyric: "Open Taskbar Lyric",
    closeTaskbarLyric: "Close Taskbar Lyric",
    openDesktopWidget: "Open Desktop Widget",
    closeDesktopWidget: "Close Desktop Widget",
    widgetPreset: "Widget Size",
    widgetPresetCompact: "Compact",
    widgetPresetMedium: "Medium",
    widgetPresetLarge: "Large",
    widgetTheme: "Theme",
    widgetThemeDark: "Dark Glass",
    widgetThemeLight: "Light Glass",
    widgetThemeCover: "Cover Tint",
    widgetPinMode: "Window Layer",
    widgetPinAlwaysOnTop: "Always on Top",
    widgetPinNormal: "Normal",
    widgetPinDesktop: "Pin to Desktop",
    widgetLockPosition: "Lock Position",
    widgetMagneticSnap: "Magnetic Edge Snap",
    widgetOpenMainWindow: "Open Main Window",
    widgetSettings: "Widget Settings",
    widgetHide: "Hide Widget",
    loginNetease: "Log in to NCM",
    quit: "Quit",
  },
};

let currentLocale: LocaleCode = "zh-CN";

/** 获取翻译文本 */
export const t = (key: keyof MainMessages): string => messages[currentLocale][key];

/** 切换语言，返回是否发生变化 */
export const setLocale = (locale: LocaleCode): boolean => {
  if (currentLocale === locale) return false;
  currentLocale = locale;
  return true;
};

/** 获取当前语言 */
export const getLocale = (): LocaleCode => currentLocale;
