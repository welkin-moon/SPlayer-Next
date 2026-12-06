import { app, session, webContents, type Session } from "electron";
import { store } from "@main/store";
import { systemLog } from "@main/utils/logger";
import type { Dispatcher } from "undici";
import crypto from "node:crypto";

const PROXY_TEST_URL = "https://www.baidu.com";
const YTMUSIC_PROXY_TEST_URL = "https://music.youtube.com/generate_204";

const isManualProxyProtocol = (value: string): value is "http" | "https" | "socks5" =>
  value === "http" || value === "https" || value === "socks5";

/**
 * 脱敏代理地址中的凭据信息，避免日志泄露账号密码
 * @param url - 代理地址
 * @returns 脱敏后的代理地址
 */
export const redactProxyUrl = (url: string): string => {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = "***";
      parsed.password = "";
    }
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return "[invalid-proxy-url]";
  }
};

/**
 * 严格校验并构造手动代理地址（支持 IPv6，拒绝路径/凭据注入）
 * @param protocol - 代理协议
 * @param host - 代理主机（不含协议、路径、空格或凭据）
 * @param port - 代理端口（1-65535）
 * @returns 校验结果（有效 URL 或错误信息）
 */
export const parseManualProxyUrl = (
  protocol: string,
  host: string,
  port: number,
): { ok: true; url: string } | { ok: false; error: string } => {
  if (!isManualProxyProtocol(protocol)) {
    return { ok: false, error: `unsupported proxy protocol: ${protocol}` };
  }
  const trimmedHost = host.trim();
  if (!trimmedHost) return { ok: false, error: "proxy host is empty" };
  if (/[\s/?#@]/.test(trimmedHost) || trimmedHost.includes("://")) {
    return { ok: false, error: "invalid proxy host" };
  }
  const numericPort = Number(port);
  if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
    return { ok: false, error: "invalid proxy port" };
  }
  const authorityHost =
    trimmedHost.includes(":") && !trimmedHost.startsWith("[") ? `[${trimmedHost}]` : trimmedHost;
  const candidate = `${protocol}://${authorityHost}:${numericPort}`;
  try {
    const parsed = new URL(candidate);
    if (
      parsed.username ||
      parsed.password ||
      (parsed.pathname !== "/" && parsed.pathname !== "") ||
      parsed.search ||
      parsed.hash
    ) {
      return { ok: false, error: "invalid proxy authority" };
    }
    return { ok: true, url: candidate };
  } catch {
    return { ok: false, error: "malformed proxy URL" };
  }
};

/**
 * 单一代理连接池封装：先建新连接池再原子切换并销毁旧连接池，避免异常残留或泄漏
 */
class ManagedProxyPool {
  private agent: Dispatcher | null = null;
  private url = "";
  private readonly label: string;

  constructor(label: string) {
    this.label = label;
  }

  /**
   * 获取或重建指定地址的代理连接池
   * @param url - 代理地址
   * @returns 可用的 Undici Dispatcher
   */
  async acquire(url: string): Promise<Dispatcher> {
    if (this.agent && this.url === url) return this.agent;
    const { ProxyAgent, Socks5ProxyAgent } = await import("undici");
    const next = url.startsWith("socks5://") ? new Socks5ProxyAgent(url) : new ProxyAgent(url);
    const prev = this.agent;
    this.agent = next;
    this.url = url;
    prev?.close().catch(() => {});
    systemLog.info(`[proxy] ${this.label} proxy=${redactProxyUrl(url)}`);
    return next;
  }

  /**
   * 释放当前代理连接池
   */
  retire(): void {
    const prev = this.agent;
    this.agent = null;
    this.url = "";
    prev?.close().catch(() => {});
  }
}

const globalPool = new ManagedProxyPool("node fetch");
const ytmusicPool = new ManagedProxyPool("ytmusic fetch");
let defaultDispatcher: Dispatcher | null = null;
let globalProxyUrl: string | null = null;

/** 当前手动代理地址；off 或配置无效时返回 null，保持原生直连行为 */
export const getNetworkProxyUrl = (): string | null => {
  const config = store.get("system.networkProxy");
  if (!config || config.protocol === "off") return null;
  const parsed = parseManualProxyUrl(config.protocol, config.host, config.port);
  return parsed.ok ? parsed.url : null;
};

/**
 * 解析 YouTube Music 独立代理路由结果
 * @returns 路由模式与代理地址，手动配置无效时显式返回错误
 */
export const resolveYTMusicProxyRoute = ():
  { ok: true; url: string | null; dedicated: boolean } | { ok: false; error: string } => {
  const config = store.get("system.ytmusicProxy");
  if (!config || config.mode === "follow") {
    ytmusicPool.retire();
    return { ok: true, url: getNetworkProxyUrl(), dedicated: false };
  }
  if (config.mode === "direct") {
    ytmusicPool.retire();
    return { ok: true, url: null, dedicated: true };
  }
  const parsed = parseManualProxyUrl(config.mode, config.host, config.port);
  if (!parsed.ok) {
    ytmusicPool.retire();
    return parsed;
  }
  return { ok: true, url: parsed.url, dedicated: true };
};

/**
 * 获取 YouTube Music 当前是否使用与全局不同的代理策略
 * @returns 是否启用了独立策略（direct 或独立代理）
 */
export const isYTMusicProxyDedicated = (): boolean => {
  const mode = store.get("system.ytmusicProxy")?.mode;
  return Boolean(mode && mode !== "follow");
};

/**
 * 使用指定连接池发起 Node fetch 请求
 * @param input - 目标 URL
 * @param init - fetch 请求参数
 * @param url - 代理地址，null 时直连
 * @param pool - 对应的连接池实例
 * @returns 响应对象
 */
const fetchViaPool = async (
  input: string | URL,
  init: RequestInit | undefined,
  url: string | null,
  pool: ManagedProxyPool,
): Promise<Response> => {
  const { fetch, Agent } = await import("undici");
  let dispatcher: Dispatcher;
  if (url) {
    dispatcher = await pool.acquire(url);
  } else {
    defaultDispatcher ??= new Agent({
      connect: {
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
      },
    });
    dispatcher = defaultDispatcher;
  }
  return fetch(input, { ...(init as RequestInit), dispatcher } as Parameters<
    typeof fetch
  >[1]) as unknown as Promise<Response>;
};

/** Node fetch 包装：首次请求才加载网络库，并复用当前代理连接池 */
export const fetchWithProxy = async (input: string | URL, init?: RequestInit): Promise<Response> =>
  fetchViaPool(input, init, getNetworkProxyUrl(), globalPool);

/**
 * YouTube Music 专用 Node fetch 包装，手动代理配置无效时显式抛错而非静默直连
 * @param input - 目标 URL
 * @param init - fetch 请求参数
 * @returns 响应对象
 */
export const fetchWithYTMusicProxy = async (
  input: string | URL,
  init?: RequestInit,
): Promise<Response> => {
  const route = resolveYTMusicProxyRoute();
  if (!route.ok) {
    throw new Error("Invalid YouTube Music proxy configuration");
  }
  try {
    return await fetchViaPool(input, init, route.url, route.dedicated ? ytmusicPool : globalPool);
  } catch (error) {
    const signal = init?.signal;
    const underlying = error instanceof Error ? (error.cause ?? error) : undefined;
    const code = (underlying as { code?: unknown } | undefined)?.code;
    const safeCode =
      typeof code === "string" && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? code : undefined;
    const timeout =
      (error instanceof Error && error.name === "TimeoutError") ||
      (signal?.reason instanceof Error && signal.reason.name === "TimeoutError") ||
      safeCode === "ETIMEDOUT" ||
      /^UND_ERR_(CONNECT|HEADERS|BODY)_TIMEOUT$/.test(safeCode ?? "");
    if (signal?.aborted && !timeout) signal.throwIfAborted();
    const mode = route.dedicated ? "dedicated" : "follow";
    const protocol = route.url ? new URL(route.url).protocol.slice(0, -1) : "direct";
    const message = `YTMusic fetch ${timeout ? "timeout" : "failed"} (${mode}/${protocol}, ${safeCode ?? "no-code"})`;
    systemLog.warn(`[proxy] ${message}`);
    const failure = new Error(message);
    if (timeout) failure.name = "TimeoutError";
    throw failure;
  }
};

/** 让全局 fetch 跟随代理设置；从未配置代理时不加载网络库 */
export const applyGlobalFetchProxy = async (): Promise<void> => {
  const url = getNetworkProxyUrl();
  if (url === globalProxyUrl) return;
  const { setGlobalDispatcher, Agent } = await import("undici");
  if (url) {
    setGlobalDispatcher(await globalPool.acquire(url));
  } else {
    setGlobalDispatcher(new Agent());
    globalPool.retire();
  }
  globalProxyUrl = url;
};

/**
 * 为 Chromium 会话应用代理设置；关闭时强制直连，不跟随系统代理
 * @param ses - 目标会话
 */
const applySessionProxy = (ses: Session): Promise<void> => {
  const url = getNetworkProxyUrl();
  return ses.setProxy(url ? { mode: "fixed_servers", proxyRules: url } : { mode: "direct" });
};

/** 将代理设置同步到所有已存在的 Chromium 会话 */
export const applySessionsProxy = async (): Promise<void> => {
  const sessions = new Set([
    session.defaultSession,
    ...webContents.getAllWebContents().map((contents) => contents.session),
  ]);
  await Promise.all([...sessions].map(applySessionProxy));
};

/** 新建的会话创建时即应用代理设置，需在 app ready 之前调用 */
export const initNetworkProxy = (): void => {
  applyGlobalFetchProxy().catch((err) => systemLog.warn("[proxy] apply fetch proxy failed", err));
  app.on("session-created", (ses) => {
    applySessionProxy(ses).catch((err) =>
      systemLog.warn("[proxy] apply session proxy failed", err),
    );
  });
};

/** 测试当前代理是否可用 */
export const testNetworkProxy = async (): Promise<boolean> => {
  if (!getNetworkProxyUrl()) return false;
  try {
    const res = await fetchWithProxy(PROXY_TEST_URL, { signal: AbortSignal.timeout(8000) });
    return res.ok;
  } catch (err) {
    systemLog.warn("[proxy] test failed", err);
    return false;
  }
};

/**
 * 测试当前 YouTube Music 独立代理是否可连通 YouTube Music（无效配置直接返回 false）
 * @returns 是否连通成功
 */
export const testYTMusicProxy = async (): Promise<boolean> => {
  const route = resolveYTMusicProxyRoute();
  if (!route.ok) return false;
  try {
    const res = await fetchWithYTMusicProxy(YTMUSIC_PROXY_TEST_URL, {
      signal: AbortSignal.timeout(8000),
    });
    return res.ok || res.status === 204;
  } catch {
    return false;
  }
};
