import { DESKTOP_WIDGET_PRESET_SIZES } from "@shared/defaults/settings";
import type { DesktopWidgetPreset } from "@shared/types/settings";

/** 逻辑像素矩形 */
export interface WidgetRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 逻辑像素尺寸 */
export interface WidgetSize {
  width: number;
  height: number;
}

/** 首次展示时相对工作区右下角的默认留白（DIP） */
export const WIDGET_EDGE_MARGIN = 20;

/** 拖拽释放时吸附工作区边缘的阈值（DIP） */
export const WIDGET_SNAP_THRESHOLD = 18;

/** 小组件最低不透明度 */
export const WIDGET_MIN_OPACITY = 0.4;

/** 小组件最高不透明度 */
export const WIDGET_MAX_OPACITY = 1.0;

/** 小组件默认不透明度 */
export const WIDGET_DEFAULT_OPACITY = 0.92;

/**
 * 获取指定尺寸预设对应的默认宽高
 * @param preset - 小组件尺寸预设
 * @returns 逻辑像素宽高
 */
export const getDesktopWidgetPresetSize = (preset: DesktopWidgetPreset): WidgetSize => {
  const size = DESKTOP_WIDGET_PRESET_SIZES[preset] ?? DESKTOP_WIDGET_PRESET_SIZES.medium;
  return { width: size.width, height: size.height };
};

/**
 * 将不透明度限制在安全可见范围内
 * @param opacity - 输入不透明度
 * @returns 合法范围 [0.4, 1.0] 内的不透明度
 */
export const clampWidgetOpacity = (opacity: number): number => {
  if (!Number.isFinite(opacity)) return WIDGET_DEFAULT_OPACITY;
  return (
    Math.round(Math.min(WIDGET_MAX_OPACITY, Math.max(WIDGET_MIN_OPACITY, opacity)) * 100) / 100
  );
};

/**
 * 将小组件尺寸约束在显示器工作区范围内，防止极端高缩放屏溢出
 * @param size - 目标尺寸
 * @param workArea - 显示器工作区矩形
 * @returns 裁剪后的合法尺寸
 */
export const clampWidgetSizeToWorkArea = (size: WidgetSize, workArea: WidgetRect): WidgetSize => ({
  width: Math.max(1, Math.min(Math.round(size.width), Math.max(1, Math.floor(workArea.width)))),
  height: Math.max(1, Math.min(Math.round(size.height), Math.max(1, Math.floor(workArea.height)))),
});

/**
 * 将小组件左上角坐标约束在目标显示器工作区内
 * @param pos - 目标坐标
 * @param size - 小组件权威尺寸
 * @param workArea - 显示器工作区矩形
 * @returns 裁剪后的合法坐标
 */
export const clampWidgetPosition = (
  pos: { x: number; y: number },
  size: WidgetSize,
  workArea: WidgetRect,
): { x: number; y: number } => {
  const maxX = workArea.x + Math.max(0, workArea.width - size.width);
  const maxY = workArea.y + Math.max(0, workArea.height - size.height);
  return {
    x: Math.max(workArea.x, Math.min(maxX, Math.round(pos.x))),
    y: Math.max(workArea.y, Math.min(maxY, Math.round(pos.y))),
  };
};

/**
 * 根据磁吸开关将小组件吸附至最近的工作区边缘
 * @param pos - 当前坐标
 * @param size - 小组件权威尺寸
 * @param workArea - 显示器工作区矩形
 * @param enabled - 是否启用边缘磁吸
 * @param threshold - 触发磁吸的边缘距离阈值
 * @returns 处理后的坐标
 */
export const snapWidgetPositionToWorkArea = (
  pos: { x: number; y: number },
  size: WidgetSize,
  workArea: WidgetRect,
  enabled: boolean,
  threshold = WIDGET_SNAP_THRESHOLD,
): { x: number; y: number } => {
  const clamped = clampWidgetPosition(pos, size, workArea);
  if (!enabled) return clamped;

  const minX = workArea.x;
  const maxX = workArea.x + Math.max(0, workArea.width - size.width);
  const minY = workArea.y;
  const maxY = workArea.y + Math.max(0, workArea.height - size.height);

  let { x, y } = clamped;
  const distLeft = x - minX;
  const distRight = maxX - x;
  if (distLeft <= threshold && distLeft <= distRight) {
    x = minX;
  } else if (distRight <= threshold) {
    x = maxX;
  }

  const distTop = y - minY;
  const distBottom = maxY - y;
  if (distTop <= threshold && distTop <= distBottom) {
    y = minY;
  } else if (distBottom <= threshold) {
    y = maxY;
  }

  return { x, y };
};

/**
 * 计算首次创建小组件时的默认位置（工作区右下角留白处）
 * @param size - 小组件尺寸
 * @param workArea - 主显示器工作区
 * @param margin - 相对右下角的留白
 * @returns 初始左上角坐标
 */
export const computeDefaultWidgetPosition = (
  size: WidgetSize,
  workArea: WidgetRect,
  margin = WIDGET_EDGE_MARGIN,
): { x: number; y: number } =>
  clampWidgetPosition(
    {
      x: workArea.x + workArea.width - size.width - margin,
      y: workArea.y + workArea.height - size.height - margin,
    },
    size,
    workArea,
  );

/**
 * 切换尺寸预设时按靠近的屏幕边角锚定缩放，避免窗口跳出工作区
 * @param currentBounds - 切换前的窗口矩形
 * @param nextSize - 切换后的目标尺寸
 * @param workArea - 所在显示器工作区
 * @returns 锚定并裁剪后的新窗口矩形
 */
export const resizeWidgetBoundsAnchored = (
  currentBounds: WidgetRect,
  nextSize: WidgetSize,
  workArea: WidgetRect,
): WidgetRect => {
  const size = clampWidgetSizeToWorkArea(nextSize, workArea);
  const centerX = currentBounds.x + currentBounds.width / 2;
  const centerY = currentBounds.y + currentBounds.height / 2;
  const areaCenterX = workArea.x + workArea.width / 2;
  const areaCenterY = workArea.y + workArea.height / 2;

  const targetX =
    centerX >= areaCenterX ? currentBounds.x + currentBounds.width - size.width : currentBounds.x;
  const targetY =
    centerY >= areaCenterY ? currentBounds.y + currentBounds.height - size.height : currentBounds.y;

  const pos = clampWidgetPosition({ x: targetX, y: targetY }, size, workArea);
  return { x: pos.x, y: pos.y, width: size.width, height: size.height };
};
