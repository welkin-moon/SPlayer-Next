interface ActiveTransfer {
  kind: "playback" | "file";
  readers: number;
  finished: Promise<void>;
  finish: () => void;
}

/** 按歌曲记录正在读取的上游响应，最后一个读取者结束时释放 */
const transfers = new Map<string, ActiveTransfer>();

/**
 * 避免同一首歌的播放和文件下载同时读取上游，播放引擎可保留自己的读取与跳转连接
 * @param videoId - 歌曲身份（与直链、音质无关）
 * @param signal - 当前消费者的取消信号
 * @param kind - 播放请求或独占的文件下载
 * @returns 写入或转发结束时调用的释放函数
 */
export const acquireYTMusicTransfer = async (
  videoId: string,
  signal: AbortSignal,
  kind: "playback" | "file" = "file",
): Promise<() => void> => {
  let active = transfers.get(videoId);
  while (active && (kind !== "playback" || active.kind !== "playback")) {
    signal.throwIfAborted();
    const { promise, reject } = Promise.withResolvers<void>();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      await Promise.race([active.finished, promise]);
    } finally {
      signal.removeEventListener("abort", abort);
    }
    active = transfers.get(videoId);
  }
  signal.throwIfAborted();
  if (!active) {
    const { promise, resolve } = Promise.withResolvers<void>();
    active = { kind, readers: 0, finished: promise, finish: resolve };
    transfers.set(videoId, active);
  }
  const transfer = active;
  transfer.readers++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--transfer.readers === 0) {
      transfers.delete(videoId);
      transfer.finish();
    }
  };
};
