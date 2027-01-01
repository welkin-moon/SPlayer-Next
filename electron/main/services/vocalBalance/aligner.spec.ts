import { describe, expect, it, vi } from "vitest";
import { alignInstrumentalPcm, downmixStereoToMono, fftInPlace } from "./aligner";

vi.mock("@main/services/engine", () => ({ getEngine: vi.fn() }));

const SR = 44_100;

/** 确定性伪随机信号（模拟宽带音乐伴奏基底，不同曲目/人声具备独立基频与节奏） */
const makeMusicSignal = (
  frames: number,
  seed: number,
  baseFreq = 110,
  tempoHz = 2.1,
): Float32Array => {
  const out = new Float32Array(frames);
  let state = seed >>> 0;
  for (let i = 0; i < frames; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const white = (state / 0xffffffff) * 2 - 1;
    const t = i / SR;
    const beat = 0.55 + 0.45 * Math.sin(2 * Math.PI * tempoHz * t + (seed % 7));
    const tone =
      0.35 * Math.sin(2 * Math.PI * baseFreq * t + 0.4 * Math.sin(2 * Math.PI * 0.5 * t));
    out[i] = (0.35 * white + tone) * beat;
  }
  return out;
};

/** 对信号施加整数帧延迟：out[n + offset] = src[n] */
const shiftSignal = (src: Float32Array, offsetFrames: number, scale = 1): Float32Array => {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const srcIdx = i - offsetFrames;
    if (srcIdx >= 0 && srcIdx < src.length) {
      out[i] = src[srcIdx] * scale;
    }
  }
  return out;
};

describe("alignInstrumentalPcm 自动对轨", () => {
  it("FFT 正逆变换能够无损还原信号", () => {
    const n = 256;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    const expected = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      re[i] = Math.sin((2 * Math.PI * 7 * i) / n) + 0.5 * Math.cos((2 * Math.PI * 23 * i) / n);
      expected[i] = re[i];
    }
    fftInPlace(re, im, false);
    fftInPlace(re, im, true);
    for (let i = 0; i < n; i++) {
      expect(re[i]).toBeCloseTo(expected[i], 9);
      expect(im[i]).toBeCloseTo(0, 9);
    }
  });

  it("正偏移伴奏（伴奏晚开始 +357.5 ms）叠加高响度人声与增益差，仍可采样级对齐", () => {
    const frames = 8 * SR;
    const backing = makeMusicSignal(frames, 12345, 110, 2.1);
    const vocals = makeMusicSignal(frames, 99991, 440, 3.3);
    const main = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      main[i] = backing[i] + 1.15 * vocals[i];
    }
    // 伴奏延迟 15766 帧（约 +357.51 ms），幅值 0.8 倍（即 main ≈ 1.25 * inst + vocals）
    const trueOffset = 15_766;
    const inst = shiftSignal(backing, trueOffset, 0.8);

    const res = alignInstrumentalPcm(main, inst, { sampleRate: SR });
    expect(res.matched).toBe(true);
    expect(Math.abs(res.offsetFrames - trueOffset)).toBeLessThanOrEqual(1);
    expect(res.gain).toBeCloseTo(1.25, 1);
    expect(res.confidence).toBeGreaterThan(0.5);
  });

  it("负偏移伴奏（伴奏早开始 -214.3 ms）也能准确对齐", () => {
    const frames = 8 * SR;
    const backing = makeMusicSignal(frames, 54321, 98, 1.9);
    const vocals = makeMusicSignal(frames, 77777, 392, 2.8);
    const main = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      main[i] = backing[i] + 0.9 * vocals[i];
    }
    const trueOffset = -9_451;
    const inst = shiftSignal(backing, trueOffset, 1.1);

    const res = alignInstrumentalPcm(main, inst, { sampleRate: SR });
    expect(res.matched).toBe(true);
    expect(Math.abs(res.offsetFrames - trueOffset)).toBeLessThanOrEqual(1);
    expect(res.gain).toBeCloseTo(1 / 1.1, 1);
  });

  it("反相母带伴奏可自动识别负增益并保持相位一致", () => {
    const frames = 6 * SR;
    const backing = makeMusicSignal(frames, 31415, 123, 2.2);
    const vocals = makeMusicSignal(frames, 27182, 523, 3.7);
    const main = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      main[i] = backing[i] + 0.7 * vocals[i];
    }
    const trueOffset = 4_123;
    const inst = shiftSignal(backing, trueOffset, -1.0);

    const res = alignInstrumentalPcm(main, inst, { sampleRate: SR });
    expect(res.matched).toBe(true);
    expect(Math.abs(res.offsetFrames - trueOffset)).toBeLessThanOrEqual(1);
    expect(res.gain).toBeCloseTo(-1.0, 1);
  });

  it("完全不同的歌曲或翻唱版本会被判定为不匹配", () => {
    const frames = 6 * SR;
    const main = makeMusicSignal(frames, 11111, 110, 2.1);
    const unrelated = makeMusicSignal(frames, 88888, 147, 2.7);

    const res = alignInstrumentalPcm(main, unrelated, { sampleRate: SR });
    expect(res.matched).toBe(false);
    expect(res.confidence).toBeLessThan(0.24);
  });

  it("downmixStereoToMono 正确平均左右声道", () => {
    const stereo = new Float32Array([0.2, 0.6, -0.4, 0.4]);
    const mono = downmixStereoToMono(stereo);
    expect(mono.length).toBe(2);
    expect(mono[0]).toBeCloseTo(0.4, 6);
    expect(mono[1]).toBeCloseTo(0.0, 6);
  });
});
