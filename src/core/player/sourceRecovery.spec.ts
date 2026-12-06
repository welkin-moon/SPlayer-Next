import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerEvent, Track } from "@shared/types/player";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cacheEnabled: false,
  load: vi.fn(),
  play: vi.fn(),
  pause: vi.fn(),
  seek: vi.fn(),
  stop: vi.fn(),
  getStatus: vi.fn(),
  downloadLookup: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@/apis/netease", () => ({ netease: {}, neteaseCall: mocks.request }));
vi.mock("@/apis/song/qqmusic", () => ({ resolveQQMusicUrl: vi.fn() }));
vi.mock("@/apis/song/kugou", () => ({ resolveKugouUrl: vi.fn() }));
vi.mock("@/apis/song/ytmusic", () => ({ resolveYTMusicUrl: vi.fn() }));
vi.mock("@/stores/user", () => ({
  useUserStore: () => ({ isLoggedIn: true, fetchStatus: async () => true }),
}));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    preset: { skipKeywordsSongs: false, skipTrackKeywords: [] },
    player: { songLevel: "hq", allowTrialPlay: false },
    system: {
      cache: { songCache: { enabled: mocks.cacheEnabled } },
      player: { rememberLastTrack: true },
    },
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

const tracks: Track[] = ["current", "next", "last"].map((id) => ({
  id,
  title: id,
  source: "netease",
  artists: [{ name: "测试歌手" }],
  duration: 180000,
}));
const oldUrl = "https://music.example/current?token=expired";
const newUrl = "https://music.example/current?token=fresh";
const resumePosition = 42000;
const sourceFailure = {
  type: "sourceError",
  data: { error: "MEDIA_URL_EXPIRED", position: resumePosition, generation: 1, httpStatus: 403 },
} satisfies PlayerEvent;

let player: typeof import("./index");
let events: typeof import("./events");
let playback: typeof import("@/services/playback");
let status: ReturnType<typeof import("@/stores/status").useStatusStore>;
let media: ReturnType<typeof import("@/stores/media").useMediaStore>;

beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.useFakeTimers();
  mocks.cacheEnabled = false;
  const { createPinia, setActivePinia } = await import("pinia");
  setActivePinia(createPinia());
  Object.assign(window, {
    api: {
      player: {
        load: mocks.load,
        play: mocks.play,
        pause: mocks.pause,
        seek: mocks.seek,
        stop: mocks.stop,
        getStatus: mocks.getStatus,
      },
      download: { lookup: mocks.downloadLookup },
      cache: { song: { lookup: vi.fn().mockResolvedValue(null) } },
      nowPlaying: { update: vi.fn() },
    },
  });
  mocks.load.mockResolvedValue({
    success: true,
    data: { detail: {}, mediaInfo: { duration: 180000 } },
  });
  mocks.play.mockResolvedValue({ success: true });
  mocks.pause.mockResolvedValue({ success: true });
  mocks.seek.mockResolvedValue({ success: true });
  mocks.stop.mockResolvedValue({ success: true });
  mocks.downloadLookup.mockResolvedValue(null);
  mocks.request.mockImplementation(async (_endpoint: string, params: { level: string }) => ({
    data: [{ url: newUrl, freeTrialInfo: null, level: params.level }],
  }));
  const queue = await import("@/stores/queue");
  queue.setQueue(tracks);
  status = (await import("@/stores/status")).useStatusStore();
  media = (await import("@/stores/media")).useMediaStore();
  media.setTrack(tracks[0]!);
  status.playIndex = 0;
  status.state = "paused";
  status.position = resumePosition;
  status.duration = 180000;
  status.currentSource = oldUrl;
  playback = await import("@/services/playback");
  playback.setDuration(180000);
  playback.setCurrentTime(resumePosition, { force: true });
  playback.setPlaying(false);
  player = await import("./index");
  events = await import("./events");
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe("在线歌曲暂停后地址失效恢复", () => {
  it("同一首网易云歌曲从右键指定 Master，应热切换而不从头播放或改变全局设置", async () => {
    expect(await player.playAtQuality(tracks[0]!, "jymaster")).toBe(true);
    expect(mocks.request.mock.calls[0]?.[1]).toMatchObject({ id: "current", level: "jymaster" });
    expect(mocks.load).toHaveBeenLastCalledWith(
      newUrl,
      expect.objectContaining({
        autoPlay: true,
        startPosition: resumePosition,
        preservePlayback: true,
      }),
    );
    expect(media.track?.id).toBe("current");
    expect(status.temporaryQualityLevel).toBe("jymaster");
    expect(status.position).toBe(resumePosition);

    // 后续音源故障续播也继续使用本曲明确指定的 Master 档位。
    mocks.request.mockClear();
    await events.handleEvent(sourceFailure);
    expect(mocks.request.mock.calls[0]?.[1].level).toBe("jymaster");
  });

  it("指定 Hi-Res 播放新曲后下一首恢复默认音质，不污染全局偏好", async () => {
    expect(await player.playAtQuality(tracks[1]!, "hi-res")).toBe(true);
    expect(media.track?.id).toBe("next");
    expect(mocks.request.mock.calls[0]?.[1]).toMatchObject({ id: "next", level: "hires" });
    expect(status.playIndex).toBeGreaterThanOrEqual(0);
    mocks.request.mockClear();
    await player.nextTrack();
    expect(status.temporaryQualityLevel).toBeNull();
    expect(mocks.request.mock.calls[0]?.[1]).toMatchObject({ level: "exhigh" });
  });

  it("切换全局音质时清除本曲临时覆盖", async () => {
    expect(await player.playAtQuality(tracks[0]!, "jymaster")).toBe(true);
    mocks.request.mockClear();
    expect(await player.reloadCurrentTrack(true, undefined, undefined, false, null)).toBe(true);
    expect(mocks.request.mock.calls[0]?.[1]?.level).toBe("exhigh");
  });

  it("跨平台同 ID 切换后按来源加载并回写对应队列项", async () => {
    const netease = tracks[0]!;
    const qqTrack: Track = { ...netease, title: "QQ 曲目", source: "qqmusic" };
    const qq = vi.mocked((await import("@/apis/song/qqmusic")).resolveQQMusicUrl);
    qq.mockResolvedValue({ available: true, url: "https://qq/song", isTrial: false, level: "hq" });

    await player.playNow(qqTrack);
    expect(mocks.load.mock.lastCall?.[1].meta.source).toBe("qqmusic");
    expect(media.track?.source).toBe("qqmusic");
    expect(status.resolvedQualityLevel).toBe("hq");
    expect(await player.playAtQuality(netease, "jymaster")).toBe(true);

    const { queue } = await import("@/stores/queue");
    expect(queue.value.filter((item) => item.id === netease.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: "qqmusic",
          quality: expect.objectContaining({ level: "hq" }),
        }),
        expect.objectContaining({
          source: "netease",
          quality: expect.objectContaining({ level: "jymaster" }),
        }),
      ]),
    );
    expect(queue.value.filter((item) => item.id === netease.id)).toHaveLength(2);
  });

  it("明确选 Master 却只取到 HQ 时保留当前音源，拒绝启动加载", async () => {
    status.resolvedQualityLevel = "hq";
    mocks.request.mockResolvedValueOnce({ data: [{ url: newUrl, level: "exhigh" }] });
    expect(await player.playAtQuality(tracks[0]!, "jymaster")).toBe(false);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(status.currentSource).toBe(oldUrl);
    expect(status.temporaryQualityLevel).toBeNull();
    expect(status.resolvedQualityLevel).toBe("hq");
    expect(status.state).toBe("paused");
    expect(mocks.toast).toHaveBeenCalledWith("errors.QUALITY_UNAVAILABLE");
  });

  it("原生加载新档失败时重新打开旧音源，恢复原进度和暂停状态", async () => {
    mocks.request.mockResolvedValueOnce({ data: [{ url: oldUrl, level: "exhigh" }] });
    expect(await player.reloadCurrentTrack(false)).toBe(true);
    mocks.load.mockResolvedValueOnce({ success: false, error: "FILE_DECODE_ERROR" });
    expect(await player.playAtQuality(tracks[0]!, "jymaster")).toBe(false);
    expect(mocks.load).toHaveBeenLastCalledWith(
      oldUrl,
      expect.objectContaining({
        autoPlay: false,
        startPosition: resumePosition,
      }),
    );
    expect(status.currentSource).toBe(oldUrl);
    expect(status.resolvedQualityLevel).toBe("hq");
    expect(status.temporaryQualityLevel).toBeNull();
    expect(status.state).toBe("paused");
  });

  it("切到另一首后原生加载失败时清空旧地址和档位", async () => {
    status.resolvedQualityLevel = "hq";
    mocks.load.mockResolvedValueOnce({ success: false, error: "NETWORK_ERROR" });
    expect(await player.playAtQuality(tracks[1]!, "jymaster")).toBe(false);
    expect(media.track?.id).toBe("next");
    expect(status.currentSource).toBeNull();
    expect(status.resolvedQualityLevel).toBeNull();
    expect(status.temporaryQualityLevel).toBeNull();
  });

  it("母带续播遇 502 再超时，有退避地重取同档并按实得档降级", async () => {
    status.temporaryQualityLevel = "jymaster";
    status.resolvedQualityLevel = "hi-res";
    mocks.load
      .mockResolvedValueOnce({ success: false, error: "NETWORK_ERROR", httpStatus: 502 })
      .mockResolvedValueOnce({ success: false, error: "NETWORK_TIMEOUT" });
    const recovery = events.handleEvent({
      type: "sourceError",
      data: { ...sourceFailure.data, error: "NETWORK_ERROR", httpStatus: 502 },
    });
    await vi.advanceTimersByTimeAsync(249);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(751);
    await recovery;
    expect(mocks.request.mock.calls.map(([, params]) => params.level)).toEqual([
      "hires",
      "hires",
      "lossless",
    ]);
    expect(mocks.load.mock.calls.map(([, options]) => options.startPosition)).toEqual([
      resumePosition,
      resumePosition,
      resumePosition,
    ]);
    expect(status.resolvedQualityLevel).toBe("lossless");
    expect(status.temporaryQualityLevel).toBe("jymaster");
  });

  it("连续传输故障耗尽恢复预算后停在原进度并清空音源", async () => {
    mocks.load.mockResolvedValue({ success: false, error: "NETWORK_ERROR", httpStatus: 502 });
    const recovery = events.handleEvent({
      type: "sourceError",
      data: { ...sourceFailure.data, error: "NETWORK_ERROR", httpStatus: 502 },
    });
    await vi.advanceTimersByTimeAsync(5000);
    await recovery;
    expect(mocks.load).toHaveBeenCalledTimes(4);
    expect(status.position).toBe(resumePosition);
    expect(status.currentSource).toBeNull();
    expect(status.resolvedQualityLevel).toBeNull();
    expect(status.trackLoading).toBe(false);
    expect(mocks.toast).toHaveBeenCalledOnce();
  });

  it("YTM 502 续播沿用选流偏好而不是按解码码率推断出的档位", async () => {
    media.setTrack({ ...tracks[0]!, source: "ytmusic" });
    status.sourceQualityPreference = "sq";
    status.resolvedQualityLevel = "lq";
    const ytm = vi.mocked((await import("@/apis/song/ytmusic")).resolveYTMusicUrl);
    ytm.mockResolvedValue({ available: true, url: newUrl, isTrial: false, format: "m4a" });
    mocks.load.mockResolvedValueOnce({ success: false, error: "NETWORK_ERROR", httpStatus: 502 });
    const recovery = events.handleEvent({
      type: "sourceError",
      data: { ...sourceFailure.data, error: "NETWORK_ERROR", httpStatus: 502 },
    });
    await vi.advanceTimersByTimeAsync(500);
    await recovery;
    expect(ytm.mock.calls.map(([, level]) => level)).toEqual(["sq", "sq"]);
    expect(status.sourceQualityPreference).toBe("sq");
    expect(status.currentSource).toBe(newUrl);
  });

  it("坏缓存中途遇到 502 时续播跳过磁盘缓存", async () => {
    mocks.cacheEnabled = true;
    const lookup = vi.mocked(window.api.cache.song.lookup);
    lookup.mockResolvedValue("C:/cache/broken");
    expect(await player.reloadCurrentTrack(true)).toBe(true);
    expect(status.currentSource).toBe("C:/cache/broken");
    lookup.mockClear();
    await events.handleEvent({
      type: "sourceError",
      data: { ...sourceFailure.data, error: "NETWORK_ERROR", httpStatus: 502 },
    });
    expect(lookup).not.toHaveBeenCalled();
    expect(status.currentSource).toBe(newUrl);
    expect(status.position).toBe(resumePosition);
  });

  it("续播退避中切歌时丢弃旧曲目的重试", async () => {
    mocks.load.mockResolvedValueOnce({ success: false, error: "NETWORK_ERROR", httpStatus: 502 });
    const recovery = events.handleEvent({
      type: "sourceError",
      data: { ...sourceFailure.data, error: "NETWORK_ERROR", httpStatus: 502 },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.load).toHaveBeenCalledOnce();
    await player.nextTrack();
    await vi.advanceTimersByTimeAsync(2000);
    await recovery;
    expect(mocks.load.mock.calls.map(([, opts]) => opts.meta.id)).toEqual(["current", "next"]);
    expect(media.track?.id).toBe("next");
    expect(status.trackLoading).toBe(false);
  });

  it("网易云音频在 18 秒内没有真实解码进度时重新取址并从原进度续播", async () => {
    expect(await player.reloadCurrentTrack(true)).toBe(true);
    const initialLoads = mocks.load.mock.calls.length;
    player.confirmPlaybackProgress(resumePosition + 900, resumePosition);
    mocks.getStatus.mockResolvedValue({
      success: true,
      data: { state: "playing", position: resumePosition + 900 },
    });

    await vi.advanceTimersByTimeAsync(17_000);
    expect(await player.checkNetworkPlaybackStall()).toBe(false);
    expect(mocks.load).toHaveBeenCalledTimes(initialLoads);

    await vi.advanceTimersByTimeAsync(1_500);
    expect(await player.checkNetworkPlaybackStall()).toBe(true);
    expect(mocks.load).toHaveBeenCalledTimes(initialLoads + 1);
    expect(mocks.load).toHaveBeenLastCalledWith(
      newUrl,
      expect.objectContaining({
        autoPlay: true,
        startPosition: resumePosition + 900,
      }),
    );
    expect(status.state).toBe("playing");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it.each(["NETWORK_ERROR", "NETWORK_TIMEOUT"] as const)(
    "网易云原生中途 %s 故障应重新获取 URL 而非直接停止",
    async (error) => {
      await player.play();
      await events.handleEvent({
        type: "sourceError",
        data: {
          error,
          position: resumePosition,
          generation: 1,
          httpStatus: error === "NETWORK_ERROR" ? 502 : undefined,
        },
      });
      expect(mocks.load).toHaveBeenLastCalledWith(
        newUrl,
        expect.objectContaining({ autoPlay: true, startPosition: resumePosition }),
      );
      expect(mocks.toast).not.toHaveBeenCalled();
      expect(status.currentSource).toBe(newUrl);
    },
  );

  it("暂停的网易云歌曲不会因为无播放进度而自动取址", async () => {
    expect(await player.reloadCurrentTrack(true)).toBe(true);
    player.confirmPlaybackProgress(resumePosition + 1000, resumePosition);
    await player.pause();
    const initialLoads = mocks.load.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await player.checkNetworkPlaybackStall()).toBe(false);
    expect(mocks.load).toHaveBeenCalledTimes(initialLoads);
  });

  it("暂停数小时后恢复，重新获取官方地址并从原进度续播当前歌曲", async () => {
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(playback.getCurrentTime()).toBe(resumePosition);
    expect(mocks.request).not.toHaveBeenCalled();

    await player.play();
    let finish!: (result: unknown) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const recovery = events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(0);
    expect(status.trackLoading).toBe(true);
    await events.handleEvent({
      type: "status",
      data: {
        state: "stopped",
        position: resumePosition,
        duration: 180000,
        volume: 1,
        speed: 1,
        isFinished: false,
      },
    });
    finish({ data: [{ url: newUrl, freeTrialInfo: null }] });
    await recovery;

    expect(mocks.request).toHaveBeenCalledExactlyOnceWith(
      "song_url",
      { id: "current", level: "exhigh" },
      { notifyAuthFailure: false },
    );
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(
      newUrl,
      expect.objectContaining({ autoPlay: true, startPosition: resumePosition }),
    );
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(mocks.play).toHaveBeenCalledOnce();
    expect(media.track?.id).toBe("current");
    expect(status.playIndex).toBe(0);
    expect(status.currentSource).toBe(newUrl);
    expect(status.state).toBe("playing");
    expect(status.position).toBe(resumePosition);
    expect(playback.getCurrentTime()).toBe(resumePosition);
    expect(status.trackLoading).toBe(false);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("保持暂停时收到源失效，刷新地址和进度但不自动播放", async () => {
    await events.handleEvent(sourceFailure);
    expect(status.state).toBe("paused");
    expect(status.position).toBe(resumePosition);
    expect(media.track?.id).toBe("current");
    expect(mocks.load).toHaveBeenCalledWith(
      newUrl,
      expect.objectContaining({ startPosition: resumePosition }),
    );
    expect(mocks.play).not.toHaveBeenCalled();
  });

  it.each([false, true])("重新取址仍无音源时保留当前歌曲，恢复播放=%s", async (resume) => {
    if (resume) await player.play();
    mocks.request.mockResolvedValueOnce({ data: [{ url: null, fee: 0 }] });
    await events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(2000);
    expect(media.track?.id).toBe("current");
    expect(status.state).toBe("paused");
    expect(mocks.request.mock.calls.map((call) => call[1].id)).toEqual(["current"]);
    expect(mocks.seek).not.toHaveBeenCalled();
  });

  it.each(["停止", "切歌"])("取址期间手动%s，旧地址返回后不复活旧歌曲", async (action) => {
    await player.play();
    let finish!: (result: unknown) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const recovery = events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(0);
    if (action === "停止") await player.stop();
    else await player.nextTrack();
    mocks.load.mockClear();
    mocks.play.mockClear();
    finish({ data: [{ url: newUrl, freeTrialInfo: null }] });
    await recovery;
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.seek).not.toHaveBeenCalled();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(status.state).toBe(action === "停止" ? "stopped" : "playing");
    expect(media.track?.id).toBe(action === "停止" ? "current" : "next");
  });

  it("换源加载期间手动停止，迟到的加载响应不能重新播放", async () => {
    await player.play();
    let finish!: (result: unknown) => void;
    mocks.load.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const recovery = events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.load).toHaveBeenCalledOnce();
    await player.stop();
    mocks.load.mockClear();
    mocks.play.mockClear();
    finish({ success: true, data: { detail: {}, mediaInfo: { duration: 180000 } } });
    await recovery;
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.play).not.toHaveBeenCalled();
    expect(status.state).toBe("stopped");
  });

  it.each([false, true])("重新取址期间用户暂停，音源可用=%s 时仍保持暂停", async (available) => {
    await player.play();
    let finish!: (result: unknown) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const recovery = events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(0);
    await player.pause();
    mocks.play.mockClear();
    finish({ data: [{ url: available ? newUrl : null, freeTrialInfo: null }] });
    await recovery;
    expect(mocks.play).not.toHaveBeenCalled();
    expect(status.state).toBe("paused");
    expect(status.position).toBe(resumePosition);
    expect(media.track?.id).toBe("current");
  });

  it("同一个原生故障只重新取址一次，过期换址成功后不提示", async () => {
    await events.handleEvent(sourceFailure);
    await events.handleEvent(sourceFailure);
    expect(mocks.request).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("按接口有效期静默换址重播，直接从本曲开头加载", async () => {
    const start = Date.now();
    mocks.request.mockResolvedValueOnce({ data: [{ url: oldUrl, expi: 2 }] });
    expect(await player.reloadCurrentTrack(false)).toBe(true);
    expect(mocks.load).toHaveBeenCalledWith(
      oldUrl,
      expect.objectContaining({ refreshAt: start + 2000 }),
    );
    await player.play();
    await vi.advanceTimersByTimeAsync(2000);
    mocks.seek.mockResolvedValueOnce({ success: false, error: "MEDIA_URL_EXPIRED" });
    await player.restartCurrentTrack();
    expect(mocks.load).toHaveBeenLastCalledWith(
      newUrl,
      expect.objectContaining({ startPosition: 0, autoPlay: true }),
    );
    expect(mocks.seek).toHaveBeenCalledExactlyOnceWith(0, true);
    expect(mocks.play).toHaveBeenCalledOnce();
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("没有有效期的 QQ 音乐地址遭拒时只刷新一次", async () => {
    const qq = vi.mocked((await import("@/apis/song/qqmusic")).resolveQQMusicUrl);
    qq.mockResolvedValue({ available: true, url: newUrl, isTrial: false });
    media.setTrack({ ...tracks[0]!, source: "qqmusic" });
    status.repeatMode = "one";
    await player.play();
    const failure = { ...sourceFailure.data, error: "PLAYBACK_FAILED" };
    await events.handleEvent({ type: "sourceError", data: failure });
    expect(mocks.load).toHaveBeenCalledWith(
      newUrl,
      expect.objectContaining({ autoPlay: true, startPosition: resumePosition }),
    );
    expect(mocks.toast).not.toHaveBeenCalled();
    await events.handleEvent({ type: "sourceError", data: { ...failure, generation: 2 } });
    expect(qq).toHaveBeenCalledOnce();
    expect(mocks.toast).toHaveBeenCalledOnce();
  });

  it("等待下一首取址期间暂停，加载时直接保持静音", async () => {
    const url = Promise.withResolvers<unknown>();
    mocks.request.mockReturnValueOnce(url.promise);
    const loading = player.nextTrack();
    await vi.advanceTimersByTimeAsync(0);
    await player.pause();
    url.resolve({ data: [{ url: newUrl }] });
    await loading;
    expect(mocks.load).toHaveBeenCalledWith(newUrl, expect.objectContaining({ autoPlay: false }));
    expect(status.state).toBe("paused");
  });

  it.each(["取址", "加载"])("换源%s期间先暂停再播放，最后一次操作生效", async (stage) => {
    const pending = Promise.withResolvers<unknown>();
    await player.play();
    if (stage === "取址") mocks.request.mockReturnValueOnce(pending.promise);
    else mocks.load.mockReturnValueOnce(pending.promise);
    const recovery = events.handleEvent(sourceFailure);
    await vi.advanceTimersByTimeAsync(0);
    await player.pause();
    await player.play();
    pending.resolve(
      stage === "取址"
        ? { data: [{ url: newUrl }] }
        : {
            success: true,
            data: {
              detail: {},
              mediaInfo: { duration: 180000 },
              playback: {
                position: resumePosition,
                state: "paused",
                speed: 1,
                timestamp: Date.now(),
              },
            },
          },
    );
    await recovery;
    if (stage === "取址") expect(mocks.load.mock.lastCall?.[1].autoPlay).toBe(true);
    else expect(mocks.play).toHaveBeenCalledTimes(2);
    expect(status.state).toBe("playing");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("过期预检后未取得新地址，保留正在播放的旧流与实际位置", async () => {
    await player.play();
    mocks.seek.mockResolvedValueOnce({ success: false, error: "MEDIA_URL_EXPIRED" });
    mocks.request.mockResolvedValueOnce({ data: [{ url: null, fee: 0 }] });
    await player.seek(65000);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.pause).not.toHaveBeenCalled();
    expect(status.state).toBe("playing");
    expect(status.position).toBe(resumePosition);
  });

  it.each([1, 2])("提前收到故障时仅恢复本次加载的代次 %s", async (generation) => {
    mocks.load.mockImplementationOnce(async () => {
      await events.handleEvent(sourceFailure);
      return { success: true, data: { generation, detail: {}, mediaInfo: { duration: 180000 } } };
    });
    await player.nextTrack();
    expect(mocks.load).toHaveBeenCalledTimes(generation === sourceFailure.data.generation ? 2 : 1);
    expect(status.state).toBe("playing");
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("极短曲在加载响应前结束时只前进一首", async () => {
    mocks.load.mockImplementationOnce(async () => {
      await events.handleEvent({ type: "ended", generation: 7 });
      return { success: true, data: { generation: 7, detail: {}, mediaInfo: { duration: 1 } } };
    });
    await player.nextTrack();
    await vi.advanceTimersByTimeAsync(0);
    expect(media.track?.id).toBe("last");
    expect(mocks.load).toHaveBeenCalledTimes(2);
  });

  it("外部定位等待换源完成后返回成功", async () => {
    const respond = vi.fn();
    window.api.player.respondSeek = respond;
    await player.play();
    mocks.seek.mockResolvedValueOnce({ success: false, error: "MEDIA_URL_EXPIRED" });
    await events.handleEvent({ type: "seekTo", data: { position: 65000, requestId: "seek-1" } });
    expect(mocks.load).toHaveBeenCalledWith(
      newUrl,
      expect.objectContaining({ autoPlay: true, startPosition: 65000 }),
    );
    expect(respond).toHaveBeenCalledExactlyOnceWith("seek-1", true);
  });
});
