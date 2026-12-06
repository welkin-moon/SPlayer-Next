import { describe, expect, it } from "vitest";
import type { AudioQuality, Track } from "@shared/types/player";
import {
  formatBitDepth,
  formatBitRate,
  formatChannels,
  formatQualitySizeHint,
  formatSampleRate,
  getAvailableQualityLevels,
  getEffectiveQualityLevel,
  getHighestKnownQualityLabel,
  getHighestKnownQualityLevel,
  getQualityFullLabel,
  getQualityLabel,
  getQualityLevel,
  getTrackFileSize,
  isLosslessQuality,
  mapNeteaseLevelToQuality,
  normalizePersistedQualityLevel,
  ONLINE_QUALITY_LEVELS,
  PLUGIN_QUALITY_ORDER,
  QUALITY_LEVELS_DESC,
  toPluginQuality,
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

  it("在线音质档位按升序与降序对称排列", () => {
    expect(ONLINE_QUALITY_LEVELS).toEqual([
      "lq",
      "sq",
      "hq",
      "lossless",
      "hi-res",
      "jyeffect",
      "sky",
      "vivid",
      "jymaster",
    ]);
    expect(QUALITY_LEVELS_DESC).toEqual([...ONLINE_QUALITY_LEVELS].reverse());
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
    expect(getQualityLabel(master)).toBe("Master");
    expect(getQualityFullLabel(master)).toBe("Master");
    expect(isLosslessQuality(master)).toBe(true);

    expect(getQualityLevel(lossySky)).toBe("sky");
    expect(getQualityLabel(lossySky)).toBe("Sky");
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
    expect(getHighestKnownQualityLabel(track)).toBe("Hi-Res");
    expect(getHighestKnownQualityLabel({ ...track, availableMaster: true })).toBe("Master");
  });

  it("当前确实在播放 Master 的歌曲可以显示 Master，即使没有歌单探测", () => {
    expect(
      getHighestKnownQualityLabel({ ...base, quality: { ...base.quality, level: "jymaster" } }),
    ).toBe("Master");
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
