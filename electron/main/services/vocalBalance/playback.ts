import type { AudioPlayer, VocalAnalysisReader } from "@splayer/audio-engine";
import type { PlayerState } from "@shared/types/player";
import type { VocalBalanceSourceMode, VocalBalanceState } from "@shared/types/vocalBalance";
import { getEngine } from "@main/services/engine";
import { playerLog } from "@main/utils/logger";
import { vocalModelDir } from "@main/utils/paths";
import { createVocalSeparator, type VocalSeparator } from "./model";
import { joinVocals, readStart, SAMPLE_RATE, SEGMENT_FRAMES, vocalWindows } from "./windows";

type Status = VocalBalanceState["status"];

/** 伴奏对齐模式下的单分片帧数（精确 2.0 秒 @ 44.1 kHz，启动与跳转响应更快） */
const INSTRUMENTAL_SEGMENT_FRAMES = SAMPLE_RATE * 2;

/** 当前生效的伴奏轨对齐参数 */
export interface InstrumentalBinding {
  source: string;
  offsetFrames: number;
  gain: number;
}

/** 预载槽位已接收的帧范围及接续时需要的交叉淡化尾部 */
export interface VocalIntro {
  start: number;
  next: number;
  tail: Float32Array;
}

interface Run {
  mode: VocalBalanceSourceMode;
  generation: number;
  reader: VocalAnalysisReader;
  windows?: ReturnType<typeof vocalWindows>;
  instReader?: VocalAnalysisReader;
  instCursor?: number;
  instBinding?: InstrumentalBinding;
  endFrame: number;
  segmentFrames: number;
  next: number;
  start: number;
  frame: number;
  playing: boolean;
  tail?: Float32Array;
  pending?: Promise<void>;
  done: boolean;
  publishedUntil: number;
}

let target = 0;
let sourceMode: VocalBalanceSourceMode = "ai";
let instrumentalBinding: InstrumentalBinding | undefined;
let run: Run | undefined;
let separator: VocalSeparator | undefined;
let inFlight: Promise<Float32Array> | undefined;
// 首次使用按一秒估算，后续只计模型耗时，排除网络定位和磁盘读取
let inferenceMs = 1000;
let releaseTimer: ReturnType<typeof setTimeout> | undefined;
let status: Status = "idle";
let notify: ((value: Status) => void) | undefined;
let cueEnd: number | undefined;
let failedGeneration: number | undefined;

/**
 * 读取播放端的偏向供主进程发布状态
 * @returns 原生播放器已接受的目标偏向
 */
export const getVocalTarget = (): number => target;

/** 读取当前生效的分离驱动方式 */
export const getVocalSourceMode = (): VocalBalanceSourceMode => sourceMode;

/** 设置或清除当前曲目的伴奏对齐参数 */
export const setVocalInstrumental = (binding: InstrumentalBinding | undefined): void => {
  instrumentalBinding = binding;
};

/** 切换分离驱动方式（对应伴奏或 AI 推理） */
export const setVocalSourceMode = (mode: VocalBalanceSourceMode): void => {
  sourceMode = mode;
};

/**
 * 监听播放侧分离状态，仅在状态变化时通知主窗口
 * @param listener - 负责发送用户界面状态的回调
 */
export const onVocalStatus = (listener: (value: Status) => void): void => {
  notify = listener;
};

/**
 * 更新当前可听效果的状态
 * @param value - 可用、准备或失败状态
 */
const announce = (value: Status): void => {
  if (status === value) return;
  status = value;
  notify?.(value);
};

/** 释放分离子进程的模型权重与推理工作集 */
const releaseModel = (): void => {
  clearTimeout(releaseTimer);
  separator?.close();
  separator = undefined;
  inFlight = undefined;
};

/**
 * 串行复用同一个推理进程，预载和播放最多各持有一个在途窗口
 * @param pcm - 包含模型上下文的双声道输入
 * @param canStart - 排队后窗口是否仍需推理
 * @param signal - 预载槽位的取消信号
 * @returns 与输入对齐的人声预测，跳过过期窗口时为空
 */
const predict = async (
  pcm: Float32Array,
  canStart: () => boolean,
  signal?: AbortSignal,
): Promise<Float32Array | undefined> => {
  while (inFlight) await inFlight.catch(() => {});
  if (!canStart()) return;
  clearTimeout(releaseTimer);
  const begin = performance.now();
  separator ??= createVocalSeparator(vocalModelDir);
  const request = separator.separate(pcm);
  inFlight = request;
  // 仅在预载实际持有推理进程时响应取消，不能中止当前曲的请求
  signal?.addEventListener("abort", releaseModel, { once: true });
  try {
    const samples = await request;
    if (inFlight !== request) return;
    inferenceMs = performance.now() - begin;
    return samples;
  } catch (error) {
    if (inFlight === request) releaseModel();
    throw error;
  } finally {
    signal?.removeEventListener("abort", releaseModel);
    if (inFlight === request) {
      inFlight = undefined;
      releaseTimer = setTimeout(releaseModel, 20_000);
    }
  }
};

/**
 * 在交接前用同一个模型分离下一曲开头
 * @param slot - 就绪的本地音源、预载槽位和 CUE 范围
 * @param signal - 预载槽位取消信号
 */
export const prepareVocalIntro = async (
  slot: {
    player: AudioPlayer;
    id: string;
    source: string;
    startMs: number;
    endMs?: number;
    vocals?: VocalIntro;
  },
  signal: AbortSignal,
): Promise<void> => {
  const { player, id, source, startMs, endMs } = slot;
  /** 预载槽位和当前调节都仍然有效 */
  const current = () => target !== 0 && !signal.aborted;
  if (!current()) return;
  const start = Math.floor((startMs * SAMPLE_RATE) / 1000 / SEGMENT_FRAMES) * SEGMENT_FRAMES;
  const end = endMs == null ? Infinity : Math.ceil((endMs * SAMPLE_RATE) / 1000);
  const reader = new (getEngine().VocalAnalysisReader)(source, readStart(start));
  /** 立即停止解码或文件读取 */
  const cancel = () => reader.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    let count = 0;
    for await (const window of vocalWindows((size) => reader.read(size), start, end)) {
      // 当前曲不足一个分片时先补齐，避免预载抢占推理导致原声短暂漏出
      while (current() && run?.pending && run.publishedUntil - run.frame < SEGMENT_FRAMES)
        await run.pending;
      if (!current()) break;
      const prediction = await predict(window.pcm, current, signal);
      if (!prediction || !current()) break;
      const segment = joinVocals(window, prediction, slot.vocals?.tail);
      if (
        !player.pushVocalSegment(
          id,
          window.start,
          segment.vocals,
          segment.reference,
          reader.fileOrigin,
        )
      )
        break;
      slot.vocals = { start, next: window.start + window.frames, tail: segment.tail };
      if (++count >= 3) break;
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    if (!signal.aborted) cancel();
  }
};

/**
 * 停止当前读头与推理，失败时保留代次，等切歌或用户重试
 * @param result - 停止后的分离状态
 * @param generation - 发生错误的原生播放代次
 */
const stopRun = (result: "idle" | "error", generation?: number): void => {
  run?.reader.cancel();
  run?.instReader?.cancel();
  run = undefined;
  failedGeneration = generation;
  releaseModel();
  announce(result);
};

/**
 * 在换歌、跳播和复位前取消预读，丢弃旧会话的预测
 * @param disable - 退出时同时关闭调节，避免迟到的播放事件重新启动任务
 */
export const resetVocalPlayback = (disable = false): void => {
  if (disable) target = 0;
  stopRun("idle");
};

/**
 * 应用滑块目标并启动或取消后台准备
 * @param player - 当前原生播放器
 * @param value - 从负一到一的人声偏向
 * @param endMs - 中途开启时当前 CUE 子曲目的绝对终点
 */
export const setVocalTarget = (player: AudioPlayer, value: number, endMs?: number): void => {
  player.setVocalBalance(value);
  target = value;
  if (value === 0 || status === "error") resetVocalPlayback();
  if (value !== 0 && !run) updateVocalPlayback(player, undefined, endMs);
};

/**
 * 在对齐伴奏模式下读取主音源与对应伴奏轨，构造 (vocals = M - g * I, reference = M) 分片
 * 使原生 VocalBalance 在 -100% 时输出纯官方伴奏 g * I，在 0% 时输出原声 M，在 +100% 时输出反相提取人声
 */
const prepareInstrumental = async (player: AudioPlayer, active: Run): Promise<void> => {
  let phase = "读取";
  try {
    const binding = active.instBinding;
    if (!binding || !active.instReader) {
      active.done = true;
      return;
    }
    const segStart = active.next;
    const remaining = active.endFrame - segStart;
    if (remaining <= 0) {
      active.done = true;
      active.reader.cancel();
      active.instReader.cancel();
      return;
    }
    const requestFrames = Math.min(active.segmentFrames, remaining);
    const mainPcm = await active.reader.read(requestFrames);
    if (run !== active) return;
    const actualFrames = Math.floor(mainPcm.length / 2);
    if (actualFrames <= 0) {
      active.done = true;
      active.reader.cancel();
      active.instReader.cancel();
      return;
    }
    active.next = segStart + actualFrames;

    // 同步读取伴奏轨对应帧区间（处理负偏移前导补零及曲尾提前 EOF 补零）
    const reqStart = segStart + binding.offsetFrames;
    const reqEnd = reqStart + actualFrames;
    const instPcm = new Float32Array(actualFrames * 2);
    if (reqEnd > 0) {
      const validStart = Math.max(0, reqStart);
      const dstOffsetFrames = validStart - reqStart;
      const neededFrames = reqEnd - validStart;
      const cursor = active.instCursor ?? 0;
      if (cursor < validStart) {
        let toSkip = validStart - cursor;
        while (toSkip > 0) {
          const skipped = await active.instReader.read(Math.min(toSkip, SAMPLE_RATE));
          if (run !== active) return;
          const got = Math.floor(skipped.length / 2);
          active.instCursor = (active.instCursor ?? 0) + got;
          if (got <= 0) break;
          toSkip -= got;
        }
      }
      if ((active.instCursor ?? 0) === validStart && neededFrames > 0) {
        const rawInst = await active.instReader.read(neededFrames);
        if (run !== active) return;
        const got = Math.floor(rawInst.length / 2);
        active.instCursor = validStart + got;
        if (got > 0) {
          instPcm.set(rawInst.subarray(0, Math.min(got, neededFrames) * 2), dstOffsetFrames * 2);
        }
      }
    }

    if (active.next <= active.frame) return;

    phase = "合成";
    const vocals = new Float32Array(actualFrames * 2);
    const gain = binding.gain;
    for (let i = 0; i < vocals.length; i++) {
      vocals[i] = mainPcm[i] - gain * instPcm[i];
    }

    phase = "投递";
    if (
      player.pushVocalSegment(
        active.generation,
        segStart,
        vocals,
        mainPcm.subarray(0, actualFrames * 2),
        active.reader.fileOrigin,
      )
    ) {
      if (active.publishedUntil !== segStart) active.start = segStart;
      active.publishedUntil = active.next;
    }

    if (actualFrames < requestFrames || active.next >= active.endFrame) {
      active.done = true;
      active.reader.cancel();
      active.instReader.cancel();
    }
  } catch {
    if (run !== active) return;
    playerLog.warn?.("伴奏轨同步分片失败", { phase, generation: active.generation });
    stopRun("error", active.generation);
  } finally {
    active.pending = undefined;
    if (run === active) {
      updateVocalPlayback(player, undefined, cueEnd);
    }
  }
};

/**
 * 按实际播放进度分离并投递一个有效区
 * @param player - 当前播放器
 * @param active - 拥有当前预读任务的播放代次
 */
const prepare = async (player: AudioPlayer, active: Run): Promise<void> => {
  if (active.mode === "instrumental") {
    return prepareInstrumental(player, active);
  }
  let phase = "读取";
  try {
    const result = await active.windows!.next();
    if (run !== active) return;
    if (result.done) {
      active.done = true;
      active.reader.cancel();
      return;
    }
    const window = result.value;
    active.next = window.start + window.frames;
    // 同一代次只前进读头。网络定位较慢时略过过期窗口，避免再次下载整个前缀
    if (active.next <= active.frame) {
      active.tail = undefined;
      return;
    }
    phase = "推理";
    const prediction = await predict(window.pcm, () => {
      if (run !== active || active.next <= active.frame) return false;
      if (!active.playing || active.frame <= window.start) return true;
      // 给下一片留出推理时间，避免只生效一瞬就退回原声
      const hasNext = window.pcm.length > (window.offset + window.frames) * 2;
      const cost = (inferenceMs * SAMPLE_RATE * player.getSpeed()) / 1000;
      return !hasNext || active.next - active.frame >= Math.min(SEGMENT_FRAMES, 2 * cost);
    });
    if (run !== active) return;
    if (!prediction) {
      active.start = active.next;
      active.tail = undefined;
      return;
    }
    phase = "投递";
    const { vocals, reference, tail } = joinVocals(window, prediction, active.tail);
    active.tail = tail;
    if (
      player.pushVocalSegment(
        active.generation,
        window.start,
        vocals,
        reference,
        active.reader.fileOrigin,
      )
    ) {
      if (active.publishedUntil !== window.start) active.start = window.start;
      active.publishedUntil = active.next;
    }
  } catch {
    if (run !== active) return;
    // 不记录包含签名地址或认证参数的原始异常
    playerLog.warn?.("人声分离失败", { phase, generation: active.generation });
    stopRun("error", active.generation);
  } finally {
    active.pending = undefined;
    if (run === active) {
      updateVocalPlayback(player, undefined, cueEnd);
    }
  }
};

/**
 * 随真实播放事件补齐有限前瞻；关闭功能时不查询引擎或读取音源
 * @param player - 产生事件的播放器
 * @param state - 当前播放状态
 * @param endMs - CUE 子曲目的绝对终点，单位为毫秒
 * @param intro - 原生播放器确认沿用的预载分片
 */
export const updateVocalPlayback = (
  player: AudioPlayer,
  state?: PlayerState,
  endMs?: number,
  intro?: VocalIntro,
): void => {
  if (target === 0) return;
  cueEnd = endMs;
  let generation = run?.generation;
  try {
    state ??= player.getStatus().state as PlayerState;
    const position =
      state === "playing" || state === "paused" ? player.getVocalBalancePosition() : null;
    if (!position) {
      resetVocalPlayback();
      return;
    }
    generation = position.generation;
    if (failedGeneration === generation) return;
    const activeMode: VocalBalanceSourceMode =
      sourceMode === "instrumental" && instrumentalBinding ? "instrumental" : "ai";
    const frame = Math.round(position.position * SAMPLE_RATE);
    const sameGeneration = run?.generation === generation && run?.mode === activeMode;
    const pausedBeforeStart = run && !run.pending && state === "paused" && frame < run.start;
    if (!run || !sameGeneration || pausedBeforeStart || (intro && activeMode === "ai")) {
      if (sameGeneration || (intro && !inFlight)) {
        run?.reader.cancel();
        run?.instReader?.cancel();
      } else {
        if (run || failedGeneration != null) resetVocalPlayback();
        player.setVocalBalance(target);
      }
      const end = endMs == null ? Infinity : Math.ceil((endMs * SAMPLE_RATE) / 1000);
      if (activeMode === "instrumental" && instrumentalBinding) {
        const segFrames = INSTRUMENTAL_SEGMENT_FRAMES;
        const start = Math.floor(Math.max(0, frame) / segFrames) * segFrames;
        const binding: InstrumentalBinding = { ...instrumentalBinding };
        const reader = new (getEngine().VocalAnalysisReader)(position.source, start);
        const instStart = Math.max(0, start + binding.offsetFrames);
        const instReader = new (getEngine().VocalAnalysisReader)(binding.source, instStart);
        run = {
          mode: "instrumental",
          generation,
          reader,
          instReader,
          instCursor: instStart,
          instBinding: binding,
          endFrame: end,
          segmentFrames: segFrames,
          start,
          next: start,
          frame,
          playing: state === "playing",
          done: false,
          publishedUntil: -1,
        };
      } else {
        const start = Math.floor(Math.max(0, frame) / SEGMENT_FRAMES) * SEGMENT_FRAMES;
        const next = Math.max(start, intro?.next ?? 0);
        const reader = new (getEngine().VocalAnalysisReader)(position.source, readStart(next));
        run = {
          mode: "ai",
          generation,
          reader,
          windows: vocalWindows((size) => reader.read(size), next, end),
          endFrame: end,
          segmentFrames: SEGMENT_FRAMES,
          start: intro?.start ?? start,
          next,
          tail: intro?.next === next ? intro.tail : undefined,
          frame,
          playing: state === "playing",
          done: intro?.tail.length === 0,
          publishedUntil: intro?.next ?? -1,
        };
      }
    } else {
      run.frame = frame;
      run.playing = state === "playing";
    }
    const covered =
      frame >= run.start &&
      (frame < run.publishedUntil || (run.done && run.publishedUntil === run.next));
    const missed =
      frame >= (run.publishedUntil < 0 ? run.start + run.segmentFrames : run.publishedUntil);
    announce(covered ? "ready" : missed ? "slow" : "preparing");
    if (!run.pending && !run.done && run.next <= frame + run.segmentFrames * 2) {
      run.pending = prepare(player, run);
    }
  } catch {
    playerLog.warn?.("人声预读初始化失败", { generation });
    stopRun("error", generation);
  }
};
