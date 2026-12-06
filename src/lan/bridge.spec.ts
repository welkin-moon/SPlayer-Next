import { describe, expect, it } from "vitest";
import { installLanBridge } from "./bridge";

describe("LAN browser bridge compatibility", () => {
  it("provides inert desktop widget and window listeners needed by the shared settings store", async () => {
    installLanBridge();
    const { desktopWidget, window: controls } = window.api;
    const unsubscribe = desktopWidget.onConfigChange(() => {});
    expect(typeof unsubscribe).toBe("function");
    expect(unsubscribe()).toBeUndefined();
    const stop = controls.onDesktopWidgetVisibilityChange(() => {});
    expect(typeof stop).toBe("function");
    expect(stop()).toBeUndefined();
    await expect(controls.isDesktopWidgetOpen()).resolves.toBe(false);
    await expect(controls.isDesktopLyricOpen()).resolves.toBe(false);
  });
});
