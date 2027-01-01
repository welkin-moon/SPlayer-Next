import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { SystemConfig } from "@shared/types/settings";
import { CONFIG_META_VERSION_KEY, type ConfigImportResult } from "@shared/config/backup";
import { buildReplacedConfig } from "@main/store/replace";
import { migrations } from "@main/store/migrations";
import { deepMerge } from "@main/store/utils";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  phase: "idle",
  storeData: {} as SystemConfig,
  set: vi.fn(),
  setAndFlush: vi.fn(),
  get: vi.fn(),
  clear: vi.fn(),
  replaceAll: vi.fn(),
  sync: vi.fn(),
  broadcast: vi.fn(),
  showSaveDialog: vi.fn(),
  showOpenDialog: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
  default: {
    readFile: mocks.readFile,
    writeFile: mocks.writeFile,
  },
}));
vi.mock("electron", () => ({
  dialog: {
    showSaveDialog: mocks.showSaveDialog,
    showOpenDialog: mocks.showOpenDialog,
  },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, handler),
  },
}));
vi.mock("@main/store", () => ({
  store: {
    get store() {
      return mocks.storeData;
    },
    set: mocks.set,
    setAndFlush: mocks.setAndFlush,
    get: mocks.get,
    clear: mocks.clear,
    replaceAll: mocks.replaceAll,
  },
}));
vi.mock("@main/services/localLyricRepo", () => ({ pruneLocalLyricRepos: vi.fn() }));
vi.mock("@main/services/updater", () => ({
  getUpdateState: () => ({ phase: mocks.phase }),
  syncUpdateChannel: mocks.sync,
}));
vi.mock("@main/utils/logger", () => ({
  systemLog: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));
vi.mock("@main/utils/powerBlocker", () => ({ refreshPowerBlocker: vi.fn() }));
vi.mock("@main/utils/config", () => ({ isWin: true }));
vi.mock("@main/utils/broadcast", () => ({ broadcast: mocks.broadcast }));
vi.mock("@main/services/media", () => ({}));
vi.mock("@main/services/lastfm", () => ({}));
vi.mock("@main/services/engine", () => ({}));
vi.mock("@main/window", () => ({}));
vi.mock("@main/server", () => ({}));
vi.mock("@main/services/mcp/http", () => ({}));
vi.mock("@main/services/orpheus", () => ({}));
vi.mock("@main/services/thumbnail", () => ({}));
vi.mock("@main/apis/kugou/modules/login_qr", () => ({ cancelKugouQrLogin: vi.fn() }));
vi.mock("./vocalBalance", () => ({ syncVocalSettings: vi.fn() }));

import { registerConfigIpc } from "./config";

describe("更新配置入口", () => {
  beforeEach(() => {
    mocks.phase = "idle";
    mocks.storeData = structuredClone(defaultSystemConfig);
    mocks.handlers.clear();
    registerConfigIpc();
  });

  it.each([
    ["config:set", [null, "update.channel", "stable"], "setAndFlush"],
    ["config:reset", [], "clear"],
    ["config:replaceAll", [null, { update: { channel: "beta" } }], "replaceAll"],
  ] as const)("%s 写入后同步更新器，安装启动中拒绝改动", (channel, args, method) => {
    const invoke = mocks.handlers.get(channel)!;
    const result = invoke(...args);
    expect(mocks[method]).toHaveBeenCalledOnce();
    expect(mocks.sync).toHaveBeenCalledOnce();
    expect(mocks[method].mock.invocationCallOrder[0]).toBeLessThan(
      mocks.sync.mock.invocationCallOrder[0],
    );
    if (channel !== "config:set") {
      expect(result).toBe(mocks.storeData);
    }
    mocks.phase = "installing";
    expect(() => invoke(...args)).toThrow("安装启动中");
    expect(mocks[method]).toHaveBeenCalledOnce();
  });

  it("非法通道不能写入配置", () => {
    expect(() => mocks.handlers.get("config:set")!(null, "update.channel", "invalid")).toThrow(
      "无效的更新通道",
    );
    expect(mocks.setAndFlush).not.toHaveBeenCalled();
    expect(mocks.sync).not.toHaveBeenCalled();
  });

  it("config:replaceAll 拒绝非对象输入并透传 portable 选项", () => {
    const invoke = mocks.handlers.get("config:replaceAll")!;
    expect(() => invoke(null, null)).toThrow("无效的配置数据");
    expect(() => invoke(null, ["bad"])).toThrow("无效的配置数据");
    expect(mocks.replaceAll).not.toHaveBeenCalled();

    invoke(null, { player: { autoPlay: true } }, { portable: true });
    expect(mocks.replaceAll).toHaveBeenCalledWith(
      { player: { autoPlay: true } },
      { portable: true },
    );
  });
});

describe("配置备份导出与导入预览 IPC", () => {
  beforeEach(() => {
    mocks.phase = "idle";
    mocks.storeData = structuredClone(defaultSystemConfig);
    mocks.storeData.mcp.accessKey = "local-secret-access-key";
    mocks.storeData.mcp.enabled = true;
    mocks.storeData.download.dir = "C:\\Users\\demo\\Music";
    mocks.storeData.player.outputDevice = "Built-in Audio";
    mocks.storeData.player.volume = 0.65;
    mocks.handlers.clear();
    registerConfigIpc();
  });

  it("config:exportToFile 写入脱敏的 v2 备份且不泄露 mcp.accessKey", async () => {
    mocks.showSaveDialog.mockResolvedValue({
      canceled: false,
      filePath: "C:\\tmp\\backup.json",
    });
    mocks.writeFile.mockResolvedValue(undefined);

    const invoke = mocks.handlers.get("config:exportToFile")!;
    const res = await invoke(null, {
      appVersion: "1.2.1",
      options: { portable: true, includeTheme: true, includeUiPrefs: true },
      renderer: {
        settings: { locale: "en-US" },
        theme: { mode: "dark" },
        status: { repeatMode: "one" },
      },
    });

    expect(res).toEqual({ ok: true });
    expect(mocks.writeFile).toHaveBeenCalledOnce();
    const [, content] = mocks.writeFile.mock.calls[0] as [string, string];
    expect(content).not.toContain("local-secret-access-key");
    const written = JSON.parse(content);
    expect(written.schemaVersion).toBe(2);
    expect(written.portable).toBe(true);
    expect(written.main.mcp.accessKey).toBeUndefined();
    expect(written.main.download.dir).toBeUndefined();
    expect(written.main.player.outputDevice).toBeUndefined();
    expect(written.main.player.volume).toBe(0.65);
    expect(written.renderer.theme).toEqual({ mode: "dark" });
    expect(written.renderer.status).toEqual({ repeatMode: "one" });
  });

  it("config:exportToFile 在取消或写入失败时返回对应原因", async () => {
    const invoke = mocks.handlers.get("config:exportToFile")!;
    mocks.showSaveDialog.mockResolvedValue({ canceled: true });
    expect(
      await invoke(null, { appVersion: "1.2.1", options: { portable: true }, renderer: {} }),
    ).toEqual({
      ok: false,
      reason: "canceled",
    });

    mocks.showSaveDialog.mockResolvedValue({ canceled: false, filePath: "C:\\tmp\\fail.json" });
    mocks.writeFile.mockRejectedValue(new Error("EACCES"));
    expect(
      await invoke(null, { appVersion: "1.2.1", options: { portable: true }, renderer: {} }),
    ).toEqual({
      ok: false,
      reason: "writeFailed",
    });
  });

  it("config:importFromFile 返回校验后的预览信息与告警，并拒绝无效文件", async () => {
    const invoke = mocks.handlers.get("config:importFromFile")!;
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["C:\\backups\\my-settings.json"],
    });
    mocks.readFile.mockResolvedValue(
      JSON.stringify({
        type: "splayer-settings",
        schemaVersion: 2,
        appVersion: "1.2.1",
        exportedAt: 1_750_000_000_000,
        portable: true,
        main: {
          player: { autoPlay: true },
          mcp: { accessKey: "should-be-ignored" },
          bogusKey: 1,
        },
        renderer: {
          settings: { locale: "en-US" },
          theme: { mode: "dark" },
          user: { token: "nope" },
        },
      }),
    );

    const res = (await invoke(null)) as ConfigImportResult;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.preview.fileName).toBe("my-settings.json");
    expect(res.preview.schemaVersion).toBe(2);
    expect(res.preview.portable).toBe(true);
    expect(res.preview.sections).toEqual(["main", "settings", "theme"]);
    expect(res.preview.warnings).toEqual(
      expect.arrayContaining([
        { code: "redacted_secret", path: "main.mcp.accessKey" },
        { code: "unknown_key", path: "main.bogusKey" },
        { code: "excluded_section", path: "renderer.user" },
      ]),
    );
    expect((res.data.main.mcp as Record<string, unknown> | undefined)?.accessKey).toBeUndefined();

    // Windows 和 POSIX 的绝对路径都只在预览中显示 basename，不能泄露目录。
    mocks.showOpenDialog.mockResolvedValue({
      canceled: false,
      filePaths: ["/home/runner/backups/portable.json"],
    });
    const posix = (await invoke(null)) as ConfigImportResult;
    expect(posix.ok).toBe(true);
    if (posix.ok) expect(posix.preview.fileName).toBe("portable.json");

    // JSON 语法错误返回 parseFailed
    mocks.readFile.mockResolvedValue("{bad json");
    expect(await invoke(null)).toEqual({ ok: false, reason: "parseFailed" });

    // 非 SPlayer 备份结构返回 invalidPayload
    mocks.readFile.mockResolvedValue(JSON.stringify({ type: "other", main: {} }));
    expect(await invoke(null)).toEqual({ ok: false, reason: "invalidPayload" });

    // 读取异常返回 readFailed
    mocks.readFile.mockRejectedValue(new Error("ENOENT"));
    expect(await invoke(null)).toEqual({ ok: false, reason: "readFailed" });
  });
});

describe("buildReplacedConfig 安全替换与迁移", () => {
  it("便携导入保留本机 mcp.accessKey 与所有本机路径/设备/窗口状态，并剥离未知键", () => {
    const current = structuredClone(defaultSystemConfig);
    current.mcp.accessKey = "keep-local-mcp-key";
    current.player.outputDevice = "Local-Headphones";
    current.library.scanDirs = ["D:\\LocalMusic"];
    current.download.dir = "D:\\LocalDownloads";
    current.cache.dir = "D:\\LocalCache";
    current.localLyric.repoDirs = ["D:\\LocalLyrics"];
    current.system.onboardingCompleted = true;
    current.system.agreedAgreementVersion = 4;
    current.windowStates.main.width = 1600;

    const replaced = buildReplacedConfig(
      current,
      {
        player: { autoPlay: true, outputDevice: "Other-PC-Device", unknownPlayerKey: 1 },
        library: { scanDirs: ["/Users/other/Music"] },
        download: { dir: "/Users/other/Downloads", quality: "hi-res" },
        cache: { dir: "/Users/other/Cache" },
        localLyric: { repoDirs: ["/Users/other/Lyrics"], enableLocalLyricOverride: true },
        mcp: { enabled: true, accessKey: "attacker-key" },
        system: { onboardingCompleted: false, agreedAgreementVersion: 0, uiZoom: 125 },
        windowStates: { main: { width: 900, height: 600, x: 10, y: 10, maximized: false } },
        arbitraryExtraRoot: "should-disappear",
      },
      { portable: true },
    );

    expect(replaced.mcp.accessKey).toBe("keep-local-mcp-key");
    expect(replaced.mcp.enabled).toBe(true);
    expect(replaced.player.autoPlay).toBe(true);
    expect(replaced.player.outputDevice).toBe("Local-Headphones");
    expect(replaced.library.scanDirs).toEqual(["D:\\LocalMusic"]);
    expect(replaced.download.dir).toBe("D:\\LocalDownloads");
    expect(replaced.download.quality).toBe("hi-res");
    expect(replaced.cache.dir).toBe("D:\\LocalCache");
    expect(replaced.localLyric.repoDirs).toEqual(["D:\\LocalLyrics"]);
    expect(replaced.localLyric.enableLocalLyricOverride).toBe(true);
    expect(replaced.system.onboardingCompleted).toBe(true);
    expect(replaced.system.agreedAgreementVersion).toBe(4);
    expect(replaced.system.uiZoom).toBe(125);
    expect(replaced.windowStates.main.width).toBe(1600);
    expect((replaced as unknown as Record<string, unknown>).arbitraryExtraRoot).toBeUndefined();
    expect(
      (replaced.player as unknown as Record<string, unknown>).unknownPlayerKey,
    ).toBeUndefined();
  });

  it("执行缺失迁移（alpha -> beta 与旧 AMLL 镜像清零），并保留本机 mcp.accessKey 与显式 null", () => {
    const current = structuredClone(defaultSystemConfig);
    current.mcp.accessKey = "keep-local-mcp-key";

    const replaced = buildReplacedConfig(current, {
      update: { channel: "alpha" },
      lyric: { amllDbServer: "https://amlldb.bikonoo.com/%p/%s.ttml" },
      mcp: { accessKey: "old-key" },
      hotkeys: {
        globalEnabled: false,
        bindings: {
          "player.togglePlay": { inApp: null, global: null },
        },
      },
    });

    expect(replaced.update.channel).toBe("beta");
    expect(replaced.lyric.amllDbServer).toBe("");
    expect((replaced as unknown as Record<string, unknown>)[CONFIG_META_VERSION_KEY]).toBe(3);
    expect(replaced.mcp.accessKey).toBe("keep-local-mcp-key");
    expect(replaced.hotkeys.globalEnabled).toBe(false);
    expect(replaced.hotkeys.bindings["player.togglePlay"]).toEqual({ inApp: null, global: null });
  });

  it("非法 update.channel 回退到默认 stable 通道", () => {
    const current = structuredClone(defaultSystemConfig);
    const replaced = buildReplacedConfig(current, {
      update: { channel: "nightly-invalid" },
    });
    expect(replaced.update.channel).toBe("stable");
  });
});

it.each(["D:\\Lyrics", ""])("迁移旧版歌词库目录 %j 和开关", (repoDir) => {
  const localLyric = { repoDir, enableLocalTTMLOverride: !!repoDir };
  const config = deepMerge(defaultSystemConfig, { localLyric });
  migrations.find((migration) => migration.version === 3)!.migrate(config);
  expect(config.localLyric).toEqual({
    repoDirs: repoDir ? [repoDir] : [],
    enableLocalLyricOverride: !!repoDir,
  });
});
