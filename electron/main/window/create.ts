import { BrowserWindow, BrowserWindowConstructorOptions, nativeTheme } from "electron";
import { join } from "path";
import icon from "../../../public/icons/favicon.png?asset";
import { BASE_MIN_HEIGHT, BASE_MIN_WIDTH, DEFAULT_MAIN_HEIGHT, DEFAULT_MAIN_WIDTH } from "./bounds";

/**
 * 获取默认窗口配置
 * @returns 包含基础尺寸与安全默认项的窗口配置
 */
const getDefaultOptions = (): BrowserWindowConstructorOptions => ({
  width: DEFAULT_MAIN_WIDTH,
  height: DEFAULT_MAIN_HEIGHT,
  minWidth: BASE_MIN_WIDTH,
  minHeight: BASE_MIN_HEIGHT,
  autoHideMenuBar: true,
  show: false,
  backgroundColor: nativeTheme.shouldUseDarkColors ? "#101014" : "#f6f6f6",
  icon,
  webPreferences: {
    preload: join(__dirname, "../preload/index.mjs"),
    sandbox: false,
    // 关闭 WebGL
    webgl: false,
    // 关闭拼写检查
    spellcheck: false,
    // 禁用 Web SQL
    enableWebSQL: false,
    // 开启后台节流
    backgroundThrottling: true,
    // 窗口缩放互不影响
    zoomMode: "isolated",
    // V8 编译代码缓存
    v8CacheOptions: "code",
  },
});

/**
 * 通用窗口创建方法，仅负责合并配置并创建 BrowserWindow 实例
 * @param options - 覆盖默认配置的参数
 */
export const createWindow = (options: BrowserWindowConstructorOptions = {}): BrowserWindow => {
  const defaultOptions = getDefaultOptions();

  return new BrowserWindow({
    ...defaultOptions,
    ...options,
    webPreferences: {
      ...defaultOptions.webPreferences,
      ...options.webPreferences,
    },
  });
};
