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

describe("网易云持久化虚拟设备标识", () => {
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
    state.db?.close();
    state.db = null;
  });

  it("首次生成 52 位十六进制 deviceId 并持久化，跨进程重启与登出保持一致", async () => {
    const firstMod = await import("./device");
    const firstId = firstMod.getDeviceId();
    expect(firstId).toMatch(/^[0-9A-F]{52}$/);
    expect(firstMod.getDeviceId()).toBe(firstId);

    const sessions = await import("@main/database/sessions");
    sessions.clearSessionCookies("netease");

    vi.resetModules();
    const secondMod = await import("./device");
    expect(secondMod.getDeviceId()).toBe(firstId);
  });

  it("首次迁移时沿用旧登录会话里已有的 deviceId", async () => {
    const sessions = await import("@main/database/sessions");
    const legacyId = "A".repeat(52);
    sessions.saveSessionCookies("netease", { MUSIC_U: "token", deviceId: legacyId });

    const device = await import("./device");
    expect(device.getDeviceId()).toBe(legacyId);
    expect(sessions.getDeviceSession("netease").deviceId).toBe(legacyId);
  });

  it("显式设置或重新生成 deviceId 后会同步持久化", async () => {
    const device = await import("./device");
    const customId = "B".repeat(52);
    device.setDeviceId(customId);
    expect(device.getDeviceId()).toBe(customId);

    vi.resetModules();
    const reloaded = await import("./device");
    expect(reloaded.getDeviceId()).toBe(customId);

    const rotated = reloaded.regenerateDeviceId();
    expect(rotated).toMatch(/^[0-9A-F]{52}$/);
    expect(rotated).not.toBe(customId);

    vi.resetModules();
    const afterRotate = await import("./device");
    expect(afterRotate.getDeviceId()).toBe(rotated);
  });

  it("数据库不可用时平滑回退到稳定内存态", async () => {
    state.db?.close();
    state.db = null;

    const device = await import("./device");
    const id = device.getDeviceId();
    expect(id).toMatch(/^[0-9A-F]{52}$/);
    expect(device.getDeviceId()).toBe(id);
  });
});
