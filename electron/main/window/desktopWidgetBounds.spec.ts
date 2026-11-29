import { describe, expect, it } from "vitest";
import { DESKTOP_WIDGET_PRESET_SIZES, defaultSystemConfig } from "@shared/defaults/settings";
import { HOTKEY_ACTIONS } from "@shared/defaults/hotkeys";
import {
  WIDGET_DEFAULT_OPACITY,
  WIDGET_EDGE_MARGIN,
  WIDGET_MAX_OPACITY,
  WIDGET_MIN_OPACITY,
  WIDGET_SNAP_THRESHOLD,
  clampWidgetOpacity,
  clampWidgetPosition,
  clampWidgetSizeToWorkArea,
  computeDefaultWidgetPosition,
  getDesktopWidgetPresetSize,
  resizeWidgetBoundsAnchored,
  snapWidgetPositionToWorkArea,
} from "./desktopWidgetBounds";

const STANDARD_WORK_AREA = { x: 0, y: 0, width: 1920, height: 1040 };
const SECONDARY_WORK_AREA = { x: 1920, y: 40, width: 1280, height: 680 };

describe("桌面小组件配置默认值", () => {
  it("默认配置包含完整的桌面小组件参数与窗口状态", () => {
    expect(defaultSystemConfig.desktopWidget).toEqual({
      preset: "medium",
      theme: "dark",
      pinMode: "alwaysOnTop",
      opacity: WIDGET_DEFAULT_OPACITY,
      locked: false,
      magneticSnap: true,
      showLyric: true,
      showTranslation: false,
    });
    expect(defaultSystemConfig.windowStates.desktopWidget).toEqual({
      x: null,
      y: null,
      visible: false,
    });
  });

  it("快捷键清单注册了桌面小组件开关动作", () => {
    const action = HOTKEY_ACTIONS.find((item) => item.id === "window.toggleDesktopWidget");
    expect(action).toBeDefined();
    expect(action?.allowGlobal).toBe(true);
    expect(action?.defaultBinding.inApp).toBe("CommandOrControl+Shift+W");
  });
});

describe("桌面小组件尺寸预设与透明度裁剪", () => {
  it("三种预设均返回对应逻辑像素尺寸且返回独立副本", () => {
    const compact = getDesktopWidgetPresetSize("compact");
    const medium = getDesktopWidgetPresetSize("medium");
    const large = getDesktopWidgetPresetSize("large");

    expect(compact).toEqual(DESKTOP_WIDGET_PRESET_SIZES.compact);
    expect(medium).toEqual(DESKTOP_WIDGET_PRESET_SIZES.medium);
    expect(large).toEqual(DESKTOP_WIDGET_PRESET_SIZES.large);

    compact.width = 999;
    expect(getDesktopWidgetPresetSize("compact").width).toBe(
      DESKTOP_WIDGET_PRESET_SIZES.compact.width,
    );
  });

  it("高缩放窄屏下小组件尺寸被裁剪到工作区内", () => {
    const tinyWorkArea = { x: 0, y: 0, width: 300, height: 240 };
    expect(clampWidgetSizeToWorkArea({ width: 340, height: 320 }, tinyWorkArea)).toEqual({
      width: 300,
      height: 240,
    });
  });

  it("不透明度裁剪到安全可见区间并兜底异常值", () => {
    expect(clampWidgetOpacity(0.1)).toBe(WIDGET_MIN_OPACITY);
    expect(clampWidgetOpacity(1.5)).toBe(WIDGET_MAX_OPACITY);
    expect(clampWidgetOpacity(0.856)).toBe(0.86);
    expect(clampWidgetOpacity(Number.NaN)).toBe(WIDGET_DEFAULT_OPACITY);
    expect(clampWidgetOpacity(Number.POSITIVE_INFINITY)).toBe(WIDGET_DEFAULT_OPACITY);
  });
});

describe("桌面小组件位置约束、磁吸与预设切换锚定", () => {
  it("默认位置落在工作区右下角并保留安全留白", () => {
    const size = getDesktopWidgetPresetSize("medium");
    expect(computeDefaultWidgetPosition(size, STANDARD_WORK_AREA)).toEqual({
      x: STANDARD_WORK_AREA.width - size.width - WIDGET_EDGE_MARGIN,
      y: STANDARD_WORK_AREA.height - size.height - WIDGET_EDGE_MARGIN,
    });
  });

  it("越界坐标会被裁剪回副屏工作区范围内", () => {
    const size = getDesktopWidgetPresetSize("medium");
    expect(clampWidgetPosition({ x: 1800, y: -50 }, size, SECONDARY_WORK_AREA)).toEqual({
      x: 1920,
      y: 40,
    });
    expect(clampWidgetPosition({ x: 4000, y: 2000 }, size, SECONDARY_WORK_AREA)).toEqual({
      x: 1920 + 1280 - size.width,
      y: 40 + 680 - size.height,
    });
  });

  it("开启边缘磁吸时在阈值内自动贴齐四条工作区边缘", () => {
    const size = getDesktopWidgetPresetSize("medium");
    const maxX = STANDARD_WORK_AREA.width - size.width;
    const maxY = STANDARD_WORK_AREA.height - size.height;

    expect(
      snapWidgetPositionToWorkArea(
        { x: WIDGET_SNAP_THRESHOLD, y: WIDGET_SNAP_THRESHOLD - 4 },
        size,
        STANDARD_WORK_AREA,
        true,
      ),
    ).toEqual({ x: 0, y: 0 });

    expect(
      snapWidgetPositionToWorkArea(
        { x: maxX - WIDGET_SNAP_THRESHOLD + 2, y: maxY - 5 },
        size,
        STANDARD_WORK_AREA,
        true,
      ),
    ).toEqual({ x: maxX, y: maxY });

    expect(
      snapWidgetPositionToWorkArea(
        { x: WIDGET_SNAP_THRESHOLD + 12, y: 300 },
        size,
        STANDARD_WORK_AREA,
        true,
      ),
    ).toEqual({ x: WIDGET_SNAP_THRESHOLD + 12, y: 300 });
  });

  it("关闭边缘磁吸时仅裁剪越界不吸附边缘", () => {
    const size = getDesktopWidgetPresetSize("compact");
    expect(snapWidgetPositionToWorkArea({ x: 8, y: 10 }, size, STANDARD_WORK_AREA, false)).toEqual({
      x: 8,
      y: 10,
    });
  });

  it("右下角切换更大预设时锚定右下角向左上扩展而不溢出工作区", () => {
    const compact = getDesktopWidgetPresetSize("compact");
    const large = getDesktopWidgetPresetSize("large");
    const currentBounds = {
      x: STANDARD_WORK_AREA.width - compact.width,
      y: STANDARD_WORK_AREA.height - compact.height,
      width: compact.width,
      height: compact.height,
    };

    expect(resizeWidgetBoundsAnchored(currentBounds, large, STANDARD_WORK_AREA)).toEqual({
      x: STANDARD_WORK_AREA.width - large.width,
      y: STANDARD_WORK_AREA.height - large.height,
      width: large.width,
      height: large.height,
    });
  });

  it("左上角切换预设时保持左上角锚定不变", () => {
    const compact = getDesktopWidgetPresetSize("compact");
    const medium = getDesktopWidgetPresetSize("medium");
    const currentBounds = {
      x: 24,
      y: 32,
      width: compact.width,
      height: compact.height,
    };

    expect(resizeWidgetBoundsAnchored(currentBounds, medium, STANDARD_WORK_AREA)).toEqual({
      x: 24,
      y: 32,
      width: medium.width,
      height: medium.height,
    });
  });
});
