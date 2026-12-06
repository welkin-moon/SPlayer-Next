import { effectScope, ref } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSearchResults } from "./useSearchResults";
import type { SuggestData } from "@/apis/search/suggest";

const mocks = vi.hoisted(() => ({ suggest: vi.fn(), local: vi.fn() }));
vi.mock("@/apis/search/suggest", () => ({ getSearchSuggest: mocks.suggest }));
vi.mock("@/stores/data", () => ({ useDataStore: () => ({}) }));
vi.mock("@/apis/song/netease", () => ({ songsByIds: vi.fn() }));
vi.mock("@/utils/navigate", () => ({}));
vi.mock("@/core/player", () => ({}));
vi.mock("vue-i18n", () => ({ useI18n: () => ({ t: (key: string) => key }) }));

/** 生成一组单曲搜索建议 */
const suggested = (name: string): SuggestData => ({
  songs: [{ id: 1, name }],
  albums: [],
  artists: [],
  playlists: [],
});

describe("搜索栏建议", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.suggest.mockReset();
    mocks.local.mockResolvedValue({ success: false });
    vi.stubGlobal("api", { library: { quickSearch: mocks.local } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("旧 A 响应晚于 B 时保留 B", async () => {
    const a = Promise.withResolvers<SuggestData>();
    const b = Promise.withResolvers<SuggestData>();
    mocks.suggest.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    const word = ref("");
    const scope = effectScope();
    const { resultSections } = scope.run(() => useSearchResults(word, vi.fn()))!;
    try {
      word.value = "A";
      await vi.advanceTimersByTimeAsync(300);
      word.value = "B";
      await vi.advanceTimersByTimeAsync(300);
      b.resolve(suggested("new B"));
      await vi.advanceTimersByTimeAsync(0);
      a.resolve(suggested("old A"));
      await vi.advanceTimersByTimeAsync(0);
      expect(resultSections.value[0]?.items[0].label).toBe("new B");
    } finally {
      scope.stop();
    }
  });

  it("A→B→A 也不会接纳第一轮 A", async () => {
    const firstA = Promise.withResolvers<SuggestData>();
    const b = Promise.withResolvers<SuggestData>();
    const lastA = Promise.withResolvers<SuggestData>();
    mocks.suggest
      .mockReturnValueOnce(firstA.promise)
      .mockReturnValueOnce(b.promise)
      .mockReturnValueOnce(lastA.promise);
    const scope = effectScope();
    const word = ref("");
    const { resultSections } = scope.run(() => useSearchResults(word, vi.fn()))!;
    try {
      word.value = "A";
      await vi.advanceTimersByTimeAsync(300);
      word.value = "B";
      await vi.advanceTimersByTimeAsync(300);
      b.resolve(suggested("new B"));
      await vi.advanceTimersByTimeAsync(0);
      expect(resultSections.value[0]?.items[0].label).toBe("new B");

      word.value = "A";
      await vi.advanceTimersByTimeAsync(300);
      lastA.resolve(suggested("current A"));
      firstA.resolve(suggested("obsolete A"));
      await vi.advanceTimersByTimeAsync(0);
      expect(resultSections.value[0]?.items[0].label).toBe("current A");
    } finally {
      scope.stop();
    }
  });
});
