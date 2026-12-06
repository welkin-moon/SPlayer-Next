import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { flushPromises } from "@vue/test-utils";

const mocks = vi.hoisted(() => ({
  main: null as any,
  screen: null as any,
  primaryDisplay: {
    id: 1,
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  },
  matchedDisplay: null as any,
  order: [] as string[],
  settings: {} as Record<string, unknown>,
  createWindow: vi.fn(),
}));

vi.mock("electron", () => ({
  shell: { openExternal: vi.fn() },
  screen: {
    getPrimaryDisplay: () => mocks.primaryDisplay,
    getDisplayMatching: () => mocks.matchedDisplay ?? mocks.primaryDisplay,
    on: (event: string, listener: (...args: any[]) => void) => mocks.screen.on(event, listener),
    off: (event: string, listener: (...args: any[]) => void) => mocks.screen.off(event, listener),
  },
}));
vi.mock("@electron-toolkit/utils", () => ({ is: { dev: false } }));
vi.mock("./create", () => ({ createWindow: mocks.createWindow }));
vi.mock("@main/utils/logger", () => ({ coreLog: { error: vi.fn() } }));
vi.mock("@main/utils/powerBlocker", () => ({
  setMainWindowVisible: vi.fn(),
  setPlayerExpanded: vi.fn(),
}));
vi.mock("@main/services/thumbar", () => ({ initThumbar: vi.fn() }));
vi.mock("@main/services/thumbnail", () => ({ enableTaskbarThumbnail: vi.fn() }));
vi.mock("@main/services/tray", () => ({ initTray: vi.fn() }));
vi.mock("@main/store", () => ({
  store: {
    get: (key: string) => mocks.settings[key],
    set: vi.fn(),
  },
}));
vi.mock("@main/utils/protocol", () => ({
  MAIN_PARTITION: "persist:main",
}));
vi.mock("@main/utils/lifecycle", () => ({ isAppQuitting: () => false }));
vi.mock("@main/utils/broadcast", () => ({ broadcast: vi.fn() }));

beforeEach(() => {
  vi.resetModules();
  mocks.order = [];
  mocks.screen = new EventEmitter();
  mocks.primaryDisplay = {
    id: 1,
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  };
  mocks.matchedDisplay = null;
  mocks.settings = { "system.onboardingCompleted": true, "system.agreedAgreementVersion": 100 };
  mocks.main = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), {
      setWindowOpenHandler: vi.fn(),
      setZoomFactor: vi.fn(),
      getZoomFactor: () => 1,
    }),
    loadFile: vi.fn().mockResolvedValue(undefined),
    isDestroyed: () => false,
    isMinimized: () => false,
    isMaximized: () => false,
    isFullScreen: () => false,
    isVisible: () => true,
    getBounds: vi.fn(() => ({ x: 320, y: 120, width: 1280, height: 800 })),
    getNormalBounds: vi.fn(() => ({ x: 320, y: 120, width: 1280, height: 800 })),
    setBounds: vi.fn(),
    setMinimumSize: vi.fn(),
    show: vi.fn(() => {
      mocks.order.push("main-show");
      mocks.main.emit("show");
    }),
    focus: vi.fn(),
  });
  mocks.createWindow.mockClear();
  mocks.createWindow.mockImplementation(() => mocks.main);
});

describe("主窗口启动交接", () => {
  it("创建时设置缩放，导航重置后等首次绘制完成再校正", async () => {
    mocks.settings["system.uiZoom"] = 125;
    const service = await import("./main");
    service.createMainWindow();
    expect(mocks.main.loadFile).toHaveBeenCalledWith(expect.any(String), { hash: "/" });
    expect(mocks.createWindow).toHaveBeenCalledWith(
      expect.objectContaining({ webPreferences: expect.objectContaining({ zoomFactor: 1.25 }) }),
    );
    mocks.main.webContents.emit("did-finish-load");
    expect(mocks.main.webContents.setZoomFactor).not.toHaveBeenCalled();
    mocks.main.emit("ready-to-show");
    await service.showReadyMainWindow();
    expect(mocks.main.webContents.setZoomFactor).toHaveBeenCalledWith(1.25);
  });

  it("加载层就绪通知先到时等待窗口首次绘制", async () => {
    const service = await import("./main");
    service.createMainWindow();
    const shown = service.showReadyMainWindow();
    await flushPromises();
    expect(mocks.main.show).not.toHaveBeenCalled();
    mocks.main.emit("ready-to-show");
    await shown;
    expect(mocks.order).toEqual(["main-show"]);
  });

  it("窗口首次绘制不会代替加载层的就绪通知", async () => {
    const service = await import("./main");
    service.createMainWindow();
    mocks.main.emit("ready-to-show");
    await flushPromises();
    service.focusMainWindow();
    expect(mocks.main.show).not.toHaveBeenCalled();
    await service.showReadyMainWindow();
    expect(mocks.order).toEqual(["main-show"]);
  });

  it("启用窗口状态持久化并以旧版几何作为迁移默认值", async () => {
    mocks.settings["windowStates.main"] = {
      width: 1600,
      height: 900,
      x: 120,
      y: 80,
      maximized: false,
    };
    const service = await import("./main");
    service.createMainWindow();
    expect(mocks.createWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "main-window",
        windowStatePersistence: true,
        width: 1600,
        height: 900,
        x: 120,
        y: 80,
      }),
    );
  });

  it("关闭记忆窗口状态时不启用持久化也不使用旧版几何", async () => {
    mocks.settings["system.rememberWindowState"] = false;
    mocks.settings["windowStates.main"] = {
      width: 1600,
      height: 900,
      x: 120,
      y: 80,
      maximized: false,
    };
    const service = await import("./main");
    service.createMainWindow();
    const options = mocks.createWindow.mock.calls.at(-1)?.[0];
    expect(options).not.toHaveProperty("name");
    expect(options).not.toHaveProperty("windowStatePersistence");
    expect(options).toEqual(expect.objectContaining({ width: 1280, height: 800 }));
  });

  it("重复就绪通知只交接一次，交接后允许托盘重新显示窗口", async () => {
    const service = await import("./main");
    service.createMainWindow();
    mocks.main.emit("ready-to-show");
    await Promise.all([service.showReadyMainWindow(), service.showReadyMainWindow()]);
    expect(mocks.order).toEqual(["main-show"]);
    service.focusMainWindow();
    expect(mocks.main.show).toHaveBeenCalledTimes(2);
    expect(mocks.main.focus).toHaveBeenCalledOnce();
  });

  it("等待首次绘制期间窗口销毁时不会显示窗口", async () => {
    const service = await import("./main");
    service.createMainWindow();
    const shown = service.showReadyMainWindow();
    mocks.main.isDestroyed = () => true;
    mocks.main.emit("ready-to-show");
    await expect(shown).rejects.toThrow("主窗口已关闭");
    expect(mocks.main.show).not.toHaveBeenCalled();
  });
});

it("macOS 全屏隐藏等待退出全屏事件，避免留下黑色空间", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    const service = await import("./main");
    mocks.main.isFullScreen = () => true;
    mocks.main.setFullScreen = vi.fn();
    mocks.main.hide = vi.fn();
    service.createMainWindow();
    service.hideMainWindow();
    expect(mocks.main.setFullScreen).toHaveBeenCalledWith(false);
    expect(mocks.main.hide).not.toHaveBeenCalled();
    mocks.main.emit("leave-full-screen");
    expect(mocks.main.hide).toHaveBeenCalledOnce();
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

describe("高 DPI 与多屏自适应窗口边界", () => {
  it("高缩放主屏创建时裁剪初始尺寸与最小尺寸到工作区内", async () => {
    mocks.primaryDisplay = {
      id: 1,
      workArea: { x: 0, y: 0, width: 960, height: 500 },
    };
    const service = await import("./main");
    service.createMainWindow();

    expect(mocks.createWindow).toHaveBeenCalledWith(
      expect.objectContaining({
        width: 960,
        height: 500,
        minWidth: 640,
        minHeight: 450,
        x: 0,
        y: 0,
      }),
    );
  });

  it("persisted-state-restored 仅在窗口越界且非最大化/全屏时回拉矩形", async () => {
    mocks.primaryDisplay = {
      id: 1,
      workArea: { x: 0, y: 0, width: 1097, height: 577 },
    };
    mocks.main.getBounds.mockReturnValue({ x: 100, y: 80, width: 1280, height: 800 });

    const service = await import("./main");
    service.createMainWindow();
    mocks.main.emit("persisted-state-restored");

    expect(mocks.main.setMinimumSize).toHaveBeenCalledWith(640, 480);
    expect(mocks.main.setBounds).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 1097,
      height: 577,
    });

    mocks.main.setBounds.mockClear();
    mocks.main.isMaximized = () => true;
    mocks.main.emit("persisted-state-restored");
    expect(mocks.main.setBounds).not.toHaveBeenCalled();
  });

  it("跨屏移动后刷新最小尺寸并按需裁剪，同屏拖动不触发 setBounds", async () => {
    const service = await import("./main");
    service.createMainWindow();

    // 同屏拖动即使贴边也不触发 setBounds，防止 Windows DPI 漂移
    mocks.main.getBounds.mockReturnValue({ x: -20, y: 10, width: 1280, height: 800 });
    mocks.main.emit("moved");
    expect(mocks.main.setBounds).not.toHaveBeenCalled();

    // 拖动到 175% 副屏后触发刷新与越界裁剪
    mocks.matchedDisplay = {
      id: 2,
      workArea: { x: 1920, y: 0, width: 1097, height: 577 },
    };
    mocks.main.getBounds.mockReturnValue({ x: 2000, y: 40, width: 1280, height: 800 });
    mocks.main.emit("moved");

    expect(mocks.main.setMinimumSize).toHaveBeenCalledWith(640, 480);
    expect(mocks.main.setBounds).toHaveBeenCalledWith({
      x: 1920,
      y: 0,
      width: 1097,
      height: 577,
    });
  });

  it("监听显示器变更与移除事件并在窗口关闭后清理监听", async () => {
    const service = await import("./main");
    service.createMainWindow();

    expect(mocks.screen.listenerCount("display-metrics-changed")).toBe(1);
    expect(mocks.screen.listenerCount("display-removed")).toBe(1);

    mocks.primaryDisplay = {
      id: 1,
      workArea: { x: 0, y: 0, width: 960, height: 500 },
    };
    mocks.main.getBounds.mockReturnValue({ x: 100, y: 80, width: 1280, height: 800 });
    mocks.screen.emit("display-metrics-changed");

    expect(mocks.main.setMinimumSize).toHaveBeenCalledWith(640, 450);
    expect(mocks.main.setBounds).toHaveBeenCalledWith({
      x: 0,
      y: 0,
      width: 960,
      height: 500,
    });

    mocks.main.emit("closed");
    expect(mocks.screen.listenerCount("display-metrics-changed")).toBe(0);
    expect(mocks.screen.listenerCount("display-removed")).toBe(0);
  });

  it("applyMainWindowZoom 更新缩放系数并同步自适应最小尺寸", async () => {
    mocks.settings["system.uiZoom"] = 80;
    const service = await import("./main");
    service.createMainWindow();
    mocks.main.setMinimumSize.mockClear();

    service.applyMainWindowZoom();

    expect(mocks.main.webContents.setZoomFactor).toHaveBeenCalledWith(0.8);
    expect(mocks.main.setMinimumSize).toHaveBeenCalledWith(576, 432);
    expect(mocks.main.setBounds).not.toHaveBeenCalled();
  });
});
