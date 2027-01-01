import { describe, expect, it } from "vitest";
import type { Track } from "@shared/types/player";
import { buildBatchDownloadQualityItems, buildDownloadQualityItems } from "./useDownload";

describe("下载音质菜单构建", () => {
  it("网易云曲目包含高阶母带档位、按 bit-kHz-声道 展示并在已知体积时附带大小提示", () => {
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
    const items = buildDownloadQualityItems("跟随默认", "download:", track, "jymaster");
    expect(items[0]).toEqual({ key: "download:", label: "跟随默认", hint: "24-192-2.0" });
    expect(items.find((item) => item.key === "download:jymaster")).toEqual({
      key: "download:jymaster",
      label: "24-192-2.0",
    });
    expect(items.find((item) => item.key === "download:hi-res")).toEqual({
      key: "download:hi-res",
      label: "24-96-2.0",
      hint: "42.5 MB",
    });
    expect(items.find((item) => item.key === "download:sky")).toEqual({
      key: "download:sky",
      label: "16-48-5.1",
    });
    expect(items.find((item) => item.key === "download:lossless")).toEqual({
      key: "download:lossless",
      label: "16-44.1-2.0",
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

  it("批量下载菜单按选中曲目来源收敛档位并展示默认音质提示", () => {
    const qqTrack: Track = {
      id: "qq1",
      source: "qqmusic",
      title: "QQ 歌曲",
      artists: [],
      duration: 180000,
    };
    const ncmTrack: Track = {
      id: "ncm1",
      source: "netease",
      title: "网易云歌曲",
      artists: [],
      duration: 180000,
    };
    const qqItems = buildBatchDownloadQualityItems("跟随默认", [qqTrack], undefined, "", "jymaster");
    expect(qqItems[0]).toEqual({ key: "", label: "跟随默认", hint: "24-96-2.0" });
    expect(qqItems.map((item) => item.key)).toEqual([
      "",
      "hi-res",
      "lossless",
      "hq",
      "sq",
      "lq",
    ]);

    const mixedItems = buildBatchDownloadQualityItems(
      "跟随默认",
      [qqTrack, ncmTrack],
      undefined,
      "downloadAll:",
      "jymaster",
    );
    expect(mixedItems[0]).toEqual({
      key: "downloadAll:",
      label: "跟随默认",
      hint: "24-192-2.0",
    });
    expect(mixedItems.map((item) => item.key)).toContain("downloadAll:jymaster");
    expect(mixedItems.map((item) => item.key)).toContain("downloadAll:hi-res");
    expect(mixedItems.map((item) => item.key)).toContain("downloadAll:sky");
  });
});
