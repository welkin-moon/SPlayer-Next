/** 主窗口默认宽度（DIP 逻辑像素） */
export const DEFAULT_MAIN_WIDTH = 1280;
/** 主窗口默认高度（DIP 逻辑像素） */
export const DEFAULT_MAIN_HEIGHT = 800;
/** 自适应最小宽度基准（DIP 逻辑像素） */
export const BASE_MIN_WIDTH = 640;
/** 自适应最小高度基准（DIP 逻辑像素） */
export const BASE_MIN_HEIGHT = 480;
/** 最小界面缩放系数 */
export const MIN_ZOOM_FACTOR = 0.5;
/** 最大界面缩放系数 */
export const MAX_ZOOM_FACTOR = 2;
/** 最小窗口尺寸占显示器可用工作区的上限比例 */
const WORK_AREA_MIN_SIZE_RATIO = 0.9;

/** 窗口或屏幕矩形区域（DIP 逻辑像素） */
export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 窗口尺寸（DIP 逻辑像素） */
export interface WindowSize {
  width: number;
  height: number;
}

/** 允许缺省坐标的窗口目标区域，未指定坐标时在工作区内居中 */
export interface PartialWindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

/** 自适应最小尺寸计算选项 */
export interface AdaptiveMinSizeOptions {
  /** 基础最小宽度（默认 640） */
  baseWidth?: number;
  /** 基础最小高度（默认 480） */
  baseHeight?: number;
  /** 界面缩放系数（0.5 ~ 2.0，默认 1） */
  uiZoom?: number;
}

/**
 * 规范化界面缩放系数到有效范围（0.5 ~ 2.0）
 * @param uiZoom - 缩放系数，非有限数值时回退为 1
 * @returns 限制在有效范围内的缩放系数
 */
export const normalizeZoomFactor = (uiZoom = 1): number => {
  if (!Number.isFinite(uiZoom)) return 1;
  return Math.max(MIN_ZOOM_FACTOR, Math.min(MAX_ZOOM_FACTOR, uiZoom));
};

/**
 * 根据显示器可用工作区和界面缩放计算自适应最小窗口尺寸
 * @param workArea - 目标显示器的可用工作区（不含任务栏与 Dock）
 * @param options - 基础最小尺寸与缩放选项
 * @returns 严格不超过工作区 90% 的最小窗口尺寸
 */
export const computeAdaptiveMinSize = (
  workArea: Pick<WindowRect, "width" | "height">,
  options: AdaptiveMinSizeOptions = {},
): WindowSize => {
  const baseWidth = options.baseWidth ?? BASE_MIN_WIDTH;
  const baseHeight = options.baseHeight ?? BASE_MIN_HEIGHT;
  const zoom = normalizeZoomFactor(options.uiZoom ?? 1);
  // 温和跟随界面缩放，避免低缩放下被过大下限卡住，也防止高缩放下下限膨胀过度
  const zoomScale = 1 + (zoom - 1) * 0.5;
  const desiredWidth = Math.round(baseWidth * zoomScale);
  const desiredHeight = Math.round(baseHeight * zoomScale);
  const maxWidth = Math.max(1, Math.floor(workArea.width * WORK_AREA_MIN_SIZE_RATIO));
  const maxHeight = Math.max(1, Math.floor(workArea.height * WORK_AREA_MIN_SIZE_RATIO));

  return {
    width: Math.max(1, Math.min(desiredWidth, maxWidth)),
    height: Math.max(1, Math.min(desiredHeight, maxHeight)),
  };
};

/**
 * 判断窗口矩形是否超出显示器可用工作区范围
 * @param bounds - 窗口当前矩形
 * @param workArea - 目标显示器可用工作区
 * @returns 任意一边越界或尺寸超出工作区时返回 true
 */
export const isBoundsOutOfWorkArea = (bounds: WindowRect, workArea: WindowRect): boolean => {
  return (
    bounds.width > workArea.width ||
    bounds.height > workArea.height ||
    bounds.x < workArea.x ||
    bounds.y < workArea.y ||
    bounds.x + bounds.width > workArea.x + workArea.width ||
    bounds.y + bounds.height > workArea.y + workArea.height
  );
};

/**
 * 将窗口矩形约束到目标显示器可用工作区内，缺省坐标时自动居中
 * @param bounds - 期望窗口位置与尺寸
 * @param workArea - 目标显示器可用工作区
 * @param minSize - 可选最小尺寸下限（超出工作区时以工作区为准）
 * @returns 完全位于可用工作区内的窗口矩形
 */
export const clampBoundsToWorkArea = (
  bounds: PartialWindowBounds,
  workArea: WindowRect,
  minSize?: WindowSize,
): WindowRect => {
  const maxWidth = Math.max(1, Math.floor(workArea.width));
  const maxHeight = Math.max(1, Math.floor(workArea.height));
  const minWidth = minSize ? Math.min(Math.max(1, Math.round(minSize.width)), maxWidth) : 1;
  const minHeight = minSize ? Math.min(Math.max(1, Math.round(minSize.height)), maxHeight) : 1;

  const width = Math.max(minWidth, Math.min(Math.round(bounds.width), maxWidth));
  const height = Math.max(minHeight, Math.min(Math.round(bounds.height), maxHeight));

  const maxX = workArea.x + maxWidth - width;
  const maxY = workArea.y + maxHeight - height;

  const x =
    typeof bounds.x === "number" && Number.isFinite(bounds.x)
      ? Math.max(workArea.x, Math.min(Math.round(bounds.x), maxX))
      : workArea.x + Math.floor((maxWidth - width) / 2);

  const y =
    typeof bounds.y === "number" && Number.isFinite(bounds.y)
      ? Math.max(workArea.y, Math.min(Math.round(bounds.y), maxY))
      : workArea.y + Math.floor((maxHeight - height) / 2);

  return { x, y, width, height };
};
