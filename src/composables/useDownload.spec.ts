import { describe, expect, it } from "vitest";
import type { Track } from "@shared/types/player";
import { buildDownloadQualityItems } from "./useDownload";

describe("下载音质菜单构建", () => {
  it("网易云曲目包含高阶母带档位并在已知体积时附带格式化大小提示", () => {
    const track: Track = {
      id: "100",
      source: "netease",
      title: "歌曲",
      artists: [],
      duration: 210000,
      qualitySizes: {
        "hi-res": 44_564_480,
        lossless: 31_457_280,
        hq: 8_388_608,
      },
    };
    const items = buildDownloadQualityItems("跟随默认", "download:", track);
    expect(items[0]).toEqual({ key: "download:", label: "跟随默认" });
    expect(items.find((item) => item.key === "download:jymaster")).toEqual({
      key: "download:jymaster",
      label: "Master",
    });
    expect(items.find((item) => item.key === "download:hi-res")).toEqual({
      key: "download:hi-res",
      label: "Hi-Res",
      hint: "42.5 MB",
    });
    expect(items.find((item) => item.key === "download:lossless")).toEqual({
      key: "download:lossless",
      label: "Lossless",
      hint: "30.0 MB",
    });
    expect(items.find((item) => item.key === "download:lq")?.hint).toBeUndefined();
  });

  it("酷狗只展示可区分的四档，QQ 保留五档", () => {
    const kugouTrack: Track = {
      id: "hash123",
      source: "kugou",
      title: "酷狗歌曲",
      artists: [],
      duration: 200000,
      qualitySizes: { lossless: 26_214_400 },
    };
    const items = buildDownloadQualityItems("跟随默认", "download:", kugouTrack);
    expect(items.map((item) => item.key)).toEqual([
      "download:",
      "download:hi-res",
      "download:lossless",
      "download:hq",
      "download:lq",
    ]);
    expect(items.find((item) => item.key === "download:lossless")?.hint).toBe("25.0 MB");
    expect(
      buildDownloadQualityItems("跟随默认", "download:", { ...kugouTrack, source: "qqmusic" }).map(
        (item) => item.key,
      ),
    ).toContain("download:sq");
  });
});
