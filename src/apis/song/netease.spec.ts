import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
import { ErrorCode } from "@shared/types/errors";

const mocks = vi.hoisted(() => ({
  neteaseCall: vi.fn(),
  songUrl: vi.fn(),
  songDownloadUrl: vi.fn(),
}));

vi.mock("@/apis/netease", () => ({
  neteaseCall: mocks.neteaseCall,
  netease: {
    song_detail: vi.fn(),
    song_url: mocks.songUrl,
    song_download_url: mocks.songDownloadUrl,
  },
}));

import {
  classifyNeteasePlayUrl,
  getNeteaseFallbackChain,
  getNeteasePlaybackFallbackChain,
  mapNeteaseLevelToQuality,
  resolveNeteaseDownloadUrl,
  resolveNeteaseUrl,
} from "./netease";

const sampleTrack: Track = {
  id: "123456",
  source: "netease",
  title: "测试歌曲",
  artists: [],
  duration: 200000,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("网易云真实播放失败时的音质降级", () => {
  it("保留原有取址策略，音频加载失败时还可降至 SQ/LQ", () => {
    expect(getNeteaseFallbackChain("hq")).toEqual(["hq"]);
    expect(getNeteasePlaybackFallbackChain("hq")).toEqual(["hq", "sq", "lq"]);
    expect(getNeteasePlaybackFallbackChain("master" as never)).toEqual([
      "jymaster",
      "hi-res",
      "lossless",
      "hq",
      "sq",
      "lq",
    ]);
    expect(getNeteasePlaybackFallbackChain("lq")).toEqual(["lq"]);
    expect(getNeteasePlaybackFallbackChain("hi-res")).toEqual([
      "hi-res",
      "lossless",
      "hq",
      "sq",
      "lq",
    ]);
  });
});
describe("网易云音质映射与降级链", () => {
  it("双向映射网易云高阶音质标识并忽略原型键", () => {
    expect(mapNeteaseLevelToQuality("jymaster")).toBe("jymaster");
    expect(mapNeteaseLevelToQuality("vivid")).toBe("vivid");
    expect(mapNeteaseLevelToQuality("sky")).toBe("sky");
    expect(mapNeteaseLevelToQuality("jyeffect")).toBe("jyeffect");
    expect(mapNeteaseLevelToQuality("hires")).toBe("hi-res");
    expect(mapNeteaseLevelToQuality("standard")).toBe("lq");
    expect(mapNeteaseLevelToQuality("unknown")).toBeUndefined();
    expect(mapNeteaseLevelToQuality("constructor")).toBeUndefined();
  });

  it("生成正确的网易云自动降级序列", () => {
    expect(getNeteaseFallbackChain("jymaster")).toEqual(["jymaster", "hi-res", "lossless", "hq"]);
    expect(getNeteaseFallbackChain("master" as never)).toEqual([
      "jymaster",
      "hi-res",
      "lossless",
      "hq",
    ]);
    expect(getNeteaseFallbackChain("sky")).toEqual(["sky", "jyeffect", "hi-res", "lossless", "hq"]);
    expect(getNeteaseFallbackChain("hq")).toEqual(["hq"]);
  });

  it("从 song/url 响应提取实际档位与文件大小", () => {
    expect(
      classifyNeteasePlayUrl({
        url: "https://music.example/master.flac",
        level: "jymaster",
        size: 120_000_000,
        freeTrialInfo: null,
      }),
    ).toEqual({
      available: true,
      url: "https://music.example/master.flac",
      isTrial: false,
      level: "jymaster",
      size: 120_000_000,
    });
  });
});

describe("网易云高阶音质自动降级", () => {
  it("超清母带无权益返回空地址时自动降级到无损", async () => {
    mocks.neteaseCall
      .mockResolvedValueOnce({ data: [{ url: null, fee: 1 }] })
      .mockResolvedValueOnce({ data: [{ url: null, fee: 1 }] })
      .mockResolvedValueOnce({
        data: [
          {
            url: "https://music.example/lossless.flac",
            level: "lossless",
            size: 35_000_000,
            freeTrialInfo: null,
          },
        ],
      });

    const result = await resolveNeteaseUrl(sampleTrack, "jymaster");
    expect(result).toEqual({
      available: true,
      url: "https://music.example/lossless.flac",
      isTrial: false,
      level: "lossless",
      size: 35_000_000,
    });
    expect(mocks.neteaseCall.mock.calls.map((call) => call[1].level)).toEqual([
      "jymaster",
      "hires",
      "lossless",
    ]);
  });

  it("高阶音质 VIP 失败且低档仅返回试听时保留 VIP 分类失败原因", async () => {
    mocks.neteaseCall
      .mockResolvedValueOnce({ data: [{ url: null, fee: 1 }] })
      .mockResolvedValueOnce({
        data: [
          {
            url: "https://music.example/trial.mp3",
            level: "exhigh",
            size: 1_200_000,
            freeTrialInfo: { start: 0, end: 30 },
          },
        ],
      });

    const result = await resolveNeteaseUrl(sampleTrack, "lossless");
    expect(result).toEqual({
      available: true,
      url: "https://music.example/trial.mp3",
      isTrial: true,
      level: "hq",
      size: 1_200_000,
      fallbackErrorCode: ErrorCode.NETEASE_VIP_REQUIRED,
    });
  });

  it("低档降级请求网络异常时保留已命中的高档试听地址", async () => {
    mocks.neteaseCall
      .mockResolvedValueOnce({
        data: [
          {
            url: "https://music.example/trial.mp3",
            level: "lossless",
            size: 1_500_000,
            freeTrialInfo: { start: 0, end: 30 },
          },
        ],
      })
      .mockRejectedValueOnce(new Error("network timeout"));

    const result = await resolveNeteaseUrl(sampleTrack, "lossless");
    expect(result).toEqual({
      available: true,
      url: "https://music.example/trial.mp3",
      isTrial: true,
      level: "lossless",
      size: 1_500_000,
    });
  });

  it("后续档位返回通用不可用时不覆盖先前的 VIP 权限错误", async () => {
    mocks.neteaseCall
      .mockResolvedValueOnce({ data: [{ url: null, fee: 1 }] })
      .mockResolvedValueOnce({ data: [{ url: null, fee: 0 }] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [{ url: null }] });

    const result = await resolveNeteaseUrl(sampleTrack, "jymaster");
    expect(result).toEqual({
      available: false,
      errorCode: ErrorCode.NETEASE_VIP_REQUIRED,
    });
  });

  it("请求完成后 shouldContinue 变为 false 时立即返回取消态且不触发会话恢复", async () => {
    let active = true;
    const validate = vi.fn().mockResolvedValue(true);
    mocks.neteaseCall.mockImplementationOnce(async () => {
      active = false;
      return { data: [{ url: null, fee: 1 }] };
    });

    const result = await resolveNeteaseUrl(
      sampleTrack,
      "sky",
      { authenticated: true, validate },
      () => active,
    );
    expect(mocks.neteaseCall).toHaveBeenCalledTimes(1);
    expect(validate).not.toHaveBeenCalled();
    expect(result).toEqual({ available: false, cancelled: true });
  });

  it("默认下载模式先尝试官方下载接口再回落播放接口，拒绝试听片段并沿降级链命中有效音源", async () => {
    mocks.songDownloadUrl
      .mockResolvedValueOnce({ data: { url: null } })
      .mockResolvedValueOnce({ data: { url: null } });
    mocks.songUrl
      .mockResolvedValueOnce({
        data: [
          {
            url: "https://music.example/trial.mp3",
            type: "mp3",
            size: 1_000_000,
            freeTrialInfo: { start: 0, end: 30 },
          },
        ],
      })
      .mockResolvedValueOnce({
        data: [
          {
            url: "https://music.example/hires.flac",
            type: "flac",
            size: 72_000_000,
            freeTrialInfo: null,
          },
        ],
      });

    const result = await resolveNeteaseDownloadUrl(sampleTrack, "jymaster", false);
    expect(result).toEqual({
      url: "https://music.example/hires.flac",
      format: "flac",
      size: 72_000_000,
    });
    expect(mocks.songDownloadUrl.mock.calls.map((call) => call[0].level)).toEqual([
      "jymaster",
      "hires",
    ]);
    expect(mocks.songUrl.mock.calls.map((call) => call[0].level)).toEqual(["jymaster", "hires"]);
  });

  it("模拟播放下载在目标高阶音质不可用时跳过下载接口并按降级链回落", async () => {
    mocks.songUrl.mockResolvedValueOnce({ data: [{ url: null }] }).mockResolvedValueOnce({
      data: [
        {
          url: "https://music.example/hires.flac",
          type: "flac",
          size: 62_000_000,
          freeTrialInfo: null,
        },
      ],
    });

    const result = await resolveNeteaseDownloadUrl(sampleTrack, "jymaster", true);
    expect(result).toEqual({
      url: "https://music.example/hires.flac",
      format: "flac",
      size: 62_000_000,
    });
    expect(mocks.songDownloadUrl).not.toHaveBeenCalled();
    expect(mocks.songUrl.mock.calls.map((call) => call[0].level)).toEqual(["jymaster", "hires"]);
  });
});
