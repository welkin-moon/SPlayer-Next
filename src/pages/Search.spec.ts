import { DOMWrapper, flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import {
  SelectContent,
  SelectIcon,
  SelectItem,
  SelectItemIndicator,
  SelectItemText,
  SelectPortal,
  SelectRoot,
  SelectTrigger,
  SelectValue,
  SelectViewport,
} from "reka-ui";
import { createMemoryHistory, createRouter, type LocationQueryRaw } from "vue-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SearchPage from "./Search.vue";
import SSelect from "@/components/ui/SSelect.vue";
import STabs from "@/components/ui/STabs.vue";
import type { PluginInfo } from "@shared/types/plugin";
import type { Track } from "@shared/types/player";

const fixtures = vi.hoisted(() => ({
  status: { searchPlatform: "qqmusic", searchAggregate: false },
  plugins: { list: [] as PluginInfo[] },
  call: vi.fn(),
  pluginSearch: vi.fn(),
}));
vi.mock("vue-i18n", () => {
  const labels: Record<string, string> = {
    "search.allSources": "All",
    "search.plugins": "Plugins",
  };
  return { useI18n: () => ({ t: (key: string) => labels[key] ?? key }) };
});
vi.mock("@/stores/status", () => ({ useStatusStore: () => fixtures.status }));
vi.mock("@/stores/plugins", () => ({ usePluginsStore: () => fixtures.plugins }));
vi.mock("@/utils/navigate", () => ({}));

const SongList = defineComponent({
  props: { items: { type: Array<Track>, required: true }, hasMore: Boolean },
  emits: ["reach-bottom"],
  template: '<ul><li v-for="item in items" :key="item.source + item.id">{{ item.title }}</li></ul>',
});

const Button = defineComponent({ template: "<button><slot /></button>" });

/**
 * 用内存路由和真实选择器挂载搜索页，仅模拟外部接口
 * @param query - 初始路由参数
 * @returns 搜索页和内存路由
 */
const mountSearch = async (query: LocationQueryRaw = {}) => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/search", name: "search", component: SearchPage }],
  });
  await router.push({ name: "search", query: { q: "歌曲", ...query } });
  vi.stubGlobal("api", {
    apis: { call: fixtures.call },
    plugins: { search: fixtures.pluginSearch },
  });
  const wrapper = mount(SearchPage, {
    attachTo: document.body,
    global: {
      plugins: [router],
      components: {
        SongList,
        SButton: Button,
        SSelect,
        STabs,
        SelectContent,
        SelectIcon,
        SelectItem,
        SelectItemIndicator,
        SelectItemText,
        SelectPortal,
        SelectRoot,
        SelectTrigger,
        SelectValue,
        SelectViewport,
      },
      stubs: {
        CoverList: true,
        IconLucideCheck: true,
        IconLucideChevronDown: true,
        IconLucideSearch: true,
        SLoading: true,
        IconLucideTriangleAlert: true,
        IconLucideRotateCw: true,
        IconLucideSearchX: true,
      },
    },
  });
  return { wrapper, router };
};

/**
 * 通过键盘打开下拉框并选择指定选项
 * @param wrapper - 搜索页实例
 * @param label - 要选择的选项文字
 * @param index - 下拉框序号
 */
const selectSource = async (
  wrapper: Awaited<ReturnType<typeof mountSearch>>["wrapper"],
  label: string,
  index = 0,
) => {
  const trigger = wrapper.findAll('[role="combobox"]')[index];
  await trigger.trigger("keydown", { key: "ArrowDown" });
  await flushPromises();
  const menuId = trigger.attributes("aria-controls");
  expect(menuId).toBeDefined();
  const menu = document.getElementById(menuId!);
  expect(menu).not.toBeNull();
  const option = Array.from(menu!.querySelectorAll('[role="option"]')).find(
    (item) => item.textContent?.trim() === label,
  );
  expect(option).toBeDefined();
  await new DOMWrapper(option!).trigger("keydown", { key: "Enter" });
  await flushPromises();
};

beforeEach(() => {
  Object.assign(fixtures.status, { searchPlatform: "qqmusic", searchAggregate: false });
  fixtures.plugins.list = [];
});

afterEach(() => {
  fixtures.call.mockReset();
  fixtures.pluginSearch.mockReset();
  vi.unstubAllGlobals();
});

describe("搜索页", () => {
  it("从单源切到全部再切到 YTM，旧的聚合响应不会覆盖新列表", async () => {
    const slow = Promise.withResolvers<unknown>();
    fixtures.call.mockImplementation(async (platform: string, _endpoint: string, params) => {
      if (platform === "netease") return slow.promise;
      if (platform === "qqmusic")
        return { ok: true, data: { total: 1, songs: [{ id: "1", name: "QQ 歌曲" }] } };
      if (platform === "kugou") return { ok: true, data: { code: 200, total: 0 } };
      const aggregate = params.limit === 20;
      const name = aggregate ? "聚合 YTM" : `单源 YTM ${params.page}`;
      return {
        ok: true,
        data: {
          code: 200,
          total: 2,
          hasMore: !aggregate && params.page === 1,
          nextContinuation: !aggregate && params.page === 1 ? "single-cursor" : undefined,
          songs: [{ id: name, name, artists: [] }],
        },
      };
    });

    const { wrapper, router } = await mountSearch({ tab: "songs" });
    try {
      await flushPromises();
      expect(wrapper.get('[role="combobox"]').text()).toBe("QM");
      expect(wrapper.get("li").text()).toBe("QQ 歌曲");

      await selectSource(wrapper, "All");
      expect(router.currentRoute.value.query).toEqual({ q: "歌曲", tab: "songs", platform: "all" });
      expect(wrapper.findAll('[role="combobox"]')).toHaveLength(1);
      expect(wrapper.findAll('[role="tab"]')).toHaveLength(4);
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["QQ 歌曲", "聚合 YTM"]);
      expect(fixtures.call.mock.calls.slice(1).map(([platform]) => platform)).toEqual([
        "netease",
        "qqmusic",
        "kugou",
        "ytmusic",
      ]);

      await selectSource(wrapper, "YTM");
      expect(router.currentRoute.value.query).toEqual({
        q: "歌曲",
        tab: "songs",
        platform: "ytmusic",
      });
      expect(fixtures.status).toEqual({ searchPlatform: "ytmusic", searchAggregate: false });
      slow.resolve({
        ok: true,
        body: { code: 200, result: { songCount: 1, songs: [{ id: 7, name: "过期的聚合结果" }] } },
      });
      await flushPromises();
      expect(wrapper.get("li").text()).toBe("单源 YTM 1");

      wrapper.getComponent(SongList).vm.$emit("reach-bottom");
      await flushPromises();
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["单源 YTM 1", "单源 YTM 2"]);
      const calls = fixtures.call.mock.calls.filter(([platform]) => platform === "ytmusic");
      expect(calls.map(([, , params]) => [params.limit, params.page, params.continuation])).toEqual(
        [
          [20, 1, undefined],
          [50, 1, undefined],
          [50, 2, "single-cursor"],
        ],
      );
    } finally {
      wrapper.unmount();
    }
  });

  it("分类、关键词和历史导航保留 URL 中的音源", async () => {
    fixtures.status.searchPlatform = "netease";
    fixtures.status.searchAggregate = true;
    fixtures.call.mockResolvedValue({ ok: true, data: { total: 0 } });
    const { wrapper, router } = await mountSearch({ platform: "qqmusic" });
    try {
      expect(wrapper.get('[role="combobox"]').text()).toBe("QM");
      await wrapper.findAll('[role="tab"]')[1].trigger("click");
      await flushPromises();
      expect(router.currentRoute.value.query).toEqual({
        q: "歌曲",
        platform: "qqmusic",
        tab: "albums",
      });
      expect(fixtures.call).toHaveBeenLastCalledWith(
        "qqmusic",
        expect.any(String),
        expect.objectContaining({ keywords: "歌曲", type: 8, page: 1 }),
      );

      await selectSource(wrapper, "KG");
      expect(router.currentRoute.value.query).toEqual({
        q: "歌曲",
        platform: "kugou",
        tab: "albums",
      });
      expect(wrapper.findAll('[role="tab"]')[1].attributes("aria-selected")).toBe("true");
      expect(fixtures.call).toHaveBeenLastCalledWith(
        "kugou",
        expect.any(String),
        expect.objectContaining({ keywords: "歌曲", type: 8, page: 1 }),
      );

      await router.push({ query: { q: "另一首", platform: "netease", tab: "artists" } });
      await flushPromises();
      expect(wrapper.get('[role="combobox"]').text()).toBe("NCM");
      expect(wrapper.get("h1").text()).toContain("另一首");
      expect(wrapper.findAll('[role="tab"]')[2].attributes("aria-selected")).toBe("true");

      router.back();
      await flushPromises();
      expect(wrapper.get('[role="combobox"]').text()).toBe("KG");
      expect(wrapper.get("h1").text()).toContain("歌曲");
      expect(wrapper.findAll('[role="tab"]')[1].attributes("aria-selected")).toBe("true");
    } finally {
      wrapper.unmount();
    }
  });

  it("旧版插件链接可切换插件音源，回到全部时搜索所有可用插件音源", async () => {
    const pluginId = "test.plugin";
    fixtures.plugins.list = [
      {
        manifest: {
          id: pluginId,
          name: "测试插件",
          version: "1",
          grant: [],
          apiLevel: 1,
          hash: "",
          installedAt: 0,
          fileName: "test.js",
        },
        enabled: true,
        status: {
          state: "ready",
          sources: {
            first: { name: "First", actions: ["musicSearch"] },
            second: { name: "Second", actions: ["musicSearch"] },
          },
        },
      },
    ];
    fixtures.pluginSearch.mockImplementation(async ({ source, page }) => {
      const id = `${source}-${page}`;
      const track: Track = {
        id,
        source: "plugin",
        title: id,
        artists: [],
        duration: 0,
        plugin: { pluginId, source, musicInfo: { id, name: id } },
      };
      return { items: [track], total: 2, hasMore: page === 1 };
    });
    fixtures.call.mockImplementation(async (platform: string) =>
      platform === "netease"
        ? { ok: true, body: { code: 200, result: {} } }
        : { ok: true, data: { code: 200, total: 0 } },
    );
    const { wrapper, router } = await mountSearch({ plugin: pluginId, source: "second" });
    try {
      await flushPromises();
      expect(wrapper.findAll('[role="combobox"]').map((item) => item.text())).toEqual([
        "Plugins",
        "Second · 测试插件",
      ]);
      expect(wrapper.get("li").text()).toBe("second-1");
      expect(fixtures.call).not.toHaveBeenCalled();

      await selectSource(wrapper, "First · 测试插件", 1);
      expect(router.currentRoute.value.query).toEqual({
        q: "歌曲",
        platform: "plugin",
        plugin: pluginId,
        source: "first",
      });
      wrapper.getComponent(SongList).vm.$emit("reach-bottom");
      await flushPromises();
      expect(fixtures.pluginSearch).toHaveBeenLastCalledWith({
        pluginId,
        source: "first",
        keyword: "歌曲",
        page: 2,
        limit: 50,
      });

      fixtures.pluginSearch.mockClear();
      await selectSource(wrapper, "All");
      expect(router.currentRoute.value.query).toEqual({ q: "歌曲", platform: "all" });
      expect(wrapper.findAll('[role="combobox"]')).toHaveLength(1);
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["first-1", "second-1"]);
      expect(
        fixtures.pluginSearch.mock.calls.map(([args]) => [args.source, args.page, args.limit]),
      ).toEqual([
        ["first", 1, 20],
        ["second", 1, 20],
      ]);
      await selectSource(wrapper, "Plugins");
      expect(router.currentRoute.value.query).toEqual({
        q: "歌曲",
        platform: "plugin",
        plugin: pluginId,
        source: "first",
      });
      expect(wrapper.get("li").text()).toBe("first-1");
    } finally {
      wrapper.unmount();
    }
  });

  it("单平台按请求页码追加，丢弃跨页重复 ID", async () => {
    fixtures.call
      .mockResolvedValueOnce({
        ok: true,
        data: { total: 51, songs: [{ id: "1", name: "第一页" }] },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          total: 51,
          songs: [
            { id: "1", name: "重复" },
            { id: "2", name: "第二页" },
          ],
        },
      });
    const { wrapper } = await mountSearch();
    try {
      await flushPromises();
      const list = wrapper.getComponent(SongList);
      list.vm.$emit("reach-bottom");
      await flushPromises();
      expect(wrapper.findAll("li").map((item) => item.text())).toEqual(["第一页", "第二页"]);
      expect(fixtures.call.mock.calls.map(([, , params]) => params.page)).toEqual([1, 2]);
      expect(list.props("hasMore")).toBe(false);
    } finally {
      wrapper.unmount();
    }
  });

  it("慢来源尚未结算时渲染 QQ，失败后原位显示来源信息并单独重试", async () => {
    const slow = Promise.withResolvers<unknown>();
    let attempts = 0;
    fixtures.call.mockImplementation(async (platform: string) => {
      if (platform === "qqmusic")
        return { ok: true, data: { total: 1, songs: [{ id: "1", name: "先到的歌曲" }] } };
      if (platform === "netease") {
        attempts++;
        return attempts === 1
          ? slow.promise
          : { ok: true, status: 200, body: { code: 200, result: {} } };
      }
      return { ok: true, data: { code: 200, total: 0 } };
    });
    const { wrapper } = await mountSearch({ platform: "all" });
    try {
      await flushPromises();
      expect(wrapper.get("li").text()).toBe("先到的歌曲");
      slow.resolve({ ok: true, status: 200, body: { code: 500 } });
      await flushPromises();
      expect(wrapper.get('span[title="NCM search: code 500"]').text()).toContain("NCM");
      const retry = wrapper
        .findAll("button")
        .find((button) => button.text().includes("search.retryFailedSources"));
      await retry!.trigger("click");
      await flushPromises();
      expect(wrapper.find('span[title="NCM search: code 500"]').exists()).toBe(false);
      expect(wrapper.get("li").text()).toBe("先到的歌曲");
      expect(fixtures.call.mock.calls.map(([platform]) => platform)).toEqual([
        "netease",
        "qqmusic",
        "kugou",
        "ytmusic",
        "netease",
      ]);
    } finally {
      wrapper.unmount();
    }
  });

  it("网易云目录在母带探测完成前显示，并在验证通过后补充标记", async () => {
    const probe = Promise.withResolvers<unknown>();
    fixtures.status.searchPlatform = "netease";
    fixtures.call
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        body: { code: 200, result: { songCount: 1, songs: [{ id: 7, name: "目录歌曲" }] } },
      })
      .mockReturnValueOnce(probe.promise);
    const { wrapper } = await mountSearch();
    try {
      await flushPromises();
      expect(wrapper.get("li").text()).toBe("目录歌曲");
      expect(wrapper.getComponent(SongList).props("items")[0].availableMaster).toBeUndefined();
      probe.resolve({
        ok: true,
        status: 200,
        body: {
          code: 200,
          data: [{ id: 7, level: "jymaster", url: "https://example.invalid/audio", size: 128 }],
        },
      });
      await flushPromises();
      expect(wrapper.getComponent(SongList).props("items")[0].availableMaster).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });

  it("聚合搜索的 YTM 游标失效后从该来源的首批开始，保留其他来源", async () => {
    let ytmRequests = 0;
    fixtures.call.mockImplementation(async (platform: string) => {
      if (platform === "qqmusic")
        return { ok: true, data: { total: 1, songs: [{ id: "1", name: "保留 QQ" }] } };
      if (platform === "netease") return { ok: true, body: { code: 200, result: {} } };
      if (platform === "kugou") return { ok: true, data: { code: 200, total: 0 } };
      ytmRequests++;
      if (ytmRequests === 2)
        return { ok: true, data: { code: 410, message: "YTMusic search continuation expired" } };
      const initial = ytmRequests === 1;
      return {
        ok: true,
        data: {
          code: 200,
          total: 1,
          hasMore: initial,
          nextContinuation: initial ? "cursor-1" : undefined,
          songs: [
            { id: initial ? "old" : "new", name: initial ? "旧 YTM" : "新 YTM", artists: [] },
          ],
        },
      };
    });
    const { wrapper } = await mountSearch({ platform: "all" });
    try {
      await flushPromises();
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["保留 QQ", "旧 YTM"]);
      wrapper.getComponent(SongList).vm.$emit("reach-bottom");
      await flushPromises();
      expect(wrapper.find('span[title="YTMusic search continuation expired"]').exists()).toBe(true);
      const retry = wrapper
        .findAll("button")
        .find((button) => button.text().includes("search.retryFailedSources"));
      await retry!.trigger("click");
      await flushPromises();
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["保留 QQ", "新 YTM"]);
      const calls = fixtures.call.mock.calls.filter(([platform]) => platform === "ytmusic");
      expect(calls.map(([, , params]) => [params.page, params.continuation])).toEqual([
        [1, undefined],
        [2, "cursor-1"],
        [1, undefined],
      ]);
    } finally {
      wrapper.unmount();
    }
  });
});
