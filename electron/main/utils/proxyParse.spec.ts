import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  networkProxy: { protocol: "off", host: "127.0.0.1", port: 7890 },
  ytmusicProxy: { mode: "follow", host: "127.0.0.1", port: 7890 },
}));

vi.mock("electron", () => ({
  app: { on: vi.fn() },
  session: { defaultSession: { setProxy: vi.fn() } },
  webContents: { getAllWebContents: () => [] },
}));
vi.mock("@main/store", () => ({
  store: {
    get: (key: string) => {
      if (key === "system.networkProxy") return state.networkProxy;
      if (key === "system.ytmusicProxy") return state.ytmusicProxy;
      return undefined;
    },
  },
}));
vi.mock("@main/utils/logger", () => ({
  systemLog: { info: vi.fn(), warn: vi.fn() },
}));

import {
  getNetworkProxyUrl,
  parseManualProxyUrl,
  redactProxyUrl,
  resolveYTMusicProxyRoute,
} from "./proxy";

describe("proxy URL parsing and ytmusicProxy routing", () => {
  beforeEach(() => {
    state.networkProxy = { protocol: "off", host: "127.0.0.1", port: 7890 };
    state.ytmusicProxy = { mode: "follow", host: "127.0.0.1", port: 7890 };
  });

  it("accepts http, https, socks5 and IPv6 proxy hosts and rejects invalid inputs", () => {
    expect(parseManualProxyUrl("http", "127.0.0.1", 7890)).toEqual({
      ok: true,
      url: "http://127.0.0.1:7890",
    });
    expect(parseManualProxyUrl("https", "proxy.local", 8443)).toEqual({
      ok: true,
      url: "https://proxy.local:8443",
    });
    expect(parseManualProxyUrl("socks5", "127.0.0.1", 1080)).toEqual({
      ok: true,
      url: "socks5://127.0.0.1:1080",
    });
    expect(parseManualProxyUrl("socks5", "::1", 1080)).toEqual({
      ok: true,
      url: "socks5://[::1]:1080",
    });
    expect(parseManualProxyUrl("socks5", "", 1080).ok).toBe(false);
    expect(parseManualProxyUrl("http", "127.0.0.1/path", 7890).ok).toBe(false);
    expect(parseManualProxyUrl("http", "user:pass@127.0.0.1", 7890).ok).toBe(false);
    expect(parseManualProxyUrl("http", "127.0.0.1", 70000).ok).toBe(false);
  });

  it("redacts credentials from proxy URLs before logging", () => {
    expect(redactProxyUrl("http://alice:secret@127.0.0.1:7890")).toBe("http://***@127.0.0.1:7890");
    expect(redactProxyUrl("socks5://127.0.0.1:1080")).toBe("socks5://127.0.0.1:1080");
  });

  it("resolves global socks5 proxy and independent ytmusicProxy modes accurately", () => {
    state.networkProxy = { protocol: "socks5", host: "127.0.0.1", port: 7890 };
    expect(getNetworkProxyUrl()).toBe("socks5://127.0.0.1:7890");
    expect(resolveYTMusicProxyRoute()).toEqual({
      ok: true,
      url: "socks5://127.0.0.1:7890",
      dedicated: false,
    });

    state.ytmusicProxy = { mode: "direct", host: "", port: 0 };
    expect(resolveYTMusicProxyRoute()).toEqual({ ok: true, url: null, dedicated: true });

    state.ytmusicProxy = { mode: "socks5", host: "127.0.0.1", port: 10808 };
    expect(resolveYTMusicProxyRoute()).toEqual({
      ok: true,
      url: "socks5://127.0.0.1:10808",
      dedicated: true,
    });

    state.ytmusicProxy = { mode: "socks5", host: "", port: 10808 };
    expect(resolveYTMusicProxyRoute().ok).toBe(false);
  });
});
