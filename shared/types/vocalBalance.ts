/** 声部平衡的分离驱动模式：AI 实时推理或已对齐的对应伴奏轨 */
export type VocalBalanceSourceMode = "ai" | "instrumental";

/** 已绑定伴奏轨的自动对轨与匹配状态 */
export interface VocalInstrumentalInfo {
  /** 对应主曲目的唯一标识 */
  trackKey: string;
  /** 伴奏音源（本地路径或可播放 URL） */
  source: string;
  /** 伴奏曲目标题 */
  title: string;
  /** 伴奏来源展示标签 */
  sourceLabel?: string;
  /** 当前生效的偏移（毫秒；正值表示伴奏比原曲晚开始，读取伴奏需加此偏移） */
  offsetMs: number;
  /** 当前生效的精确采样帧偏移（44.1 kHz） */
  offsetFrames: number;
  /** 自动对轨估计出的基准偏移（毫秒），用于手动微调后复位 */
  autoOffsetMs: number;
  /** 伴奏相对原曲的最佳匹配增益（可为负以自动处理反相母带） */
  gain: number;
  /** 波形相关度置信度（0 ~ 1） */
  confidence: number;
  /** 自动对轨校验状态 */
  status: "aligning" | "ready" | "mismatch" | "error";
  /** 失败或版本不匹配时的原因说明 */
  error?: string;
}

/** 绑定并自动对齐伴奏轨的参数 */
export interface AttachInstrumentalParams {
  /** 对应主曲目的唯一标识 */
  trackKey: string;
  /** 伴奏音源（本地路径或可播放 URL） */
  source: string;
  /** 伴奏曲目标题 */
  title: string;
  /** 伴奏来源展示标签 */
  sourceLabel?: string;
  /** 若提供手动偏移（毫秒），跳过偏移搜索并直接在该偏移处估算增益 */
  manualOffsetMs?: number;
}

/** 渲染端显示的人声平衡与分离组件状态 */
export interface VocalBalanceState {
  /** -1 为伴奏端，0 为原声，1 为人声端 */
  balance: number;
  component: "missing" | "downloading" | "ready" | "error" | "unsupported";
  status: "idle" | "preparing" | "ready" | "slow" | "error";
  /** 本次组件安装已下载和需要下载的字节数 */
  received: number;
  total: number;
  /** 当前生效的分离驱动方式 */
  sourceMode: VocalBalanceSourceMode;
  /** 当前曲目绑定的对应伴奏轨信息 */
  instrumental: VocalInstrumentalInfo | null;
}

/** 播放器内的人声分离与伴奏随心唱调节接口 */
export interface VocalBalanceApi {
  /**
   * 查询分离组件、伴奏绑定、当前声部和下载进度
   * @returns 当前调节状态
   */
  getState(): Promise<VocalBalanceState>;
  /**
   * 调节伴奏和人声的相对响度
   * @param value - 从 -1 到 1 的偏向值，0 为原声
   */
  setBalance(value: number): Promise<void>;
  /** 下载并安装缺少的分离组件 */
  install(): Promise<void>;
  /** 恢复原声并删除已安装的分离模型 */
  remove(): Promise<void>;
  /** 取消当前组件安装 */
  cancelInstall(): Promise<void>;
  /**
   * 绑定并自动对齐当前播放曲目的对应伴奏轨
   * @param params - 伴奏音源与曲目信息
   * @returns 对轨完成后的伴奏状态
   */
  attachInstrumental(params: AttachInstrumentalParams): Promise<VocalInstrumentalInfo>;
  /**
   * 微调当前伴奏轨的时间偏移（毫秒）
   * @param offsetMs - 新的偏移毫秒数
   */
  setInstrumentalOffset(offsetMs: number): Promise<void>;
  /** 移除当前曲目的伴奏轨绑定 */
  clearInstrumental(): Promise<void>;
  /**
   * 切换人声平衡驱动方式（对应伴奏或 AI 实时分离）
   * @param mode - 目标驱动方式
   */
  setSourceMode(mode: VocalBalanceSourceMode): Promise<void>;
  /** 弹出系统文件选择框以选取本地伴奏音频文件 */
  pickInstrumentalFile(): Promise<string | null>;
  /**
   * 订阅分离和组件安装状态
   * @param listener - 接收最新状态的回调
   * @returns 取消订阅的函数
   */
  onStateChanged(listener: (state: VocalBalanceState) => void): () => void;
}
