import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent } from "vue";
import { afterEach, describe, expect, it, vi } from "vitest";
import SearchPage from "./Search.vue";
import type { Track } from "@shared/types/player";

const fixtures = vi.hoisted(() => ({
  route: { name: "search", query: { q: "歌曲", platform: "all" as string | undefined } },
  status: { searchPlatform: "qqmusic", searchAggregate: false },
  call: vi.fn(),
}));
vi.mock("vue-router", () => ({
  useRoute: () => fixtures.route,
  useRouter: () => ({ replace: vi.fn() }),
}));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => fixtures.status }));
vi.mock("@/stores/plugins", () => ({ usePluginsStore: () => ({ list: [] }) }));
vi.mock("@/utils/navigate", () => ({}));

const SongList = defineComponent({
  props: { items: { type: Array<Track>, required: true }, hasMore: Boolean },
  emits: ["reach-bottom"],
  template: '<ul><li v-for="item in items" :key="item.source + item.id">{{ item.title }}</li></ul>',
});

const Button = defineComponent({ template: "<button><slot /></button>" });

/** 模拟平台接口，保留搜索页的真实分页与结果渲染逻辑 */
const mountSearch = (aggregate: boolean) => {
  fixtures.route.query.platform = aggregate ? "all" : undefined;
  vi.stubGlobal("api", { apis: { call: fixtures.call } });
  return mount(SearchPage, {
    global: {
      components: { SongList, SButton: Button },
      stubs: {
        STabs: true,
        SSelect: true,
        CoverList: true,
        IconLucideSearch: true,
        SLoading: true,
        IconLucideTriangleAlert: true,
        IconLucideRotateCw: true,
        IconLucideSearchX: true,
      },
    },
  });
};

afterEach(() => {
  fixtures.call.mockReset();
  vi.unstubAllGlobals();
});

describe("搜索页", () => {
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
    const wrapper = mountSearch(false);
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
    const wrapper = mountSearch(true);
    try {
      await flushPromises();
      expect(wrapper.get("li").text()).toBe("先到的歌曲");
      slow.resolve({ ok: true, status: 200, body: { code: 500 } });
      await flushPromises();
      expect(wrapper.get('button[title="NCM search: code 500"]').text()).toContain("NCM");
      const retry = wrapper
        .findAll("button")
        .find((button) => button.text().includes("search.retryFailedSources"));
      await retry!.trigger("click");
      await flushPromises();
      expect(wrapper.find('button[title="NCM search: code 500"]').exists()).toBe(false);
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
    const wrapper = mountSearch(false);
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
      fixtures.status.searchPlatform = "qqmusic";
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
    const wrapper = mountSearch(true);
    try {
      await flushPromises();
      expect(wrapper.findAll("li").map((row) => row.text())).toEqual(["保留 QQ", "旧 YTM"]);
      wrapper.getComponent(SongList).vm.$emit("reach-bottom");
      await flushPromises();
      expect(wrapper.find('button[title="YTMusic search continuation expired"]').exists()).toBe(
        true,
      );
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
