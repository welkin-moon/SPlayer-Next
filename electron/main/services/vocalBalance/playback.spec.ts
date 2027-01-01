import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SAMPLE_RATE } from "./windows";

const mocks = vi.hoisted(() => ({
  pushVocalSegment: vi.fn(() => true),
  setVocalBalance: vi.fn(),
  separate: vi.fn(),
  close: vi.fn(),
  streams: new Map<string, Float32Array>(),
}));

vi.mock("@main/services/engine", () => ({
  getEngine: () => ({
    VocalAnalysisReader: class {
      private cursor: number;
      private readonly data: Float32Array;
      public readonly fileOrigin = 0;

      constructor(source: string, startFrame: number) {
        this.data = mocks.streams.get(source) ?? new Float32Array(0);
        this.cursor = Math.max(0, startFrame);
      }

      async read(frames: number): Promise<Float32Array> {
        const totalFrames = Math.floor(this.data.length / 2);
        const start = Math.min(this.cursor, totalFrames);
        const end = Math.min(start + frames, totalFrames);
        this.cursor = end;
        return this.data.slice(start * 2, end * 2);
      }

      cancel = vi.fn();
    },
  }),
}));
vi.mock("@main/utils/logger", () => ({
  playerLog: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));
vi.mock("@main/utils/paths", () => ({ vocalModelDir: "model" }));
vi.mock("./model", () => ({
  createVocalSeparator: () => ({ separate: mocks.separate, close: mocks.close }),
}));

const createMockPlayer = (source: string) =>
  ({
    setVocalBalance: mocks.setVocalBalance,
    pushVocalSegment: mocks.pushVocalSegment,
    getStatus: () => ({ state: "playing" }),
    getSpeed: () => 1,
    getVocalBalancePosition: () => ({ source, generation: 7, position: 0 }),
  }) as unknown as import("@splayer/audio-engine").AudioPlayer;

describe("vocalBalance 伴奏轨同步分片引擎", () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.clearAllMocks();
    mocks.streams.clear();
  });

  it("正偏移伴奏下不调用 AI 模型，并正确投递 vocals = M - g * I 与 reference = M", async () => {
    const frames = 200;
    const offsetFrames = 20;
    const gain = 2.0;

    // 构造主轨 M = 0.5（伴奏基底）+ 0.25（人声）= 0.75；伴奏轨在 +20 帧后为 0.25（乘以 gain=2.0 得 0.5）
    const main = new Float32Array(frames * 2);
    const inst = new Float32Array((frames + offsetFrames) * 2);
    for (let f = 0; f < frames; f++) {
      main[f * 2] = 0.75;
      main[f * 2 + 1] = -0.6;
      inst[(f + offsetFrames) * 2] = 0.25;
      inst[(f + offsetFrames) * 2 + 1] = -0.2;
    }
    mocks.streams.set("main.flac", main);
    mocks.streams.set("inst.flac", inst);

    const { setVocalInstrumental, setVocalSourceMode, setVocalTarget } = await import("./playback");
    setVocalInstrumental({ source: "inst.flac", offsetFrames, gain });
    setVocalSourceMode("instrumental");
    setVocalTarget(createMockPlayer("main.flac"), -1);

    await setImmediate();
    await setImmediate();

    expect(mocks.separate).not.toHaveBeenCalled();
    expect(mocks.pushVocalSegment).toHaveBeenCalledOnce();
    const [gen, start, vocals, reference] = mocks.pushVocalSegment.mock.calls[0] as unknown as [
      number,
      number,
      Float32Array,
      Float32Array,
    ];
    expect(gen).toBe(7);
    expect(start).toBe(0);
    expect(vocals.length).toBe(frames * 2);
    expect(reference.length).toBe(frames * 2);
    // 左声道：0.75 - 2.0 * 0.25 = 0.25；右声道：-0.6 - 2.0 * (-0.2) = -0.2
    expect(vocals[0]).toBeCloseTo(0.25, 5);
    expect(vocals[1]).toBeCloseTo(-0.2, 5);
    // 原生 VocalBalance 在 balance=-1 时输出 full - voice = reference - vocals = g * I
    expect(reference[0] - vocals[0]).toBeCloseTo(0.5, 5);
    expect(reference[1] - vocals[1]).toBeCloseTo(-0.4, 5);
  });

  it("负偏移伴奏在曲首前导区自动补零，并从伴奏 0 帧精准衔接", async () => {
    const frames = 100;
    const offsetFrames = -10; // 主轨前 10 帧伴奏尚未开始，主轨第 10 帧对应伴奏第 0 帧
    const main = new Float32Array(frames * 2).fill(0.8);
    const inst = new Float32Array(frames * 2).fill(0.5);
    mocks.streams.set("main.wav", main);
    mocks.streams.set("inst.wav", inst);

    const { setVocalInstrumental, setVocalSourceMode, setVocalTarget } = await import("./playback");
    setVocalInstrumental({ source: "inst.wav", offsetFrames, gain: 1.0 });
    setVocalSourceMode("instrumental");
    setVocalTarget(createMockPlayer("main.wav"), -0.7);

    await setImmediate();
    await setImmediate();

    expect(mocks.pushVocalSegment).toHaveBeenCalledOnce();
    const [, , vocals] = mocks.pushVocalSegment.mock.calls[0] as unknown as [
      number,
      number,
      Float32Array,
      Float32Array,
    ];
    // 前 10 帧伴奏补零 -> vocals == main == 0.8
    expect(vocals[0]).toBeCloseTo(0.8, 5);
    expect(vocals[9 * 2]).toBeCloseTo(0.8, 5);
    // 第 10 帧起衔接伴奏第 0 帧 -> vocals == 0.8 - 0.5 = 0.3
    expect(vocals[10 * 2]).toBeCloseTo(0.3, 5);
    expect(vocals[99 * 2]).toBeCloseTo(0.3, 5);
    expect(SAMPLE_RATE).toBe(44_100);
  });
});
