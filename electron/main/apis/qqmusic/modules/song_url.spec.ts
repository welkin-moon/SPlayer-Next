// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));

vi.mock("@main/database/index", () => ({
  getDb: () => {
    if (!state.db) throw new Error("Database not initialized");
    return state.db;
  },
}));
vi.mock("@main/utils/logger", () => ({
  coreLog: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

/**
 * 构造返回单条可用 vkey 直链的模拟响应
 * @param filename - 期望命中的文件名
 * @returns 模拟 fetch 响应
 */
const makeVkeyResponse = (filename: string): Response =>
  new Response(
    JSON.stringify({
      code: 0,
      req_0: {
        code: 0,
        data: {
          sip: ["https://isure.stream.qqmusic.qq.com/"],
          midurlinfo: [{ filename, purl: `${filename}?vkey=ok` }],
        },
      },
    }),
  );

describe("QQ 音乐直链解析持久化设备 guid", () => {
  beforeEach(() => {
    vi.resetModules();
    state.db = new DatabaseSync(":memory:");
    state.db.exec(`CREATE TABLE account_sessions (
      platform TEXT PRIMARY KEY,
      cookies TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER NOT NULL
    )`);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    state.db?.close();
    state.db = null;
  });

  it("连续请求与进程重启复用同一个持久化 guid，且不污染 Cookie 请求头", async () => {
    const sessions = await import("@main/database/sessions");
    sessions.saveSessionCookies("qqmusic", { uin: "10086", qm_keyst: "secret-key" });

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        req_0: { param: { filename: string[] } };
      };
      return makeVkeyResponse(body.req_0.param.filename[0]!);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { default: songUrl } = await import("./song_url");
    const first = await songUrl({ mid: "001abc", level: "hq" });
    const second = await songUrl({ mid: "002def", level: "lossless" });
    expect(first).toMatchObject({ code: 200 });
    expect(second).toMatchObject({ code: 200 });

    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    const firstGuid = firstBody.req_0.param.guid as string;
    expect(firstGuid).toMatch(/^[0-9a-f]{32}$/);
    expect(secondBody.req_0.param.guid).toBe(firstGuid);

    // 确认 guid 不会泄漏到 Cookie 请求头
    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>;
    expect(headers.Cookie).toBe("uin=10086; qm_keyst=secret-key");
    expect(headers.Cookie).not.toContain("guid=");

    // 登出与进程重启后仍保持同一虚拟设备 guid
    sessions.clearSessionCookies("qqmusic");
    vi.resetModules();
    const { default: reloadedSongUrl } = await import("./song_url");
    await reloadedSongUrl({ mid: "003ghi", level: "hq" });
    const thirdBody = JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body));
    expect(thirdBody.req_0.param.guid).toBe(firstGuid);
  });

  it("数据库不可用时平滑回退到稳定内存态 guid", async () => {
    state.db?.close();
    state.db = null;

    const { getQQMusicGuid } = await import("./song_url");
    const guid = getQQMusicGuid();
    expect(guid).toMatch(/^[0-9a-f]{32}$/);
    expect(getQQMusicGuid()).toBe(guid);
  });
});
