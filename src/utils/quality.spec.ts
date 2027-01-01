import { createPinia, setActivePinia } from "pinia";
import { effectScope, nextTick, ref } from "vue";
import { describe, expect, it, vi } from "vitest";
import type { DownloadTask } from "@shared/types/download";
import {
  useCachedQualityLevels,
  useDownloadedQualityLevels,
  useDownloadStore,
} from "@/stores/download";
import type { AudioQuality, Track } from "@shared/types/player";
import {
  compareQualitySpecs,
  formatBitDepth,
  formatBitRate,
  formatChannelLayout,
  formatChannels,
  formatCompactKHz,
  formatQualitySizeHint,
  formatQualitySpecTag,
  formatSampleRate,
  getAvailableQualityLevels,
  getAudioQualityFields,
  getLoadedAudioQuality,
  getPlaybackQualityLabel,
  getQualityMenuRow,
  getTrackQualityLevels,
  getEffectiveQualityLevel,
  getHighestKnownQualityLabel,
  getHighestKnownQualityLevel,
  getQualityFullLabel,
  getQualityLabel,
  getQualityLevel,
  getTrackFileSize,
  hasKnownQualityInfo,
  isLosslessCodec,
  isLosslessQuality,
  mapNeteaseLevelToQuality,
  normalizePersistedQualityLevel,
  ONLINE_QUALITY_LEVELS,
  PLUGIN_QUALITY_ORDER,
  QUALITY_LEVELS_DESC,
  toPluginQuality,
  type PlaybackAudioQuality,
  type QualityLevel,
} from "./quality";

describe("音质档位与映射", () => {
  it("迁移旧 Master/HiRes 设置且拒绝无效档位名", () => {
    expect(normalizePersistedQualityLevel("master")).toBe("jymaster");
    expect(normalizePersistedQualityLevel("MASTER")).toBe("jymaster");
    expect(normalizePersistedQualityLevel("hires")).toBe("hi-res");
    expect(normalizePersistedQualityLevel("jymaster")).toBe("jymaster");
    expect(normalizePersistedQualityLevel("constructor")).toBe("hq");
    expect(normalizePersistedQualityLevel("__proto__")).toBe("hq");
    expect(getEffectiveQualityLevel("master" as never, "netease")).toBe("jymaster");
    expect(getEffectiveQualityLevel("master" as never, "qqmusic")).toBe("hi-res");
  });

  it("在线音质档位按无损优先、高位深优先、同位深高采样率优先对称排列", () => {
    expect(ONLINE_QUALITY_LEVELS).toEqual([
      "lq",
      "sq",
      "hq",
      "vivid",
      "lossless",
      "jyeffect",
      "sky",
      "hi-res",
      "jymaster",
    ]);
    expect(QUALITY_LEVELS_DESC).toEqual([...ONLINE_QUALITY_LEVELS].reverse());
  });

  it("客观音质比较按 无损优先 → 位深(bit)优先 → 同位深采样率(Hz)优先 排序", () => {
    // 24-bit/96kHz Hi-Res 必须高于 16-bit/48kHz 两个全景音档位
    expect(
      compareQualitySpecs(
        { level: "hi-res", codec: "flac", bitsPerSample: 24, sampleRate: 96000 },
        { level: "sky", codec: "flac", bitsPerSample: 16, sampleRate: 48000 },
      ),
    ).toBeGreaterThan(0);
    expect(
      compareQualitySpecs(
        { level: "hi-res", codec: "flac", bitsPerSample: 24, sampleRate: 96000 },
        { level: "jyeffect", codec: "flac", bitsPerSample: 16, sampleRate: 48000 },
      ),
    ).toBeGreaterThan(0);
    // 同为 16-bit 无损时，48kHz 高于 44.1kHz
    expect(
      compareQualitySpecs(
        { level: "sky", codec: "flac", bitsPerSample: 16, sampleRate: 48000 },
        { level: "lossless", codec: "flac", bitsPerSample: 16, sampleRate: 44100 },
      ),
    ).toBeGreaterThan(0);
    // 同为 16-bit/48kHz 无损时，5.1 (6ch) 高于 2.0 (2ch)
    expect(
      compareQualitySpecs(
        { level: "sky", codec: "flac", bitsPerSample: 16, sampleRate: 48000, channels: 6 },
        { level: "jyeffect", codec: "flac", bitsPerSample: 16, sampleRate: 48000, channels: 2 },
      ),
    ).toBeGreaterThan(0);
    // 同为 24-bit/192kHz 时，5.1 高于 2.0
    expect(
      compareQualitySpecs(
        { level: "jymaster", codec: "flac", bitsPerSample: 24, sampleRate: 192000, channels: 6 },
        { level: "jymaster", codec: "flac", bitsPerSample: 24, sampleRate: 192000, channels: 2 },
      ),
    ).toBeGreaterThan(0);
    // 无损 FLAC 始终高于有损 AAC 环绕声
    expect(
      compareQualitySpecs(
        { level: "lossless", codec: "flac", bitsPerSample: 16, sampleRate: 44100, channels: 2 },
        { level: "sky", codec: "aac", bitsPerSample: 16, sampleRate: 48000, channels: 6 },
      ),
    ).toBeGreaterThan(0);
  });

  it("音质标签按 bit-kHz-声道 格式直接展示无损规格", () => {
    expect(formatCompactKHz(192000)).toBe("192");
    expect(formatCompactKHz(44100)).toBe("44.1");
    expect(formatChannelLayout(2)).toBe("2.0");
    expect(formatChannelLayout(6)).toBe("5.1");
    expect(formatChannelLayout(8)).toBe("7.1");
    expect(
      formatQualitySpecTag({
        codec: "flac",
        sampleRate: 192000,
        bitsPerSample: 24,
        bitRate: 6000000,
        channels: 6,
        level: "jymaster",
      }),
    ).toBe("24-192-5.1");
    expect(
      getPlaybackQualityLabel(
        "netease",
        {
          codec: "flac",
          sampleRate: 96000,
          bitsPerSample: 24,
          bitRate: 2800000,
          channels: 2,
          level: "hi-res",
        },
        "hi-res",
      ),
    ).toBe("24-96-2.0");
    expect(
      getPlaybackQualityLabel(
        "netease",
        {
          codec: "flac",
          sampleRate: 48000,
          bitsPerSample: 16,
          bitRate: 1600000,
          channels: 6,
          level: "sky",
        },
        "sky",
      ),
    ).toBe("16-48-5.1");
  });

  it("按来源能力过滤可选档位，非网易云不暴露网易云专属高阶档位", () => {
    expect(getAvailableQualityLevels("netease", "asc")).toEqual(ONLINE_QUALITY_LEVELS);
    expect(getAvailableQualityLevels(undefined, "desc")).toEqual(QUALITY_LEVELS_DESC);
    expect(getAvailableQualityLevels("kugou", "asc")).toEqual(["lq", "hq", "lossless", "hi-res"]);
    expect(getEffectiveQualityLevel("sq", "kugou")).toBe("lq");
    expect(getAvailableQualityLevels("qqmusic", "desc")).toEqual(
      [...PLUGIN_QUALITY_ORDER].reverse(),
    );

    expect(getEffectiveQualityLevel("jymaster", "netease")).toBe("jymaster");
    expect(getEffectiveQualityLevel("jymaster", "kugou")).toBe("hi-res");
    expect(getEffectiveQualityLevel("lossless", "qqmusic")).toBe("lossless");
  });

  it("高阶在线档位向插件协议降级映射为 hi-res", () => {
    expect(toPluginQuality("jymaster")).toBe("hi-res");
    expect(toPluginQuality("vivid")).toBe("hi-res");
    expect(toPluginQuality("sky")).toBe("hi-res");
    expect(toPluginQuality("jyeffect")).toBe("hi-res");
    expect(toPluginQuality("hi-res")).toBe("hi-res");
    expect(toPluginQuality("lossless")).toBe("lossless");
    expect(toPluginQuality("hq")).toBe("hq");
    expect(toPluginQuality("sq")).toBe("sq");
    expect(toPluginQuality("lq")).toBe("lq");
  });

  it("mapNeteaseLevelToQuality 拒绝原型键并返回 undefined", () => {
    expect(mapNeteaseLevelToQuality("constructor")).toBeUndefined();
    expect(mapNeteaseLevelToQuality("toString")).toBeUndefined();
    expect(mapNeteaseLevelToQuality("__proto__")).toBeUndefined();
    expect(mapNeteaseLevelToQuality("jymaster")).toBe("jymaster");
  });

  it("存在显式档位时优先保留，且无损标记以实际编码格式为准", () => {
    const master: AudioQuality = {
      codec: "flac",
      sampleRate: 192000,
      bitsPerSample: 24,
      bitRate: 4608000,
      channels: 2,
      level: "jymaster",
    };
    const lossySky: AudioQuality = {
      codec: "aac",
      sampleRate: 48000,
      bitsPerSample: 16,
      bitRate: 512000,
      channels: 6,
      level: "sky",
    };
    expect(getQualityLevel(master)).toBe("jymaster");
    expect(getQualityLabel(master)).toBe("24-192-2.0");
    expect(getQualityFullLabel(master)).toBe("Master");
    expect(isLosslessQuality(master)).toBe(true);

    expect(getQualityLevel(lossySky)).toBe("sky");
    expect(getQualityLabel(lossySky)).toBe("Sky-5.1");
    expect(getQualityFullLabel(lossySky)).toBe("Immersive Surround");
    expect(isLosslessQuality(lossySky)).toBe(false);
  });

  it("缺少显式档位时根据音频参数推断等级", () => {
    expect(
      getQualityLevel({
        codec: "flac",
        sampleRate: 96000,
        bitsPerSample: 24,
        bitRate: 2400000,
        channels: 2,
      }),
    ).toBe("hi-res");
    expect(
      getQualityLevel({
        codec: "flac",
        sampleRate: 44100,
        bitsPerSample: 16,
        bitRate: 900000,
        channels: 2,
      }),
    ).toBe("lossless");
    expect(
      getQualityLevel({
        codec: "mp3",
        sampleRate: 44100,
        bitsPerSample: 16,
        bitRate: 320000,
        channels: 2,
      }),
    ).toBe("hq");
    expect(
      getQualityLevel({
        codec: "flac",
        sampleRate: 48000,
        bitsPerSample: 24,
        bitRate: 1800000,
        channels: 2,
      }),
    ).toBe("hi-res");
    expect(
      getQualityLevel({
        codec: "pcm_s24le",
        sampleRate: 96000,
        bitsPerSample: 24,
        bitRate: 4608000,
        channels: 2,
      }),
    ).toBe("hi-res");
    expect(isLosslessCodec("pcm_s24le")).toBe(true);
    expect(isLosslessCodec("dsd_lsbf")).toBe(true);
    expect(isLosslessCodec("wv")).toBe(true);
    expect(
      getQualityLevel({
        codec: "mp3",
        sampleRate: 44100,
        bitsPerSample: 16,
        bitRate: 319800,
        channels: 2,
      }),
    ).toBe("hq");
    expect(
      hasKnownQualityInfo({
        codec: "unknown",
        sampleRate: 44100,
        bitsPerSample: 0,
        bitRate: 0,
        channels: 2,
      }),
    ).toBe(false);
    expect(getQualityLevel(undefined)).toBe("lq");
  });
});

describe("最高已知档位标签", () => {
  const base = {
    source: "netease" as const,
    id: "test",
    title: "测试",
    artists: [],
    duration: 180000,
    quality: {
      codec: "mp3",
      sampleRate: 44100,
      channels: 2,
      bitsPerSample: 16,
      bitRate: 320000,
      level: "hq" as const,
    },
  };

  it("高于当前播放音质的目录档位优先显示，未验证的 Master 不得冒充", () => {
    const track: Track = {
      ...base,
      qualitySizes: { hq: 8_000_000, "hi-res": 57_000_000, jymaster: 181_000_000 },
    };
    expect(getHighestKnownQualityLevel(track)).toBe("hi-res");
    expect(getHighestKnownQualityLabel(track)).toBe("24-96-2.0");
    expect(getHighestKnownQualityLabel({ ...track, availableMaster: true })).toBe("24-192-2.0");
  });

  it("当前确实在播放 Master 的歌曲可以显示 Master，即使没有歌单探测", () => {
    expect(
      getHighestKnownQualityLabel({
        ...base,
        quality: {
          codec: "flac",
          sampleRate: 192000,
          channels: 6,
          bitsPerSample: 24,
          bitRate: 6_000_000,
          level: "jymaster",
        },
      }),
    ).toBe("24-192-5.1");
  });

  it("未知曲目不强行标为 LQ，非网易云不会误显示网易云专属档位", () => {
    expect(
      getHighestKnownQualityLabel({
        id: "x",
        source: "netease",
        title: "x",
        artists: [],
        duration: 0,
      }),
    ).toBeUndefined();
    expect(
      getHighestKnownQualityLabel({
        ...base,
        quality: { ...base.quality, level: "sky" },
        qualitySizes: { "hi-res": 57_000_000 },
      }),
    ).toBe("24-96-2.0");
    expect(
      getHighestKnownQualityLabel({ ...base, source: "ytmusic", qualitySizes: { hq: 5_000_000 } }),
    ).toBe("HQ");
  });
});

describe("音质参数格式化与文件大小提取", () => {
  it("正确格式化采样率、位深、比特率与声道", () => {
    const t = (key: string): string =>
      ({
        "quality.mono": "单声道",
        "quality.stereo": "立体声",
        "quality.multiChannel": "多声道",
      })[key] ?? key;

    expect(formatSampleRate(192000)).toBe("192.0 kHz");
    expect(formatSampleRate(44100)).toBe("44.1 kHz");
    expect(formatSampleRate(0)).toBe("--");

    expect(formatBitDepth(24)).toBe("24 bit");
    expect(formatBitDepth(0)).toBe("--");

    expect(formatBitRate(320000)).toBe("320 kbps");
    expect(formatBitRate(8000)).toBe("8 kbps");
    expect(formatBitRate(undefined)).toBe("--");

    expect(formatChannels(1, t)).toBe("单声道 · 1");
    expect(formatChannels(2, t)).toBe("立体声 · 2");
    expect(formatChannels(6, t)).toBe("多声道 · 6");
    expect(formatChannels(0, t)).toBe("--");
  });

  it("精确文件大小仅读取 active fileSize，目录体积提示独立由 formatQualitySizeHint 提供", () => {
    const track: Track = {
      id: "1",
      source: "netease",
      title: "测试曲目",
      artists: [],
      duration: 240000,
      fileSize: 45_000_000,
      qualitySizes: {
        hq: 9_600_000,
        lossless: 31_457_280,
      },
    };
    expect(getTrackFileSize(track)).toBe(45_000_000);
    expect(getTrackFileSize({ ...track, fileSize: undefined })).toBeUndefined();
    expect(getTrackFileSize(null)).toBeUndefined();

    expect(formatQualitySizeHint(track, "lossless")).toBe("30.0 MB");
    expect(formatQualitySizeHint(track, "jymaster")).toBeUndefined();
  });
});

const menuTrack: Track = { id: "menu", source: "netease", title: "测试", artists: [], duration: 0 };
const t = (key: string) => key;
const decoded: PlaybackAudioQuality = {
  codec: "opus",
  container: "webm",
  sampleRate: 48000,
  channels: 2,
  bitRate: 127600,
  bitsPerSample: 0,
};

describe("曲目音质菜单", () => {
  it("网易云只显示六个可比档位，专属环绕仍可解析和读取设置", () => {
    expect(getTrackQualityLevels(menuTrack, "desc")).toEqual([
      "jymaster",
      "hi-res",
      "lossless",
      "hq",
      "sq",
      "lq",
    ]);
    for (const level of ["jyeffect", "sky", "vivid"] as const) {
      expect(mapNeteaseLevelToQuality(level)).toBe(level);
      expect(getEffectiveQualityLevel(level, "netease")).toBe(level);
      expect(getTrackQualityLevels(menuTrack, "asc", level)).not.toContain(level);
    }
    expect(getTrackQualityLevels(null)).toEqual([]);
  });

  it("QQ 和酷狗各用独立档位，稀疏目录保留未知档位", () => {
    const qq = { ...menuTrack, source: "qqmusic", qualitySizes: { hq: 123, "hi-res": 0 } } as const;
    expect(getTrackQualityLevels(qq)).toEqual(["lq", "sq", "hq", "lossless"]);
    expect(getTrackQualityLevels(qq, "asc", "hi-res")).toContain("hi-res");
    expect(getTrackQualityLevels({ ...menuTrack, source: "kugou" })).toEqual([
      "lq",
      "hq",
      "lossless",
      "hi-res",
    ]);
    expect(getTrackQualityLevels({ ...menuTrack, availableMaster: false })).not.toContain(
      "jymaster",
    );
  });

  it("实播、下载与缓存同档可并存，其他档位各自显示", () => {
    const files = {
      downloaded: new Set<QualityLevel>(["hq", "sq"]),
      cached: new Set<QualityLevel>(["hq", "lq"]),
    };
    const loaded = { level: "hq" as const, quality: { ...decoded, level: "lq" as const } };
    expect(getQualityMenuRow(menuTrack, "hq", loaded, files, t)).toMatchObject({
      badges: ["playing", "downloaded", "cached"],
      details: expect.stringContaining("48.0 kHz"),
    });
    expect(getQualityMenuRow(menuTrack, "sq", loaded, files, t).badges).toEqual(["downloaded"]);
    expect(getQualityMenuRow(menuTrack, "lq", loaded, files, t).badges).toEqual(["cached"]);
    expect(getQualityMenuRow(menuTrack, "lossless", { level: null }, files, t).badges).toEqual([]);
  });

  it("YTM 的选流偏好独立于已加载规格及本地文件徽标", () => {
    const track = {
      ...menuTrack,
      source: "ytmusic",
      qualitySizes: { hq: 0, sq: 42 },
      qualitySpecs: { sq: decoded },
    } as const;
    const files = {
      downloaded: new Set<QualityLevel>(["sq"]),
      cached: new Set<QualityLevel>(["sq"]),
    };
    expect(getTrackQualityLevels(track, "desc")).toEqual(["hq", "sq", "lq"]);
    expect(getQualityMenuRow(track, "sq", { level: "sq", quality: decoded }, files, t)).toEqual({
      badges: [],
    });
    const fromTrack = { ...decoded, container: undefined, bitRate: 0 };
    const fromDetail = { ...decoded, codec: "unknown", sampleRate: 0 };
    const loadedQuality = getLoadedAudioQuality(fromTrack, fromDetail);
    expect(loadedQuality).toEqual({ ...decoded, level: undefined });
    expect(getPlaybackQualityLabel("ytmusic", loadedQuality, "hq")).toBe("OPUS");
    expect(getPlaybackQualityLabel("ytmusic", undefined, "hq")).toBeUndefined();
    expect(getPlaybackQualityLabel("ytmusic", { ...decoded, codec: "unknown" }, null)).toBe("WEBM");
    expect(getAudioQualityFields(decoded, t)).toEqual([
      { key: "codec", value: "OPUS" },
      { key: "container", value: "WEBM" },
      { key: "sampleRate", value: "48.0 kHz" },
      { key: "bitRate", value: "128 kbps" },
      { key: "channels", value: "quality.stereo · 2" },
    ]);
    expect(
      getAudioQualityFields({ ...decoded, container: undefined, bitRate: 0 }, t).map(
        ({ key }) => key,
      ),
    ).toEqual(["codec", "sampleRate", "channels"]);
  });
});

vi.mock("@/services/download/resolver", () => ({ initDownloadResolver: () => () => {} }));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ system: { cache: { songCache: { enabled: true } } } }),
}));

describe("音质文件状态", () => {
  it("打开时校验 DB 实得档位，重新打开时拒绝未验证的文件", async () => {
    setActivePinia(createPinia());
    const scope = effectScope();
    const open = ref(false);
    const task: DownloadTask = {
      taskId: "done",
      track: menuTrack,
      qualityLevel: "hi-res",
      resolvedQualityLevel: "hq",
      status: "done",
      createdAt: 0,
      received: 42,
      total: 42,
      filePath: "song.mp3",
    };
    const lookup = vi.fn<Window["api"]["download"]["lookup"]>();
    lookup.mockResolvedValueOnce({
      filePath: "song.mp3",
      fileSize: 42,
      resolvedQualityLevel: "hq",
    });
    lookup.mockResolvedValue({ filePath: "legacy.mp3", fileSize: 42 });
    vi.stubGlobal("api", {
      download: {
        list: async () => [task],
        lookup,
        onState: () => () => {},
        onProgress: () => () => {},
      },
    });
    try {
      const levels = scope.run(() =>
        useDownloadedQualityLevels(ref(menuTrack), open, ref(["hi-res", "hq"])),
      )!;
      expect(lookup).not.toHaveBeenCalled();
      open.value = true;
      await vi.waitFor(() => expect([...levels.value]).toEqual(["hq"]));
      expect(lookup).toHaveBeenCalledExactlyOnceWith({
        source: "netease",
        id: "menu",
        qualityLevel: "hq",
      });
      const store = useDownloadStore();
      store.historyTasks = [
        ...store.historyTasks,
        { ...task, taskId: "unrelated", track: { ...menuTrack, id: "102" } },
      ];
      await nextTick();
      expect(lookup).toHaveBeenCalledTimes(1);
      open.value = false;
      await nextTick();
      expect(levels.value.size).toBe(0);
      open.value = true;
      await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
      expect(levels.value.size).toBe(0);
    } finally {
      scope.stop();
      vi.unstubAllGlobals();
    }
  });

  it("缓存使用验证键，忽略换曲后的迟到命中和 YTM 偏好键", async () => {
    const scope = effectScope();
    const current = ref<Track | null>(null);
    let hit!: (path: string) => void;
    const lookup = vi.fn((key: string) =>
      key === "verified:o:netease:menu:hq"
        ? new Promise((resolve) => {
            hit = resolve;
          })
        : Promise.resolve(key === "verified:o:kugou:hash:album-audio:lq" ? "exact.bin" : null),
    );
    vi.stubGlobal("api", { cache: { song: { lookup } } });
    try {
      const levels = scope.run(() =>
        useCachedQualityLevels(current, ref(true), ref(["hq", "lq"])),
      )!;
      expect(lookup).not.toHaveBeenCalled();
      current.value = menuTrack;
      await nextTick();
      expect(lookup.mock.calls).toEqual([
        ["verified:o:netease:menu:hq"],
        ["verified:o:netease:menu:lq"],
      ]);
      current.value = { ...menuTrack, title: "目录标题更新" };
      await nextTick();
      expect(lookup).toHaveBeenCalledTimes(2);
      current.value = { ...menuTrack, source: "kugou", id: "hash", extId: "album-audio" };
      await vi.waitFor(() => expect([...levels.value]).toEqual(["lq"]));
      hit("stale.bin");
      await nextTick();
      expect([...levels.value]).toEqual(["lq"]);
      expect(lookup).toHaveBeenCalledWith("verified:o:kugou:hash:album-audio:lq");
      current.value = { ...menuTrack, source: "ytmusic" };
      await nextTick();
      expect(levels.value.size).toBe(0);
      expect(lookup).toHaveBeenCalledTimes(4);
    } finally {
      scope.stop();
      vi.unstubAllGlobals();
    }
  });
});
