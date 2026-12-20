import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";

const mocks = vi.hoisted(() => ({
  netease: vi.fn(),
  qqmusic: vi.fn(),
  kugou: vi.fn(),
  ytmusic: vi.fn(),
  error: vi.fn(),
  lookup: vi.fn(),
  cacheLookup: vi.fn(),
  cacheFetch: vi.fn(),
  settings: {
    player: { songLevel: "hq", allowTrialPlay: false },
    system: { cache: { songCache: { enabled: false } } },
  },
}));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => mocks.settings,
}));
vi.mock("@/stores/plugins", () => ({ usePluginsStore: () => ({ list: [] }) }));
vi.mock("@/stores/user", () => ({ useUserStore: () => ({ isLoggedIn: false }) }));
vi.mock("@/apis/song/netease", () => ({ resolveNeteaseUrl: mocks.netease }));
vi.mock("@/apis/song/qqmusic", () => ({ resolveQQMusicUrl: mocks.qqmusic }));
vi.mock("@/apis/song/kugou", () => ({ resolveKugouUrl: mocks.kugou }));
vi.mock("@/apis/song/ytmusic", () => ({ resolveYTMusicUrl: mocks.ytmusic }));
vi.mock("@/utils/errors", () => ({ handleError: mocks.error }));
import { resetResolvedCacheMetaForTest, resolveTrackSource } from "./audioSource";
import { resolveDownloadSource } from "./download/source";

beforeEach(() => {
  vi.clearAllMocks();
  resetResolvedCacheMetaForTest(true);
  mocks.lookup.mockReset().mockResolvedValue(null);
  mocks.cacheLookup.mockReset().mockResolvedValue(null);
  mocks.cacheFetch.mockReset().mockResolvedValue(null);
  mocks.settings.player.songLevel = "hq";
  mocks.settings.player.allowTrialPlay = false;
  mocks.settings.system.cache.songCache.enabled = false;
  Object.assign(window, {
    api: {
      download: { lookup: mocks.lookup },
      cache: { song: { lookup: mocks.cacheLookup, fetch: mocks.cacheFetch } },
    },
  });
});

describe("KG 试听音源", () => {
  const track: Track = { id: "kg", title: "KG", source: "kugou", artists: [], duration: 260_000 };
  const preview = {
    available: true,
    url: "http://fs.youthandroid2.kugou.com/preview.mp3",
    isTrial: true,
  };

  it("只有开启试听时才使用试听直链，且不缓存", async () => {
    mocks.settings.system.cache.songCache.enabled = true;
    mocks.kugou.mockResolvedValueOnce(preview).mockResolvedValueOnce(preview);
    const onError = vi.fn();
    expect(await resolveTrackSource(track, { silent: true, onError })).toBeNull();
    expect(onError).toHaveBeenCalledWith(ErrorCode.NETEASE_TRIAL_DISABLED);
    mocks.settings.player.allowTrialPlay = true;
    const trialResult = await resolveTrackSource(track);
    expect(trialResult).toMatchObject({
      source: preview.url,
      fromCache: false,
      provider: "trial",
      requestedQualityLevel: "hq",
    });
    expect(trialResult?.cacheRequest).toBeUndefined();
  });

  it("下载跳过只有试听的歌曲", async () => {
    mocks.kugou.mockResolvedValueOnce(preview);
    expect(await resolveDownloadSource(track, "hq", true)).toBeNull();
  });
});

describe("优先播放下载文件", () => {
  it("远端流媒体只返回身份占位符，凭据和播放会话由主进程解析", async () => {
    const result = await resolveTrackSource({
      id: "server:remote",
      source: "streaming",
      serverId: "server",
      originalId: "remote",
      title: "歌曲",
      artists: [],
      duration: 1000,
    });
    expect(result?.source).toBe("streaming://server/remote");
  });
  it("命中下载后跳过缓存和在线地址解析", async () => {
    mocks.settings.system.cache.songCache.enabled = true;
    mocks.lookup.mockResolvedValueOnce({ filePath: "C:/downloads/song.flac" });
    const track: Track = { id: "1", title: "test", source: "netease", artists: [], duration: 1000 };
    expect(await resolveTrackSource(track)).toMatchObject({
      source: "C:/downloads/song.flac",
      fromCache: false,
      provider: "download",
    });
    expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith({ source: "netease", id: "1" });
    expect(mocks.cacheLookup).not.toHaveBeenCalled();
    expect(mocks.netease).not.toHaveBeenCalled();
  });

  it("右键指定播放音质时下载文件查询限制到该档位，而不是误播其他档位", async () => {
    const track: Track = { id: "1", title: "test", source: "netease", artists: [], duration: 1000 };
    mocks.lookup.mockResolvedValueOnce({
      filePath: "C:/downloads/master.flac",
      resolvedQualityLevel: "jymaster",
    });
    const resolved = await resolveTrackSource(track, {
      qualityOverride: "jymaster",
      exactQuality: true,
    });
    expect(mocks.lookup).toHaveBeenCalledWith({
      source: "netease",
      id: "1",
      qualityLevel: "jymaster",
    });
    expect(resolved).toMatchObject({ source: "C:/downloads/master.flac", provider: "download" });
  });

  it("流媒体下载按服务器身份查询，并跳过远端地址解析", async () => {
    mocks.lookup.mockResolvedValueOnce({ filePath: "C:/downloads/stream.flac" });
    await resolveTrackSource({
      id: "song",
      source: "streaming",
      serverId: "server",
      originalId: "remote",
      title: "stream",
      artists: [],
      duration: 1000,
    });
    expect(mocks.lookup).toHaveBeenCalledExactlyOnceWith({
      source: "streaming",
      id: "song",
      serverId: "server",
      originalId: "remote",
    });
  });

  it("下载查询异常时继续在线解析", async () => {
    mocks.lookup.mockRejectedValueOnce(new Error("database error"));
    mocks.netease.mockResolvedValueOnce({
      available: true,
      url: "https://music/song",
      isTrial: false,
    });
    const result = await resolveTrackSource({
      id: "1",
      source: "netease",
      title: "test",
      artists: [],
      duration: 1000,
    });
    expect(result?.source).toBe("https://music/song");
    expect(mocks.netease).toHaveBeenCalledOnce();
  });
});

describe("音源解析失败原因", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("YouTube Music 将实际解析到的媒体大小和有效期传给播放器", async () => {
    const expiresAt = Date.now() + 3_600_000;
    mocks.ytmusic.mockResolvedValueOnce({
      available: true,
      url: "https://rr1---sn-test.googlevideo.com/videoplayback?id=song",
      format: "m4a",
      size: 5_000_000,
      expiresAt,
      isTrial: false,
    });
    const track: Track = {
      id: "ytmSong",
      source: "ytmusic",
      title: "song",
      artists: [],
      duration: 1000,
    };
    const result = await resolveTrackSource(track);
    expect(result).toMatchObject({
      source: "https://rr1---sn-test.googlevideo.com/videoplayback?id=song",
      provider: "official",
      resolvedMeta: { fileSize: 5_000_000, bindFileSize: true },
    });
    expect(result?.refreshAt).toBe(expiresAt - 60_000);
  });

  it("YouTube Music 未返回文件大小时不沿用目录或上次音源大小", async () => {
    mocks.ytmusic.mockResolvedValueOnce({
      available: true,
      url: "https://rr1---sn-test.googlevideo.com/videoplayback?id=unknown",
      isTrial: false,
    });
    const track: Track = {
      id: "ytmUnknown",
      source: "ytmusic",
      title: "song",
      artists: [],
      duration: 1000,
      fileSize: 9_000_000,
    };
    const result = await resolveTrackSource(track);
    expect(result?.resolvedMeta).toEqual({ bindFileSize: true });
  });
  it.each(["netease", "qqmusic", "kugou", "ytmusic"] as const)(
    "%s API 异常不会被无插件覆盖",
    async (source) => {
      mocks[source].mockRejectedValueOnce(new Error("fetch failed"));
      const onError = vi.fn();
      const track: Track = { id: "1", title: "test", source, artists: [], duration: 1000 };
      expect(await resolveTrackSource(track, { silent: true, onError })).toBeNull();
      expect(onError).toHaveBeenCalledExactlyOnceWith(ErrorCode.NETWORK_ERROR);
      expect(mocks.error).not.toHaveBeenCalled();
    },
  );
  it("歌曲无版权仍保留单曲错误", async () => {
    mocks.netease.mockResolvedValueOnce({
      available: false,
      errorCode: ErrorCode.NETEASE_UNAVAILABLE,
    });
    await resolveTrackSource({
      id: "1",
      title: "test",
      source: "netease",
      artists: [],
      duration: 1000,
    });
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith(ErrorCode.NETEASE_UNAVAILABLE);
  });

  it("新缓存的实得档位由键验证，体积记录淘汰后保留未知", async () => {
    mocks.settings.player.songLevel = "jymaster";
    mocks.settings.system.cache.songCache.enabled = true;

    mocks.cacheFetch.mockResolvedValueOnce("C:/cache/master.flac");
    mocks.netease.mockResolvedValueOnce({
      available: true,
      url: "https://music/master.flac",
      isTrial: false,
      level: "jymaster",
      size: 118_000_000,
    });
    const track: Track = {
      id: "99",
      title: "master",
      source: "netease",
      artists: [],
      duration: 1000,
    };

    const first = await resolveTrackSource(track);
    expect(first?.resolvedMeta).toEqual({
      qualityLevel: "jymaster",
      fileSize: 118_000_000,
      bindFileSize: true,
    });
    await first?.cacheRequest?.();

    mocks.cacheLookup.mockResolvedValue("C:/cache/master.flac");
    resetResolvedCacheMetaForTest(false);
    const cachedAfterRestart = await resolveTrackSource(track);
    expect(cachedAfterRestart).toMatchObject({
      source: "C:/cache/master.flac",
      fromCache: true,
      provider: "cache",
      resolvedMeta: {
        qualityLevel: "jymaster",
        fileSize: 118_000_000,
        bindFileSize: true,
      },
    });

    resetResolvedCacheMetaForTest(true);
    const cachedAfterEviction = await resolveTrackSource(track);
    expect(cachedAfterEviction?.resolvedMeta).toEqual({
      qualityLevel: "jymaster",
      bindFileSize: true,
    });
  });

  it("QQ 只有 HQ 时明确拒绝 Hi-Res，普通播放可回退并将缓存写入实得档", async () => {
    const track: Track = {
      id: "100",
      title: "test",
      source: "qqmusic",
      artists: [],
      duration: 1000,
    };
    mocks.settings.player.songLevel = "hi-res";
    mocks.settings.system.cache.songCache.enabled = true;
    mocks.lookup.mockResolvedValueOnce({ filePath: "legacy.mp3", resolvedQualityLevel: "hq" });
    mocks.cacheLookup.mockImplementation(async (key: string) =>
      key === "o:qqmusic:100:hi-res" ? "legacy.mp3" : null,
    );
    mocks.qqmusic.mockResolvedValue({
      available: true,
      url: "https://music/hq",
      isTrial: false,
      level: "hq",
    });

    expect(
      await resolveTrackSource(track, { exactQuality: true, qualityOverride: "hi-res" }),
    ).toBeNull();
    expect(mocks.error).toHaveBeenCalledWith(ErrorCode.QUALITY_UNAVAILABLE);
    expect(mocks.cacheLookup).toHaveBeenCalledExactlyOnceWith("verified:o:qqmusic:100:hi-res");

    mocks.cacheLookup.mockResolvedValue(null);
    mocks.cacheFetch.mockResolvedValue("verified.mp3");
    const source = await resolveTrackSource(track);
    expect(source).toMatchObject({
      requestedQualityLevel: "hi-res",
      resolvedMeta: { qualityLevel: "hq" },
    });
    await source?.cacheRequest?.();
    expect(mocks.cacheFetch).toHaveBeenCalledExactlyOnceWith(
      "verified:o:qqmusic:100:hq",
      "qqmusic",
      "https://music/hq",
      undefined,
    );
  });

  it("关闭试听时保留高阶档位返回的 VIP 错误而非覆写为试听禁用", async () => {
    mocks.settings.player.songLevel = "lossless";
    mocks.settings.player.allowTrialPlay = false;
    mocks.netease.mockResolvedValueOnce({
      available: true,
      url: "https://music/trial.mp3",
      isTrial: true,
      fallbackErrorCode: ErrorCode.NETEASE_VIP_REQUIRED,
    });
    const onError = vi.fn();
    const track: Track = {
      id: "102",
      title: "vip",
      source: "netease",
      artists: [],
      duration: 1000,
    };
    expect(await resolveTrackSource(track, { silent: true, onError })).toBeNull();
    expect(onError).toHaveBeenCalledExactlyOnceWith(ErrorCode.NETEASE_VIP_REQUIRED);
  });
});
