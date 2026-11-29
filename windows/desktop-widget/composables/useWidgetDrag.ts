/**
 * 桌面小组件自定义拖拽逻辑
 * 以 clientX/Y 记录指针相对窗口偏移，拖拽期间通过主进程 move 写回位置，
 * 避免 Windows 高 DPI 下渲染端坐标换算引起尺寸漂移
 * @param isLocked - 返回当前是否已锁定位置
 * @returns 绑定到根节点的 pointerdown 事件处理器
 */
export const useWidgetDrag = (
  isLocked: () => boolean,
): {
  onRootPointerDown: (event: PointerEvent) => void;
} => {
  let dragging = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;
  let dragPointerId = -1;
  let dragTarget: HTMLElement | null = null;
  let rafId: number | null = null;
  let pendingX = 0;
  let pendingY = 0;

  /** 将待发送坐标通过 rAF 节流下发到主进程 */
  const flushMove = (): void => {
    rafId = null;
    window.api.desktopWidget.move(pendingX, pendingY);
  };

  /** 指针移动时更新目标坐标 */
  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return;
    pendingX = Math.round(event.screenX - dragOffsetX);
    pendingY = Math.round(event.screenY - dragOffsetY);
    if (rafId === null) {
      rafId = requestAnimationFrame(flushMove);
    }
  };

  /** 清理拖拽监听并通知主进程磁吸落盘 */
  const finishDrag = (commit: boolean): void => {
    if (!dragging) return;
    dragging = false;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (dragTarget && dragPointerId !== -1) {
      try {
        dragTarget.releasePointerCapture(dragPointerId);
      } catch {}
    }
    dragTarget?.removeEventListener("pointermove", onPointerMove);
    dragTarget?.removeEventListener("pointerup", onPointerUp);
    dragTarget?.removeEventListener("pointercancel", onPointerUp);
    dragTarget = null;
    dragPointerId = -1;
    if (commit) {
      window.api.desktopWidget.saveState();
    }
  };

  const onPointerUp = (): void => {
    finishDrag(true);
  };

  const onRootPointerDown = (event: PointerEvent): void => {
    if (isLocked() || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (!target || target.closest(".widget-interactive")) return;

    dragging = true;
    dragOffsetX = event.clientX;
    dragOffsetY = event.clientY;
    dragPointerId = event.pointerId;
    dragTarget = target;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {}
    target.addEventListener("pointermove", onPointerMove);
    target.addEventListener("pointerup", onPointerUp);
    target.addEventListener("pointercancel", onPointerUp);
    event.preventDefault();
  };

  onBeforeUnmount(() => {
    finishDrag(false);
  });

  return { onRootPointerDown };
};
