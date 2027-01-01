import { app, dialog, ipcMain } from "electron";
import { isAbsolute, normalize } from "node:path";
import type { LoadOptions, Track } from "@shared/types/player";
import type {
  AttachInstrumentalParams,
  VocalBalanceSourceMode,
  VocalBalanceState,
  VocalInstrumentalInfo,
} from "@shared/types/vocalBalance";
import { SUPPORTED_AUDIO_EXTENSIONS } from "@shared/utils/audioFile";
import { store } from "@main/store";
import { getPlayer, onPlayerReset } from "@main/services/engine";
import { resumePreparedVocals, setPreparedVocalBalance } from "@main/services/playerPreload";
import { alignInstrumentalSources } from "@main/services/vocalBalance/aligner";
import {
  hasVocalModels,
  installVocalModels,
  removeVocalModel,
  VOCAL_MODEL_BYTES,
} from "@main/services/vocalBalance/assets";
import {
  getVocalSourceMode,
  getVocalTarget,
  onVocalStatus,
  resetVocalPlayback,
  setVocalInstrumental,
  setVocalSourceMode,
  setVocalTarget,
  updateVocalPlayback,
} from "@main/services/vocalBalance/playback";
import { SAMPLE_RATE } from "@main/services/vocalBalance/windows";
import { sendToMain } from "@main/utils/broadcast";
import { playerLog } from "@main/utils/logger";
import { getMainWindow } from "@main/window";

const supported =
  ["win32", "darwin", "linux"].includes(process.platform) &&
  (process.arch === "x64" || process.arch === "arm64");
const state: VocalBalanceState = {
  /** 随快照读取引擎已接受的偏向，避免拖动失败后显示未生效的值 */
  get balance() {
    return getVocalTarget();
  },
  get sourceMode() {
    return getVocalSourceMode();
  },
  component: supported ? "missing" : "unsupported",
  received: 0,
  total: VOCAL_MODEL_BYTES,
  status: "idle",
  instrumental: null,
};
let download: AbortController | undefined;
let alignAbort: AbortController | undefined;
let alignSeq = 0;

/** 克隆对外发布的完整快照 */
const snapshot = (): VocalBalanceState => ({
  balance: state.balance,
  component: state.component,
  status: state.status,
  received: state.received,
  total: state.total,
  sourceMode: state.sourceMode,
  instrumental: state.instrumental ? { ...state.instrumental } : null,
});

/** 将当前偏向、伴奏和模型状态同步到主窗口 */
const publish = (): void => {
  sendToMain("vocalBalance:state", snapshot());
};

/** 当前是否已绑定并校验通过对应伴奏轨 */
const hasReadyInstrumental = (): boolean =>
  state.sourceMode === "instrumental" && state.instrumental?.status === "ready";

/** 当前是否处于可直接切换声部偏向的就绪态（伴奏或 AI 任一可用） */
const canApplyNonZeroBalance = (): boolean =>
  hasReadyInstrumental() ||
  (state.sourceMode === "ai" &&
    Boolean(store.get("system.vocalSeparationEnabled")) &&
    state.component === "ready");

/**
 * 应用偏向，播放状态没有变化时也同步滑块位置
 * @param value - 从伴奏端负一到人声端正一的偏向值
 */
const applyBalance = (value: number): void => {
  const previousStatus = state.status;
  const wasOff = state.balance === 0;
  setVocalTarget(getPlayer(), value, current?.cueEndMs);
  if (value === 0) setPreparedVocalBalance(false);
  else if (wasOff && state.sourceMode === "ai" && store.get("system.vocalSeparationEnabled")) {
    setPreparedVocalBalance();
  }
  if (state.status === previousStatus) publish();
};

/**
 * 切换伴奏/AI 驱动方式或微调伴奏偏移后，无爆音清空原生分片队列并按新参数重建预读
 */
const restartActiveVocalPlayback = async (): Promise<void> => {
  const saved = state.balance;
  if (!saved) {
    publish();
    return;
  }
  const player = getPlayer();
  player.setVocalBalance(0);
  resetVocalPlayback();
  publish();
  // 等待原生 25ms 淡出完成并清空旧分片队列，避免沿用旧模式或旧偏移的缓冲分片
  await new Promise((resolve) => setTimeout(resolve, 45));
  if (state.balance !== 0) return;
  if (!canApplyNonZeroBalance()) return;
  applyBalance(saved);
};

/** 清空伴奏轨绑定并终止正在进行的对轨任务 */
const detachInstrumental = (preserveBalance = false): void => {
  alignSeq++;
  alignAbort?.abort();
  alignAbort = undefined;
  state.instrumental = null;
  setVocalInstrumental(undefined);
  if (state.sourceMode === "instrumental") {
    setVocalSourceMode("ai");
    if (!preserveBalance && state.balance && !canApplyNonZeroBalance()) {
      applyBalance(0);
      return;
    }
  }
  publish();
};

/** 同步切歌策略，关闭总开关时停止下载并让 AI 模式的当前曲与预载曲恢复原声 */
export const syncVocalSettings = (): void => {
  if (store.get("system.vocalSeparationEnabled")) {
    if (state.sourceMode === "ai") setPreparedVocalBalance();
    return;
  }
  download?.abort();
  if (state.sourceMode === "ai" && state.balance) applyBalance(0);
};

// 仅记录上一首的轻量标识，中途启用时也能识别同曲续播
let current:
  | Pick<Track, "source" | "id" | "serverId" | "serverRevision" | "cueStartMs" | "cueEndMs">
  | undefined;

/** 判断本次加载是否仍为同一首曲目（用于保留对应伴奏绑定） */
const isSameTrack = (source: string, { meta, preservePlayback }: LoadOptions): boolean => {
  if (!current || preservePlayback) return true;
  if (current.source !== (meta?.source ?? "local")) return false;
  if (meta && meta.source !== "local")
    return (
      current.id === meta.id &&
      current.serverId === meta.serverId &&
      (current.serverRevision ?? 0) === (meta.serverRevision ?? 0)
    );
  if (current.cueStartMs !== meta?.cueStartMs) return false;
  return (
    current.id === source ||
    (process.platform === "win32" &&
      isAbsolute(source) &&
      normalize(current.id).toLowerCase() === normalize(source).toLowerCase())
  );
};

/**
 * 同曲切换音质、续签或命中缓存时保留调节，CUE 按子曲目起点区分
 * @param source - 实际播放路径
 * @param options - 本次加载的曲目与续播选项
 * @returns 新音源是否沿用当前偏向
 */
const keepBalance = (source: string, options: LoadOptions): boolean => {
  if (isSameTrack(source, options)) return true;
  return Boolean(store.get("system.keepVocalBalanceOnTrackChange"));
};

/**
 * 交接前让备用音源跟随这次切歌的调节策略
 * @param id - 原生预载槽位标识
 * @param source - 实际播放路径
 * @param options - 本次加载选项
 */
const prepareVocalTransition = (id: string, source: string, options: LoadOptions): void => {
  const keep = state.sourceMode === "ai" && keepBalance(source, options);
  getPlayer().setPreparedVocalBalance(id, keep);
};

/**
 * 仅在成功切歌后更新身份，避免加载失败清空调节
 * @param source - 实际播放路径
 * @param options - 已提交的加载选项
 */
export const commitVocalTrack = (source: string, options: LoadOptions): void => {
  const sameTrack = isSameTrack(source, options);
  if (!sameTrack && (state.instrumental || alignAbort)) {
    detachInstrumental(true);
  }
  const shouldKeep =
    keepBalance(source, options) &&
    (sameTrack || (state.sourceMode === "ai" && canApplyNonZeroBalance()));
  if (state.balance && !shouldKeep) applyBalance(0);
  const { meta } = options;
  current =
    meta && meta.source !== "local"
      ? {
          source: meta.source,
          id: meta.id,
          serverId: meta.serverId,
          serverRevision: meta.serverRevision,
        }
      : { source: "local", id: source, cueStartMs: meta?.cueStartMs, cueEndMs: meta?.cueEndMs };
};

const playback = {
  prepare: prepareVocalTransition,
  resume: resumePreparedVocals,
  /** 撤销旧的分离预读，保留常规预载队列 */
  seek: () => setPreparedVocalBalance(false),
  /**
   * 新音源加载前终止旧读头，即使加载失败也不会遗留任务
   * @param source - 实际播放路径
   * @param options - 本次加载选项
   */
  beforeLoad(source: string, options: LoadOptions) {
    if (options.preparedId) prepareVocalTransition(options.preparedId, source, options);
    resetVocalPlayback();
  },
  update: updateVocalPlayback,
};

/** 原声播放跳过所有分离事件和原生调节 */
export const activeVocals = () => (state.balance ? playback : undefined);

/** 注册独立的模型安装、对应伴奏自动对轨与人声调节入口，首次使用时才检查磁盘 */
export const registerVocalBalanceIpc = (): void => {
  let check: Promise<boolean> | undefined;
  let verified = false;
  let installation: Promise<void> | undefined;
  let removing = false;
  /**
   * 同步已核验的模型状态及下载进度
   * @param ready - 安装文件是否可用
   * @returns 核验结果
   */
  const setInstalled = (ready: boolean): boolean => {
    state.component = ready ? "ready" : "missing";
    state.received = ready ? state.total : 0;
    check = Promise.resolve(ready);
    return ready;
  };
  /**
   * 复用安装状态，首次调节时才核对完整内容
   * @param verify - 是否即将启动推理
   * @returns 模型是否可用
   */
  const inspect = async (verify = false): Promise<boolean> => {
    if (!supported || !store.get("system.vocalSeparationEnabled")) return false;
    if (verify && check && !verified) await check;
    if (!check || (verify && !verified && state.component === "ready")) {
      verified = verify;
      check = hasVocalModels(verify).then(setInstalled);
    }
    return check;
  };
  onVocalStatus((status) => {
    state.status = status;
    if (removing) return;
    publish();
    if (status === "error" && state.sourceMode === "ai") {
      const inspected = check;
      void hasVocalModels().then((available) => {
        if (available || removing || check !== inspected || state.component !== "ready") return;
        setInstalled(false);
        // 模型丢失后控件不可操作，切歌时也不能重启推理
        if (!state.balance) return publish();
        try {
          applyBalance(0);
        } catch {
          resetVocalPlayback(true);
          publish();
        }
      });
    }
  });
  onPlayerReset(() => {
    current = undefined;
    alignSeq++;
    alignAbort?.abort();
    alignAbort = undefined;
    state.instrumental = null;
    setVocalInstrumental(undefined);
    setVocalSourceMode("ai");
    if (!state.balance) {
      publish();
      return;
    }
    const idle = state.status === "idle";
    resetVocalPlayback(true);
    if (idle) publish();
  });
  ipcMain.handle("vocalBalance:getState", async () => {
    await inspect();
    return snapshot();
  });
  ipcMain.handle("vocalBalance:setBalance", async (_event, value: number) => {
    if (!Number.isFinite(value) || Math.abs(value) > 1) throw new Error("无效的人声偏向");
    if (value !== 0) {
      if (!hasReadyInstrumental()) {
        await inspect(true);
        if (!store.get("system.vocalSeparationEnabled")) throw new Error("人声分离已关闭");
        if (removing) throw new Error("模型正在移除");
        if (state.component !== "ready") {
          publish();
          throw new Error("请先安装人声分离组件");
        }
      }
    } else if (!state.balance) return;
    applyBalance(value);
  });
  ipcMain.handle(
    "vocalBalance:attachInstrumental",
    async (_event, params: AttachInstrumentalParams): Promise<VocalInstrumentalInfo> => {
      if (!params?.source || !params.trackKey) {
        throw new Error("无效的伴奏音源参数");
      }
      const position = getPlayer().getVocalBalancePosition();
      if (!position?.source) {
        throw new Error("当前没有正在播放的曲目");
      }

      alignAbort?.abort();
      const controller = new AbortController();
      alignAbort = controller;
      const seq = ++alignSeq;

      state.instrumental = {
        trackKey: params.trackKey,
        source: params.source,
        title: params.title,
        sourceLabel: params.sourceLabel,
        offsetMs: params.manualOffsetMs ?? 0,
        offsetFrames: Math.round(((params.manualOffsetMs ?? 0) * SAMPLE_RATE) / 1000),
        autoOffsetMs: params.manualOffsetMs ?? 0,
        gain: 1,
        confidence: 0,
        status: "aligning",
      };
      publish();

      try {
        const result = await alignInstrumentalSources(position.source, params.source, {
          manualOffsetMs: params.manualOffsetMs,
          signal: controller.signal,
        });
        if (seq !== alignSeq || controller.signal.aborted) {
          return {
            ...state.instrumental!,
            status: "error",
            error: "cancelled",
          };
        }

        const info: VocalInstrumentalInfo = {
          trackKey: params.trackKey,
          source: params.source,
          title: params.title,
          sourceLabel: params.sourceLabel,
          offsetMs: result.offsetMs,
          offsetFrames: result.offsetFrames,
          autoOffsetMs: result.offsetMs,
          gain: result.gain,
          confidence: result.confidence,
          status: result.matched ? "ready" : "mismatch",
          error: result.reason,
        };
        state.instrumental = info;

        if (result.matched) {
          setVocalInstrumental({
            source: params.source,
            offsetFrames: result.offsetFrames,
            gain: result.gain,
          });
          setVocalSourceMode("instrumental");
          if (state.balance) {
            await restartActiveVocalPlayback();
          } else {
            publish();
          }
        } else {
          setVocalInstrumental(undefined);
          if (state.sourceMode === "instrumental") {
            setVocalSourceMode("ai");
          }
          publish();
        }
        return { ...info };
      } catch (error) {
        if (seq !== alignSeq || controller.signal.aborted) {
          return {
            trackKey: params.trackKey,
            source: params.source,
            title: params.title,
            sourceLabel: params.sourceLabel,
            offsetMs: 0,
            offsetFrames: 0,
            autoOffsetMs: 0,
            gain: 1,
            confidence: 0,
            status: "error",
            error: "cancelled",
          };
        }
        playerLog.warn?.("自动对轨伴奏失败", error);
        const info: VocalInstrumentalInfo = {
          trackKey: params.trackKey,
          source: params.source,
          title: params.title,
          sourceLabel: params.sourceLabel,
          offsetMs: 0,
          offsetFrames: 0,
          autoOffsetMs: 0,
          gain: 1,
          confidence: 0,
          status: "error",
          error: error instanceof Error ? error.message : String(error),
        };
        state.instrumental = info;
        setVocalInstrumental(undefined);
        if (state.sourceMode === "instrumental") {
          setVocalSourceMode("ai");
        }
        publish();
        return { ...info };
      } finally {
        if (alignAbort === controller) alignAbort = undefined;
      }
    },
  );
  ipcMain.handle("vocalBalance:setInstrumentalOffset", async (_event, offsetMs: number) => {
    if (!Number.isFinite(offsetMs) || Math.abs(offsetMs) > 30_000) {
      throw new Error("无效的伴奏时间偏移");
    }
    if (!state.instrumental || state.instrumental.status !== "ready") {
      throw new Error("当前未绑定可用伴奏轨");
    }
    const roundedMs = Math.round(offsetMs * 100) / 100;
    const offsetFrames = Math.round((roundedMs * SAMPLE_RATE) / 1000);
    state.instrumental = {
      ...state.instrumental,
      offsetMs: roundedMs,
      offsetFrames,
    };
    setVocalInstrumental({
      source: state.instrumental.source,
      offsetFrames,
      gain: state.instrumental.gain,
    });
    if (state.sourceMode === "instrumental" && state.balance) {
      await restartActiveVocalPlayback();
    } else {
      publish();
    }
  });
  ipcMain.handle("vocalBalance:clearInstrumental", async () => {
    const hadBalance = state.balance;
    const wasInstrumental = state.sourceMode === "instrumental";
    detachInstrumental(true);
    if (wasInstrumental && hadBalance) {
      if (canApplyNonZeroBalance()) {
        await restartActiveVocalPlayback();
      } else {
        applyBalance(0);
      }
    }
  });
  ipcMain.handle("vocalBalance:setSourceMode", async (_event, mode: VocalBalanceSourceMode) => {
    if (mode !== "ai" && mode !== "instrumental") throw new Error("无效的声部平衡模式");
    if (mode === state.sourceMode) return;
    if (mode === "instrumental") {
      if (!state.instrumental || state.instrumental.status !== "ready") {
        throw new Error("当前未绑定可用伴奏轨");
      }
      setVocalInstrumental({
        source: state.instrumental.source,
        offsetFrames: state.instrumental.offsetFrames,
        gain: state.instrumental.gain,
      });
      setVocalSourceMode("instrumental");
      await restartActiveVocalPlayback();
      return;
    }
    await inspect(true);
    if (!store.get("system.vocalSeparationEnabled")) throw new Error("人声分离已关闭");
    if (state.component !== "ready") throw new Error("请先安装人声分离组件");
    setVocalSourceMode("ai");
    await restartActiveVocalPlayback();
  });
  ipcMain.handle("vocalBalance:pickInstrumentalFile", async (): Promise<string | null> => {
    const extensions = [...SUPPORTED_AUDIO_EXTENSIONS].map((ext) => ext.replace(/^\./, ""));
    const win = getMainWindow();
    const options: Electron.OpenDialogOptions = {
      properties: ["openFile"],
      filters: [{ name: "Audio Files", extensions }],
    };
    const result = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || !result.filePaths[0]) return null;
    return result.filePaths[0];
  });
  ipcMain.handle("vocalBalance:install", () => {
    if (!store.get("system.vocalSeparationEnabled")) throw new Error("人声分离已关闭");
    if (removing) throw new Error("模型正在移除");
    if (!supported || installation || state.component === "ready") return installation;
    download = new AbortController();
    const { signal } = download;
    installation = (async () => {
      if ((await inspect()) || signal.aborted) return;
      state.component = "downloading";
      state.received = 0;
      publish();
      try {
        await installVocalModels(signal, (bytes) => {
          state.received = bytes;
          publish();
        });
      } catch (error) {
        state.component = signal.aborted ? "missing" : "error";
        state.received = 0;
        if (!signal.aborted) playerLog.warn?.("人声分离组件安装失败", error);
        return;
      }
      verified = true;
      setInstalled(true);
    })().finally(() => {
      installation = undefined;
      download = undefined;
      publish();
    });
    return installation;
  });
  ipcMain.handle("vocalBalance:cancelInstall", () => {
    download?.abort();
    return installation;
  });
  ipcMain.handle("vocalBalance:remove", async () => {
    if (removing || installation) throw new Error("请等待当前模型操作完成");
    removing = true;
    try {
      if (!(await inspect())) return;
      if (state.sourceMode === "ai" && state.balance) applyBalance(0);
      await removeVocalModel();
      setInstalled(false);
    } finally {
      removing = false;
      publish();
    }
  });
  app.once("before-quit", () => {
    download?.abort();
    alignAbort?.abort();
    resetVocalPlayback(true);
  });
};
