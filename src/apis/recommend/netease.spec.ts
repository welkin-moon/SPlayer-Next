import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  daily: vi.fn(),
  heart: vi.fn(),
  fm: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/apis/netease", () => ({
  netease: {
    recommend_songs: mocks.daily,
    playmode_intelligence: mocks.heart,
    personal_fm: mocks.fm,
  },
}));
vi.mock("@/apis/song/neteaseMaster", () => ({
  withVerifiedNeteaseMaster: mocks.verify,
}));

import { fetchDailySongs, fetchHeartModeList, fetchPersonalFm } from "./netease";

const song = {
  id: 524148277,
  name: "彩虹",
  dt: 308780,
  hr: { sr: 96000, br: 2400000, size: 65_000_000 },
};

describe("网易云首页及推荐列表的最高音质标记", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.verify.mockImplementation(async (tracks: Array<{ id: string }>) =>
      tracks.map((track) => ({ ...track, availableMaster: true })),
    );
  });

  it("每日推荐歌曲也进行账号可用母带验证，不再只展示目录 Hi-Res", async () => {
    mocks.daily.mockResolvedValue({ data: { dailySongs: [song] } });
    const result = await fetchDailySongs();
    expect(mocks.verify).toHaveBeenCalledOnce();
    expect(mocks.verify.mock.calls[0]![0][0]).toMatchObject({ id: "524148277", source: "netease" });
    expect(result[0]).toMatchObject({ id: "524148277", availableMaster: true });
  });

  it("心动模式候选队列补充最高母带校验", async () => {
    mocks.heart.mockResolvedValue({ data: [{ songInfo: song }] });
    const result = await fetchHeartModeList("524148277", "12345");
    expect(mocks.verify).toHaveBeenCalledOnce();
    expect(result[0]?.availableMaster).toBe(true);
  });

  it("私人 FM 的取歌路径不等待额外母带探测，避免增加连续播放延迟", async () => {
    mocks.fm.mockResolvedValue({ data: [song] });
    const result = await fetchPersonalFm();
    expect(result).toHaveLength(1);
    expect(mocks.verify).not.toHaveBeenCalled();
  });
});
