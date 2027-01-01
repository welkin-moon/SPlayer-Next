import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  search: vi.fn(),
  cookies: {} as Record<string, string>,
}));

vi.mock("@main/utils/logger", () => ({
  coreLog: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));
vi.mock("@main/database/sessions", () => ({
  getSessionCookies: () => mocks.cookies,
  saveSessionCookies: (_platform: string, next: Record<string, string>) => {
    mocks.cookies = { ...next };
  },
  clearSessionCookies: () => {
    mocks.cookies = {};
  },
}));

vi.mock("./core/request", () => ({
  requestInnerTube: vi.fn(),
}));
vi.mock("./modules", () => ({
  modules: {
    search: mocks.search,
    song_url: vi.fn(),
    user_detail: vi.fn(),
  },
}));

import {
  callYTMusic,
  clearYTMusicCache,
  clearYTMusicCookies,
  replaceYTMusicCookies,
  sanitizeYTMusicCookieInput,
} from "./index";
import { getYTMusicSessionSnapshot, mergeYTMusicResponseCookies } from "./core/session";

describe("ytmusic cache session generation, coalescing & cookie sanitization", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearYTMusicCache();
    clearYTMusicCookies();
  });

  it("coalesces concurrent identical requests and normalizes param key order", async () => {
    let resolveSearch!: (value: unknown) => void;
    mocks.search.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSearch = resolve;
        }),
    );

    const p1 = callYTMusic("search", { keywords: "test", limit: 10 });
    const p2 = callYTMusic("search", { limit: 10, keywords: "test" });
    resolveSearch({ code: 200, total: 1, hasMore: false, songs: [{ id: "v1" }] });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(mocks.search).toHaveBeenCalledTimes(1);
  });

  it("atomically replaces cookies, invalidates cache, and blocks stale in-flight write-back", async () => {
    replaceYTMusicCookies({ "__Secure-3PAPISID": "old_secure", SAPISID: "old_sap" });
    let resolveOld!: (value: unknown) => void;
    mocks.search
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({
        code: 200,
        total: 1,
        hasMore: false,
        songs: [{ id: "authed_song" }],
      });

    const staleReq = callYTMusic("search", { keywords: "hello" });
    replaceYTMusicCookies({ SAPISID: "new_only" });
    expect(mocks.cookies).toEqual({ SAPISID: "new_only" });

    resolveOld({ code: 200, total: 1, hasMore: false, songs: [{ id: "anon_song" }] });
    await staleReq;

    const freshRes = await callYTMusic<{ songs: Array<{ id: string }> }>("search", {
      keywords: "hello",
    });
    expect(freshRes.songs[0].id).toBe("authed_song");
    expect(mocks.search).toHaveBeenCalledTimes(2);
  });

  it("sanitizes Cookie-Editor JSON, Netscape cookies.txt, Cookie: prefix, and rejects invalid/incomplete inputs", () => {
    expect(sanitizeYTMusicCookieInput("Cookie: SAPISID=abc123; SID=xyz")).toEqual({
      ok: true,
      cookies: { SAPISID: "abc123", SID: "xyz" },
    });

    const jsonExport = JSON.stringify([
      { name: "SAPISID", value: "json_sap", domain: ".youtube.com" },
      { name: "__Secure-3PSID", value: "json_psid", domain: ".youtube.com" },
      { name: "OTHER", value: "skip_me", domain: ".example.com" },
    ]);
    expect(sanitizeYTMusicCookieInput(jsonExport)).toEqual({
      ok: true,
      cookies: { SAPISID: "json_sap", "__Secure-3PSID": "json_psid" },
    });

    const netscape = [
      "# Netscape HTTP Cookie File",
      ".youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\tnet_sap",
      "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tHSID\tnet_hsid",
    ].join("\n");
    expect(sanitizeYTMusicCookieInput(netscape)).toEqual({
      ok: true,
      cookies: { SAPISID: "net_sap", HSID: "net_hsid" },
    });

    expect(sanitizeYTMusicCookieInput("bare_sapisid_value_without_equals")).toEqual({
      ok: false,
      error: "missing_sapisid",
    });
    expect(sanitizeYTMusicCookieInput("SAPISID=only_sapisid")).toEqual({
      ok: false,
      error: "incomplete_cookie",
    });
    expect(sanitizeYTMusicCookieInput("SAPISID=abc\r\nX-Evil: 1")).toEqual({
      ok: false,
      error: "invalid_cookie",
    });
    expect(sanitizeYTMusicCookieInput("")).toEqual({
      ok: false,
      error: "invalid_cookie",
    });
  });

  it("persists rotated Set-Cookie values for active session and ignores expired or stale generations", () => {
    replaceYTMusicCookies({
      SAPISID: "sap_1",
      SID: "sid_1",
      "__Secure-1PSIDTS": "ts_old",
    });
    const snap = getYTMusicSessionSnapshot();

    const updated = mergeYTMusicResponseCookies(
      [
        "__Secure-1PSIDTS=ts_new; Path=/; Secure; HttpOnly",
        "__Secure-3PSIDTS=ts3_new; Path=/; Secure",
        "SID=deleted; Max-Age=0; Path=/",
        "UNRELATED=ignored; Path=/",
      ],
      snap.generation,
    );
    expect(updated).toBe(true);
    expect(mocks.cookies).toEqual({
      SAPISID: "sap_1",
      SID: "sid_1",
      "__Secure-1PSIDTS": "ts_new",
      "__Secure-3PSIDTS": "ts3_new",
    });

    // 登出后旧代次响应不得回写复活已清除的会话
    clearYTMusicCookies();
    expect(
      mergeYTMusicResponseCookies(["__Secure-1PSIDTS=ts_stale; Path=/"], snap.generation),
    ).toBe(false);
    expect(mocks.cookies).toEqual({});
  });
});
