import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type { AudioQuality, Track } from "@shared/types/player";

const mocks = vi.hoisted(() => ({
  resolveTrackSource: vi.fn(),
  load: vi.fn(),
  stop: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/services/audioSource", () => ({ resolveTrackSource: mocks.resolveTrackSource }));
vi.mock("@/stores/user", () => ({
  useUserStore: () => ({ isLoggedIn: true, fetchStatus: async () => true }),
}));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    preset: { skipKeywordsSongs: false, skipTrackKeywords: [] },
    player: { songLevel: "hq", allowTrialPlay: false },
    system: { cache: { songCache: { enabled: false } }, player: { rememberLastTrack: true } },
    lyric: { cjkTransform: "none" },
  }),
}));
vi.mock("@/stores/plugins", () => ({ usePluginsStore: () => ({ list: [] }) }));
vi.mock("@/stores/streaming", () => ({ useStreamingStore: vi.fn() }));
vi.mock("@/stores/history", () => ({ useHistoryStore: () => ({ record: vi.fn() }) }));
vi.mock("@/stores/library", () => ({ useLibraryStore: vi.fn() }));
vi.mock("localforage", () => ({
  default: { createInstance: () => ({ setItem: async () => null }) },
}));
vi.mock("./fm", () => ({}));
vi.mock("./stats", () => ({ installPlayStats: vi.fn(), onTrackEnded: vi.fn() }));
vi.mock("@/services/nextTrackPreloader", () => ({
  consumePreloadedTrack: () => null,
  invalidateNextTrackPreload: vi.fn(),
  scheduleNextTrackPreload: vi.fn(),
}));
vi.mock("@/services/lyric/loader", () => ({
  beginLoad: vi.fn(),
  loadForTrack: vi.fn(),
  watchLyricPreference: vi.fn(),
}));
vi.mock("@/services/coverLoader", () => ({ loadCoverForTrack: vi.fn() }));
vi.mock("@/services/abLoop", () => ({ reset: vi.fn() }));
vi.mock("@/services/cacheScheduler", () => ({ cancel: vi.fn(), schedule: vi.fn() }));
vi.mock("@/services/deviceVolume", () => ({ getDeviceVolume: vi.fn(), setDeviceVolume: vi.fn() }));
vi.mock("@/composables/useFavorite", () => ({ useFavorite: vi.fn() }));
vi.mock("@/composables/useToast", () => ({ toast: { error: mocks.toast } }));
vi.mock("@/composables/useDialog", () => ({ dialog: { alert: async () => undefined } }));
vi.mock("@/utils/color", () => ({ extractColorFromUrl: vi.fn() }));
vi.mock("@/i18n", () => ({
  default: { global: { t: (key: string) => key, te: () => true } },
}));

const decodedQuality: AudioQuality = {
  sampleRate: 96000,
  channels: 2,
  bitsPerSample: 24,
  bitRate: 2_300_000,
  codec: "flac",
};

const makeTrack = (id: string, source: Track["source"]): Track => ({
  id,
  source,
  title: `Track ${id}`,
  artists: [{ name: "Artist" }],
  duration: 200_000,
});

describe("replaceTrackSource", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.resolveTrackSource.mockReset();
    mocks.load.mockReset();
    mocks.stop.mockReset().mockResolvedValue({ success: true });
    mocks.toast.mockReset();
    (globalThis as unknown as { window: unknown }).window = {
      api: {
        player: {
          load: mocks.load,
          stop: mocks.stop,
          syncQueueIndex: vi.fn(),
          syncLikeState: vi.fn(),
        },
      },
    };
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("加载成功后将解码丰富后的曲目提交至对应队列项", async () => {
    const queue = await import("@/stores/queue");
    const { useStatusStore } = await import("@/stores/status");
    const { replaceTrackSource } = await import("./index");

    const original = makeTrack("ncm-1", "netease");
    const candidate = makeTrack("qm-1", "qqmusic");
    const status = useStatusStore();
    queue.setQueue([original]);
    status.playIndex = 0;

    mocks.resolveTrackSource.mockResolvedValue({
      ok: true,
      source: "https://cdn.example/qm-1.flac",
      origin: "online",
    });
    mocks.load.mockResolvedValue({
      success: true,
      data: {
        detail: { quality: decodedQuality, externalLyrics: [] },
        mediaInfo: { duration: 201_000, quality: decodedQuality },
      },
    });

    const ok = await replaceTrackSource(original, candidate);
    expect(ok).toBe(true);
    expect(queue.queue.value).toHaveLength(1);
    expect(queue.queue.value[0].id).toBe("qm-1");
    expect(queue.queue.value[0].quality?.codec).toBe("flac");
    expect(queue.queue.value[0].quality?.sampleRate).toBe(96000);
  });

  it("加载失败时保留原队列项并恢复 FM 状态", async () => {
    const queue = await import("@/stores/queue");
    const { useStatusStore } = await import("@/stores/status");
    const { replaceTrackSource } = await import("./index");

    const original = makeTrack("ncm-1", "netease");
    const candidate = makeTrack("qm-fail", "qqmusic");
    const status = useStatusStore();
    queue.setQueue([original]);
    status.playIndex = 0;
    status.fmMode = true;

    mocks.resolveTrackSource.mockResolvedValue({ ok: false, error: "NET_ERROR" });

    const ok = await replaceTrackSource(original, candidate);
    expect(ok).toBe(false);
    expect(queue.queue.value[0].id).toBe("ncm-1");
    expect(status.fmMode).toBe(true);
  });

  it("被更新的切歌请求抢占后，旧的音源切换不会覆盖队列或回写过期的 FM 状态", async () => {
    const queue = await import("@/stores/queue");
    const { useStatusStore } = await import("@/stores/status");
    const { replaceTrackSource, playNow } = await import("./index");

    const original = makeTrack("ncm-1", "netease");
    const slowCandidate = makeTrack("qm-slow", "qqmusic");
    const newerTrack = makeTrack("kg-new", "kugou");
    const status = useStatusStore();
    queue.setQueue([original]);
    status.playIndex = 0;
    status.fmMode = true;

    let resolveSlow!: (value: unknown) => void;
    mocks.resolveTrackSource
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSlow = resolve;
          }),
      )
      .mockResolvedValueOnce({
        ok: true,
        source: "https://cdn.example/kg-new.mp3",
        origin: "online",
      });
    mocks.load.mockResolvedValue({
      success: true,
      data: {
        detail: { quality: decodedQuality, externalLyrics: [] },
        mediaInfo: { duration: 200_000, quality: decodedQuality },
      },
    });

    const slowSwitch = replaceTrackSource(original, slowCandidate);
    await playNow(newerTrack);
    expect(status.fmMode).toBe(false);

    resolveSlow({ ok: true, source: "https://cdn.example/qm-slow.mp3", origin: "online" });
    const slowResult = await slowSwitch;

    expect(slowResult).toBe(false);
    expect(status.fmMode).toBe(false);
    expect(queue.queue.value.some((item) => item.id === "qm-slow")).toBe(false);
    expect(queue.queue.value[status.playIndex].id).toBe("kg-new");
  });
});
