import { describe, expect, it } from "vitest";
import {
  BASE_MIN_HEIGHT,
  BASE_MIN_WIDTH,
  DEFAULT_MAIN_HEIGHT,
  DEFAULT_MAIN_WIDTH,
  clampBoundsToWorkArea,
  computeAdaptiveMinSize,
  isBoundsOutOfWorkArea,
  normalizeZoomFactor,
  type WindowRect,
} from "./bounds";

describe("normalizeZoomFactor", () => {
  it("将缩放系数限制在 0.5 到 2.0 之间并兜底异常值", () => {
    expect(normalizeZoomFactor(0.2)).toBe(0.5);
    expect(normalizeZoomFactor(0.8)).toBe(0.8);
    expect(normalizeZoomFactor(1)).toBe(1);
    expect(normalizeZoomFactor(2.5)).toBe(2);
    expect(normalizeZoomFactor(Number.NaN)).toBe(1);
    expect(normalizeZoomFactor(Number.POSITIVE_INFINITY)).toBe(1);
  });
});

describe("computeAdaptiveMinSize", () => {
  it("1080p 常见缩放档位下最小尺寸始终不超过工作区 90%", () => {
    const cases: Array<{
      name: string;
      workArea: WindowRect;
      expected: { width: number; height: number };
    }> = [
      {
        name: "1080p@125%",
        workArea: { x: 0, y: 0, width: 1536, height: 824 },
        expected: { width: 640, height: 480 },
      },
      {
        name: "1080p@150%",
        workArea: { x: 0, y: 0, width: 1280, height: 672 },
        expected: { width: 640, height: 480 },
      },
      {
        name: "1080p@175%",
        workArea: { x: 0, y: 0, width: 1097, height: 577 },
        expected: { width: 640, height: 480 },
      },
      {
        name: "1080p@200%",
        workArea: { x: 0, y: 0, width: 960, height: 500 },
        expected: { width: 640, height: 450 },
      },
    ];

    for (const item of cases) {
      const minSize = computeAdaptiveMinSize(item.workArea);
      expect(minSize, item.name).toEqual(item.expected);
      expect(minSize.width, item.name).toBeLessThanOrEqual(Math.floor(item.workArea.width * 0.9));
      expect(minSize.height, item.name).toBeLessThanOrEqual(Math.floor(item.workArea.height * 0.9));
    }
  });

  it("1600x2560@250% 竖屏高缩放下宽度严格限制在工作区 90% 以内", () => {
    const workArea: WindowRect = { x: 0, y: 0, width: 640, height: 984 };
    const minSize = computeAdaptiveMinSize(workArea);
    expect(minSize).toEqual({ width: 576, height: 480 });
    expect(minSize.width).toBeLessThanOrEqual(Math.floor(workArea.width * 0.9));
    expect(minSize.height).toBeLessThanOrEqual(Math.floor(workArea.height * 0.9));
  });

  it("随 uiZoom 温和调整并在小工作区下仍受 90% 上限约束", () => {
    const largeWorkArea = { width: 1920, height: 1040 };
    expect(computeAdaptiveMinSize(largeWorkArea, { uiZoom: 0.8 })).toEqual({
      width: Math.round(BASE_MIN_WIDTH * 0.9),
      height: Math.round(BASE_MIN_HEIGHT * 0.9),
    });
    expect(computeAdaptiveMinSize(largeWorkArea, { uiZoom: 1.5 })).toEqual({
      width: Math.round(BASE_MIN_WIDTH * 1.25),
      height: Math.round(BASE_MIN_HEIGHT * 1.25),
    });

    // 1080p@175% 下叠加 150% 界面缩放，高度仍被严格压在 577 * 0.9 = 519
    const tightWorkArea = { width: 1097, height: 577 };
    expect(computeAdaptiveMinSize(tightWorkArea, { uiZoom: 1.5 })).toEqual({
      width: 800,
      height: 519,
    });
  });
});

describe("isBoundsOutOfWorkArea 与 clampBoundsToWorkArea", () => {
  it("完全位于工作区内的有效窗口矩形保持原样不漂移", () => {
    const workArea: WindowRect = { x: 0, y: 0, width: 1920, height: 1040 };
    const validBounds: WindowRect = { x: 120, y: 80, width: 1600, height: 900 };
    const minSize = computeAdaptiveMinSize(workArea);

    expect(isBoundsOutOfWorkArea(validBounds, workArea)).toBe(false);
    expect(clampBoundsToWorkArea(validBounds, workArea, minSize)).toEqual(validBounds);
  });

  it("高缩放下裁剪默认 1280x800 尺寸并居中到工作区，避免底部被任务栏遮挡", () => {
    const workArea150: WindowRect = { x: 0, y: 0, width: 1280, height: 672 };
    const min150 = computeAdaptiveMinSize(workArea150);
    expect(
      clampBoundsToWorkArea(
        { width: DEFAULT_MAIN_WIDTH, height: DEFAULT_MAIN_HEIGHT },
        workArea150,
        min150,
      ),
    ).toEqual({ x: 0, y: 0, width: 1280, height: 672 });

    const workArea200: WindowRect = { x: 0, y: 40, width: 960, height: 500 };
    const min200 = computeAdaptiveMinSize(workArea200);
    expect(
      clampBoundsToWorkArea(
        { width: DEFAULT_MAIN_WIDTH, height: DEFAULT_MAIN_HEIGHT },
        workArea200,
        min200,
      ),
    ).toEqual({ x: 0, y: 40, width: 960, height: 500 });
  });

  it("多屏 100% 拖至 175% 显示器时将越界窗口完整收拢进目标工作区", () => {
    const secondaryWorkArea: WindowRect = { x: 1920, y: 0, width: 1097, height: 577 };
    const draggedFromPrimary: WindowRect = { x: 2000, y: 60, width: 1280, height: 800 };
    const minSize = computeAdaptiveMinSize(secondaryWorkArea);

    expect(isBoundsOutOfWorkArea(draggedFromPrimary, secondaryWorkArea)).toBe(true);

    const clamped = clampBoundsToWorkArea(draggedFromPrimary, secondaryWorkArea, minSize);
    expect(clamped).toEqual({ x: 1920, y: 0, width: 1097, height: 577 });
    expect(isBoundsOutOfWorkArea(clamped, secondaryWorkArea)).toBe(false);
  });

  it("1600x2560@250% 竖屏下压缩超宽窗口并限制右边界不越界", () => {
    const workArea: WindowRect = { x: 0, y: 0, width: 640, height: 984 };
    const oversized: WindowRect = { x: 200, y: 120, width: 900, height: 600 };
    const minSize = computeAdaptiveMinSize(workArea);

    expect(isBoundsOutOfWorkArea(oversized, workArea)).toBe(true);
    expect(clampBoundsToWorkArea(oversized, workArea, minSize)).toEqual({
      x: 0,
      y: 120,
      width: 640,
      height: 600,
    });
  });

  it("目标矩形小于自适应最小尺寸时按最小尺寸兜底且不超出工作区", () => {
    const workArea: WindowRect = { x: 64, y: 0, width: 1472, height: 824 };
    const minSize = computeAdaptiveMinSize(workArea);
    const tiny: WindowRect = { x: 10, y: -20, width: 300, height: 200 };

    expect(isBoundsOutOfWorkArea(tiny, workArea)).toBe(true);
    expect(clampBoundsToWorkArea(tiny, workArea, minSize)).toEqual({
      x: 64,
      y: 0,
      width: 640,
      height: 480,
    });
  });
});
