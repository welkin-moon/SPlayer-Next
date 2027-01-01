import { getEngine } from "@main/services/engine";
import { SAMPLE_RATE } from "./windows";

/** 粗对齐降采样倍率（44100 / 32 = 1378.125 Hz，覆盖低频鼓组与和声基频） */
const COARSE_DECIMATION = 32;
/** 粗对齐允许搜索的最大相对时差（秒） */
const MAX_LAG_SECONDS = 8;
/** 精对齐 FFT 分析片段长度（约 1.48 秒 @ 44.1 kHz） */
const FINE_SLICE_FRAMES = 65_536;
/** 精对齐围绕粗峰值的搜索半径（采样帧） */
const FINE_SEARCH_RADIUS = 256;
/** 最终时域最小二乘微调半径（采样帧） */
const REFINE_RADIUS = 12;
/** 主窗口分析时长（秒） */
const ANALYSIS_SECONDS = 18;
/** 优先避开前奏静音的默认分析起点（秒） */
const DEFAULT_PROBE_START_SECONDS = 12;
/** 第二验证窗口相对主窗口的偏移（秒），用于检测变速或不同母带漂移 */
const DRIFT_CHECK_GAP_SECONDS = 24;
/** 第二验证窗口分析时长（秒） */
const DRIFT_CHECK_SECONDS = 4;
/** 第二验证窗口允许的最大帧漂移（约 2.5 ms @ 44.1 kHz） */
const MAX_DRIFT_FRAMES = 110;
/** 判定为同版本伴奏的最低粗对齐峰值 Z-Score */
const MIN_COARSE_ZSCORE = 5.5;
/** 判定为同版本伴奏的最低精对齐峰值 Z-Score */
const MIN_FINE_ZSCORE = 6.5;
/** 判定为同版本伴奏的最低时域 Pearson 相关度绝对值 */
const MIN_CORRELATION = 0.24;
/** 伴奏增益夹紧范围，避免异常静音段导致增益发散 */
const MIN_ABS_GAIN = 0.35;
const MAX_ABS_GAIN = 2.5;

/** 自动对轨的完整分析结果 */
export interface InstrumentalAlignResult {
  /** 是否确认为同一版本的对应伴奏 */
  matched: boolean;
  /** 精确采样帧偏移（44.1 kHz；读取伴奏帧 = 主轨帧 + offsetFrames） */
  offsetFrames: number;
  /** 对应的毫秒偏移（保留两位小数） */
  offsetMs: number;
  /** 最小二乘最优增益（允许负值以自动修正反相母带） */
  gain: number;
  /** 波形相关度置信度（0 ~ 1） */
  confidence: number;
  /** 粗对齐 GCC-PHAT 峰值显著度 */
  coarseZScore: number;
  /** 精对齐 GCC-PHAT 峰值显著度 */
  fineZScore: number;
  /** 不匹配或失败时的原因标识 */
  reason?: string;
}

export interface AlignPcmOptions {
  /** 采样率，默认 44100 */
  sampleRate?: number;
  /** 最大搜索时差（秒），默认 8 */
  maxLagSeconds?: number;
  /** 若提供手动偏移（采样帧），跳过偏移搜索并直接在该位置估算增益与相关度 */
  manualOffsetFrames?: number;
}

export interface AlignSourcesOptions {
  /** 若提供手动偏移（毫秒），直接在该位置估算增益与相关度 */
  manualOffsetMs?: number;
  /** 取消信号 */
  signal?: AbortSignal;
}

/** 向上取整至 2 的整数次幂 */
const nextPow2 = (value: number): number => {
  let n = 1;
  while (n < value) n <<= 1;
  return n;
};

/**
 * 原地迭代 Radix-2 Cooley-Tukey FFT / IFFT
 * @param re - 实部数组（长度必须为 2 的幂）
 * @param im - 虚部数组（长度与 re 相同）
 * @param inverse - true 表示逆变换（自动除以 N）
 */
export const fftInPlace = (re: Float64Array, im: Float64Array, inverse = false): void => {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (sign * 2 * Math.PI) / len;
    const wStepRe = Math.cos(angle);
    const wStepIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      for (let j = 0; j < half; j++) {
        const uRe = re[i + j];
        const uIm = im[i + j];
        const k = i + j + half;
        const vRe = re[k] * wRe - im[k] * wIm;
        const vIm = re[k] * wIm + im[k] * wRe;
        re[i + j] = uRe + vRe;
        im[i + j] = uIm + vIm;
        re[k] = uRe - vRe;
        im[k] = uIm - vIm;
        const nextWRe = wRe * wStepRe - wIm * wStepIm;
        wIm = wRe * wStepIm + wIm * wStepRe;
        wRe = nextWRe;
      }
    }
  }
  if (inverse) {
    const scale = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= scale;
      im[i] *= scale;
    }
  }
};

/** 将交错立体声 PCM 混合为单声道 Float32Array */
export const downmixStereoToMono = (stereo: Float32Array): Float32Array => {
  const frames = Math.floor(stereo.length / 2);
  const mono = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    mono[i] = 0.5 * (stereo[i * 2] + stereo[i * 2 + 1]);
  }
  return mono;
};

/** 去直流并盒式平均降采样 */
const decimateMono = (mono: Float32Array, factor: number): Float64Array => {
  const outLen = Math.floor(mono.length / factor);
  const out = new Float64Array(outLen);
  let mean = 0;
  for (let i = 0; i < outLen; i++) {
    let sum = 0;
    const base = i * factor;
    for (let j = 0; j < factor; j++) sum += mono[base + j];
    const v = sum / factor;
    out[i] = v;
    mean += v;
  }
  if (outLen > 0) {
    mean /= outLen;
    for (let i = 0; i < outLen; i++) out[i] -= mean;
  }
  return out;
};

interface PeakCandidate {
  lag: number;
  value: number;
  zScore: number;
}

/**
 * 计算两段信号的正则化 GCC-PHAT 互相关，返回指定偏移范围内的前 K 个峰值
 * 约定：R[lag] = sum_n a[n] * b[n + lag]，当 b[n + delta] == a[n] 时在 lag = +delta 处取峰值
 */
const gccPhatPeaks = (
  a: Float64Array | Float32Array,
  b: Float64Array | Float32Array,
  minLag: number,
  maxLag: number,
  topK: number,
  minSeparation: number,
): PeakCandidate[] => {
  if (a.length === 0 || b.length === 0 || minLag > maxLag) return [];
  const n = nextPow2(a.length + b.length);
  const reA = new Float64Array(n);
  const imA = new Float64Array(n);
  const reB = new Float64Array(n);
  const imB = new Float64Array(n);
  for (let i = 0; i < a.length; i++) reA[i] = a[i];
  for (let i = 0; i < b.length; i++) reB[i] = b[i];

  fftInPlace(reA, imA, false);
  fftInPlace(reB, imB, false);

  // 计算交叉功率谱 G = conj(A) * B 及其平均幅值用于正则化，避免静音频点放大噪声
  const gRe = new Float64Array(n);
  const gIm = new Float64Array(n);
  const mags = new Float64Array(n);
  let magSum = 0;
  for (let k = 1; k < n; k++) {
    const cr = reA[k] * reB[k] + imA[k] * imB[k];
    const ci = reA[k] * imB[k] - imA[k] * reB[k];
    const mag = Math.hypot(cr, ci);
    gRe[k] = cr;
    gIm[k] = ci;
    mags[k] = mag;
    magSum += mag;
  }
  const avgMag = magSum / Math.max(1, n - 1);
  if (avgMag < 1e-12) return [];
  const reg = avgMag * 0.05 + 1e-12;
  gRe[0] = 0;
  gIm[0] = 0;
  for (let k = 1; k < n; k++) {
    const denom = mags[k] + reg;
    gRe[k] /= denom;
    gIm[k] /= denom;
  }

  fftInPlace(gRe, gIm, true);

  // 提取 [minLag, maxLag] 区间内的相关性绝对值（兼容反相伴奏母带）
  const span = maxLag - minLag + 1;
  const absVals = new Float64Array(span);
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < span; i++) {
    const lag = minLag + i;
    const idx = lag >= 0 ? lag : n + lag;
    const val = Math.abs(gRe[idx]);
    absVals[i] = val;
    sum += val;
    sumSq += val * val;
  }
  const mean = sum / span;
  const variance = Math.max(0, sumSq / span - mean * mean);
  const std = Math.sqrt(variance) || 1e-12;

  const picked: PeakCandidate[] = [];
  for (let k = 0; k < topK; k++) {
    let bestIdx = -1;
    let bestVal = -1;
    for (let i = 0; i < span; i++) {
      const lag = minLag + i;
      if (picked.some((p) => Math.abs(p.lag - lag) < minSeparation)) continue;
      if (absVals[i] > bestVal) {
        bestVal = absVals[i];
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const bestLag = minLag + bestIdx;
    // 计算排除峰值邻域后的背景 Z-Score，避免峰值自身拉高标准差
    let bgSum = 0;
    let bgSq = 0;
    let bgCount = 0;
    for (let i = 0; i < span; i++) {
      if (Math.abs(i - bestIdx) <= 4) continue;
      const v = absVals[i];
      bgSum += v;
      bgSq += v * v;
      bgCount++;
    }
    const bgMean = bgCount > 0 ? bgSum / bgCount : mean;
    const bgStd =
      bgCount > 1 ? Math.sqrt(Math.max(0, bgSq / bgCount - bgMean * bgMean)) || std : std;
    picked.push({
      lag: bestLag,
      value: bestVal,
      zScore: (bestVal - bgMean) / bgStd,
    });
  }
  return picked;
};

/** 评估指定采样帧偏移下的精确相关度与最小二乘增益 */
const evaluateOffset = (
  mainMono: Float32Array,
  instMono: Float32Array,
  offsetFrames: number,
  stride = 1,
): { correlation: number; gain: number; overlap: number } => {
  const startMain = Math.max(0, -offsetFrames);
  const endMain = Math.min(mainMono.length, instMono.length - offsetFrames);
  const overlap = endMain - startMain;
  if (overlap < 2048) return { correlation: 0, gain: 1, overlap: 0 };

  let dot = 0;
  let energyMain = 0;
  let energyInst = 0;
  for (let i = startMain; i < endMain; i += stride) {
    const m = mainMono[i];
    const s = instMono[i + offsetFrames];
    dot += m * s;
    energyMain += m * m;
    energyInst += s * s;
  }
  if (energyMain < 1e-9 || energyInst < 1e-9) {
    return { correlation: 0, gain: 1, overlap };
  }
  const correlation = dot / Math.sqrt(energyMain * energyInst);
  const rawGain = dot / energyInst;
  const absCorr = Math.abs(correlation);
  let gain = 1;
  if (absCorr >= 0.15 && Number.isFinite(rawGain)) {
    const sign = rawGain < 0 ? -1 : 1;
    gain = sign * Math.min(MAX_ABS_GAIN, Math.max(MIN_ABS_GAIN, Math.abs(rawGain)));
  }
  return { correlation, gain, overlap };
};

/** 在重叠区间内挑选能量最高的片段，避免静音桥段影响精对齐 */
const pickEnergeticSliceStart = (
  instMono: Float32Array,
  minStart: number,
  maxStart: number,
  sliceLen: number,
): number => {
  if (maxStart <= minStart) return minStart;
  const step = Math.max(4096, Math.floor(sliceLen / 4));
  let bestStart = minStart;
  let bestEnergy = -1;
  for (let start = minStart; start <= maxStart; start += step) {
    let energy = 0;
    const end = Math.min(instMono.length, start + sliceLen);
    for (let i = start; i < end; i += 16) {
      const v = instMono[i];
      energy += v * v;
    }
    if (energy > bestEnergy) {
      bestEnergy = energy;
      bestStart = start;
    }
  }
  return bestStart;
};

/**
 * 纯 PCM 两阶段自动对轨（粗降采样 GCC-PHAT + 全采样率精对齐 + 时域最小二乘微调）
 * @param mainMono - 主轨单声道 PCM（44.1 kHz）
 * @param instMono - 伴奏轨单声道 PCM（44.1 kHz）
 * @param options - 采样率、最大偏移搜索范围或手动偏移
 * @returns 精确帧偏移、匹配增益及置信度
 */
export const alignInstrumentalPcm = (
  mainMono: Float32Array,
  instMono: Float32Array,
  options: AlignPcmOptions = {},
): InstrumentalAlignResult => {
  const sampleRate = options.sampleRate ?? SAMPLE_RATE;
  const roundMs = (frames: number): number => Math.round((frames / sampleRate) * 1000 * 100) / 100;

  if (options.manualOffsetFrames != null) {
    const offsetFrames = Math.round(options.manualOffsetFrames);
    const { correlation, gain } = evaluateOffset(mainMono, instMono, offsetFrames);
    const confidence = Math.min(1, Math.abs(correlation));
    return {
      matched: true,
      offsetFrames,
      offsetMs: roundMs(offsetFrames),
      gain,
      confidence,
      coarseZScore: 0,
      fineZScore: 0,
    };
  }

  const minLen = Math.min(mainMono.length, instMono.length);
  if (minLen < sampleRate) {
    return {
      matched: false,
      offsetFrames: 0,
      offsetMs: 0,
      gain: 1,
      confidence: 0,
      coarseZScore: 0,
      fineZScore: 0,
      reason: "audio_too_short",
    };
  }

  // 检查双方均非静音
  let mainEnergy = 0;
  let instEnergy = 0;
  for (let i = 0; i < mainMono.length; i += 8) mainEnergy += mainMono[i] * mainMono[i];
  for (let i = 0; i < instMono.length; i += 8) instEnergy += instMono[i] * instMono[i];
  if (mainEnergy / mainMono.length < 1e-7 || instEnergy / instMono.length < 1e-7) {
    return {
      matched: false,
      offsetFrames: 0,
      offsetMs: 0,
      gain: 1,
      confidence: 0,
      coarseZScore: 0,
      fineZScore: 0,
      reason: "silent_audio",
    };
  }

  // 1. 粗对齐：32 倍降采样 + 正则化 GCC-PHAT
  const maxLagSec = options.maxLagSeconds ?? MAX_LAG_SECONDS;
  const maxLagFrames = Math.min(Math.floor(maxLagSec * sampleRate), Math.floor(minLen * 0.45));
  const decimatedMain = decimateMono(mainMono, COARSE_DECIMATION);
  const decimatedInst = decimateMono(instMono, COARSE_DECIMATION);
  const maxLagDecim = Math.max(1, Math.floor(maxLagFrames / COARSE_DECIMATION));
  const minSeparationDecim = Math.max(2, Math.floor((0.08 * sampleRate) / COARSE_DECIMATION));
  const coarsePeaks = gccPhatPeaks(
    decimatedMain,
    decimatedInst,
    -maxLagDecim,
    maxLagDecim,
    3,
    minSeparationDecim,
  );

  if (coarsePeaks.length === 0) {
    return {
      matched: false,
      offsetFrames: 0,
      offsetMs: 0,
      gain: 1,
      confidence: 0,
      coarseZScore: 0,
      fineZScore: 0,
      reason: "no_correlation",
    };
  }

  // 2. 精对齐：针对粗对齐前 3 候选在全采样率 44.1 kHz 下精确定位并选取最优相关峰
  let best:
    | {
        offsetFrames: number;
        correlation: number;
        gain: number;
        coarseZScore: number;
        fineZScore: number;
      }
    | undefined;

  for (const candidate of coarsePeaks) {
    const coarseOffset = candidate.lag * COARSE_DECIMATION;
    const overlapStartMain = Math.max(0, -coarseOffset + FINE_SEARCH_RADIUS);
    const overlapEndMain = Math.min(
      mainMono.length,
      instMono.length - coarseOffset - FINE_SEARCH_RADIUS,
    );
    const available = overlapEndMain - overlapStartMain;
    if (available < 4096) continue;

    const sliceLen = Math.min(FINE_SLICE_FRAMES, available);
    const instSliceStart = pickEnergeticSliceStart(
      instMono,
      overlapStartMain + coarseOffset,
      overlapEndMain + coarseOffset - sliceLen,
      sliceLen,
    );
    const mainSliceStart = instSliceStart - coarseOffset;
    const mainSlice = mainMono.subarray(mainSliceStart, mainSliceStart + sliceLen);
    const instSliceStartPadded = Math.max(0, instSliceStart - FINE_SEARCH_RADIUS);
    const instSliceEndPadded = Math.min(
      instMono.length,
      instSliceStart + sliceLen + FINE_SEARCH_RADIUS,
    );
    const instSlice = instMono.subarray(instSliceStartPadded, instSliceEndPadded);
    const padShift = instSliceStart - instSliceStartPadded;

    const finePeaks = gccPhatPeaks(
      mainSlice,
      instSlice,
      Math.max(0, padShift - FINE_SEARCH_RADIUS),
      Math.min(instSlice.length - 1, padShift + FINE_SEARCH_RADIUS),
      1,
      4,
    );
    if (finePeaks.length === 0) continue;

    const fineBaseOffset = coarseOffset + (finePeaks[0].lag - padShift);

    // 3. 时域最小二乘逐帧微调（±REFINE_RADIUS 帧，精确锁定残差最小点）
    let refinedOffset = fineBaseOffset;
    let bestEval = evaluateOffset(mainMono, instMono, fineBaseOffset, 2);
    for (let delta = -REFINE_RADIUS; delta <= REFINE_RADIUS; delta++) {
      if (delta === 0) continue;
      const candidateOffset = fineBaseOffset + delta;
      const ev = evaluateOffset(mainMono, instMono, candidateOffset, 2);
      if (Math.abs(ev.correlation) > Math.abs(bestEval.correlation)) {
        bestEval = ev;
        refinedOffset = candidateOffset;
      }
    }
    // 全样本再算一次精确增益与相关度
    const exactEval = evaluateOffset(mainMono, instMono, refinedOffset, 1);

    if (
      !best ||
      Math.abs(exactEval.correlation) > Math.abs(best.correlation) ||
      (Math.abs(Math.abs(exactEval.correlation) - Math.abs(best.correlation)) < 0.01 &&
        finePeaks[0].zScore > best.fineZScore)
    ) {
      best = {
        offsetFrames: refinedOffset,
        correlation: exactEval.correlation,
        gain: exactEval.gain,
        coarseZScore: candidate.zScore,
        fineZScore: finePeaks[0].zScore,
      };
    }
  }

  if (!best) {
    return {
      matched: false,
      offsetFrames: 0,
      offsetMs: 0,
      gain: 1,
      confidence: 0,
      coarseZScore: coarsePeaks[0].zScore,
      fineZScore: 0,
      reason: "no_overlap",
    };
  }

  const confidence = Math.min(1, Math.abs(best.correlation));
  const matched =
    best.coarseZScore >= MIN_COARSE_ZSCORE &&
    best.fineZScore >= MIN_FINE_ZSCORE &&
    confidence >= MIN_CORRELATION;

  return {
    matched,
    offsetFrames: best.offsetFrames,
    offsetMs: roundMs(best.offsetFrames),
    gain: best.gain,
    confidence,
    coarseZScore: best.coarseZScore,
    fineZScore: best.fineZScore,
    ...(matched ? {} : { reason: "version_mismatch" }),
  };
};

/** 通过原生 VocalAnalysisReader 读取指定帧区间并转为单声道 PCM */
const readMonoWindow = async (
  source: string,
  startFrame: number,
  frames: number,
  signal?: AbortSignal,
): Promise<Float32Array> => {
  if (signal?.aborted) throw new Error("对轨已取消");
  const reader = new (getEngine().VocalAnalysisReader)(source, Math.max(0, startFrame));
  const cancel = () => reader.cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const stereo = await reader.read(frames);
    return downmixStereoToMono(stereo);
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.cancel();
  }
};

/**
 * 读取主音源与伴奏音源的分析窗口并执行自动采样级对轨（含后段漂移校验）
 * @param mainSource - 当前正在播放的主音源（路径或 URL）
 * @param instSource - 候选伴奏音源（路径或 URL）
 * @param options - 可选手动偏移与取消信号
 * @returns 精确对轨结果
 */
export const alignInstrumentalSources = async (
  mainSource: string,
  instSource: string,
  options: AlignSourcesOptions = {},
): Promise<InstrumentalAlignResult> => {
  const { signal, manualOffsetMs } = options;
  const windowFrames = ANALYSIS_SECONDS * SAMPLE_RATE;
  let probeStart = DEFAULT_PROBE_START_SECONDS * SAMPLE_RATE;

  let [mainMono, instMono] = await Promise.all([
    readMonoWindow(mainSource, probeStart, windowFrames, signal),
    readMonoWindow(instSource, probeStart, windowFrames, signal),
  ]);

  // 曲目较短导致默认起点后不足 6 秒时，回退至曲首重新采样
  if (Math.min(mainMono.length, instMono.length) < 6 * SAMPLE_RATE) {
    probeStart = 0;
    [mainMono, instMono] = await Promise.all([
      readMonoWindow(mainSource, 0, windowFrames, signal),
      readMonoWindow(instSource, 0, windowFrames, signal),
    ]);
  }

  const manualOffsetFrames =
    manualOffsetMs != null ? Math.round((manualOffsetMs * SAMPLE_RATE) / 1000) : undefined;

  const primary = alignInstrumentalPcm(mainMono, instMono, {
    sampleRate: SAMPLE_RATE,
    manualOffsetFrames,
  });

  if (!primary.matched || manualOffsetFrames != null) return primary;

  // 第二验证窗口：检查后段 24 秒处是否存在明显变速或不同母带漂移
  try {
    const checkStartMain = probeStart + DRIFT_CHECK_GAP_SECONDS * SAMPLE_RATE;
    const checkStartInst = checkStartMain + primary.offsetFrames;
    const checkFrames = DRIFT_CHECK_SECONDS * SAMPLE_RATE;
    if (checkStartInst >= 0) {
      const [mainCheck, instCheck] = await Promise.all([
        readMonoWindow(mainSource, checkStartMain, checkFrames, signal),
        readMonoWindow(instSource, checkStartInst, checkFrames, signal),
      ]);
      if (Math.min(mainCheck.length, instCheck.length) >= 2 * SAMPLE_RATE) {
        const driftPeaks = gccPhatPeaks(
          mainCheck,
          instCheck,
          -FINE_SEARCH_RADIUS,
          FINE_SEARCH_RADIUS,
          1,
          4,
        );
        if (driftPeaks.length > 0 && driftPeaks[0].zScore >= MIN_FINE_ZSCORE) {
          if (Math.abs(driftPeaks[0].lag) > MAX_DRIFT_FRAMES) {
            return {
              ...primary,
              matched: false,
              reason: "tempo_drift",
            };
          }
        }
      }
    }
  } catch {
    // 曲目较短没有第二验证窗口时忽略，保留主窗口校验结果
  }

  return primary;
};
