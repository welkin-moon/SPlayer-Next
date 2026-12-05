import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseBackgroundUrl, backgroundExtension } from "@shared/utils/background";
import BackgroundMedia from "./BackgroundMedia.vue";

const { visibility, motion } = vi.hoisted(() => ({
  visibility: { value: "visible" },
  motion: { value: "no-preference" },
}));

vi.mock("@vueuse/core", () => ({
  useDocumentVisibility: () => visibility,
  usePreferredReducedMotion: () => motion,
}));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

const base = "cache://backgrounds/0123456789abcdef";

afterEach(() => vi.unstubAllGlobals());

describe("本地背景", () => {
  it("识别格式并拒绝任意地址、恶意路径及查询参数", () => {
    expect(backgroundExtension("北京.MOV")).toBe("mov");
    expect(backgroundExtension("art.mp4.exe")).toBeUndefined();
    expect(parseBackgroundUrl(base + ".png")?.kind).toBe("image");
    expect(parseBackgroundUrl(base + ".htm")?.kind).toBe("html");
    expect(parseBackgroundUrl(base + ".mov")?.kind).toBe("video");
    expect(parseBackgroundUrl(base + ".mp4")?.kind).toBe("video");
    for (const value of [
      "file:///C:/private.html",
      base + ".mp4?key=x",
      base + ".html\n",
      "cache://backgrounds/%2e%2e/config/settings.json",
      "cache://backgrounds/../sample.html",
    ]) {
      expect(parseBackgroundUrl(value)).toBeNull();
    }
  });

  it("预览 HTML 时保留静态样式并移除脚本、导航和外部资源", async () => {
    const read = vi
      .fn()
      .mockResolvedValue(
        '<style>.foo{color:red}</style><meta http-equiv="refresh" content="0;url=https://example.com">' +
          '<link rel="stylesheet" href="https://example.com"><script>window.parent.location = "/"</script>' +
          '<iframe src="file:///secret"></iframe><img src="https://example.com" onerror="alert(1)">' +
          '<a href="https://example.com">link</a><div class="foo">背景</div>',
      );
    vi.stubGlobal("api", { theme: { readBackgroundHtml: read } });
    const wrapper = mount(BackgroundMedia, { props: { src: base + ".html", preview: true } });
    await flushPromises();
    const frame = wrapper.get("iframe");
    expect(frame.attributes("sandbox")).toBe("");
    expect(frame.attributes("tabindex")).toBe("-1");
    const doc = frame.attributes("srcdoc");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain(".foo{color:red}");
    expect(doc).toContain('<div class="foo">背景</div>');
    expect(doc).not.toMatch(/<script|<iframe|onerror|<link|<a |http-equiv="refresh"|example\.com/);
    wrapper.unmount();
  });

  it("使用静音内联循环并在卸载时释放视频，同时报告 MOV 解码失败", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const load = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    const wrapper = mount(BackgroundMedia, { props: { src: base + ".mp4" } });
    await flushPromises();
    const element = wrapper.get("video").element;
    expect(element.muted && element.loop && element.hasAttribute("playsinline")).toBe(true);
    expect(play).toHaveBeenCalledOnce();
    wrapper.unmount();
    expect(pause).toHaveBeenCalled();
    expect(load).toHaveBeenCalledOnce();
    expect(element.hasAttribute("src")).toBe(false);

    const failed = mount(BackgroundMedia, { props: { src: base + ".mov", preview: true } });
    await failed.get("video").trigger("error");
    expect(failed.emitted("failed")).toEqual([["video"]]);
    expect(failed.find("video").exists()).toBe(false);
    failed.unmount();
  });

  it("报告磁盘上已不存在的 HTML 背景", async () => {
    vi.stubGlobal("api", { theme: { readBackgroundHtml: vi.fn().mockResolvedValue(null) } });
    const wrapper = mount(BackgroundMedia, { props: { src: base + ".html" } });
    await flushPromises();
    expect(wrapper.emitted("failed")).toEqual([["file"]]);
    expect(wrapper.find("iframe").exists()).toBe(false);
    wrapper.unmount();
  });
});
