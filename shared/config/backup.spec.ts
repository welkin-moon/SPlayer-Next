import { describe, expect, it } from "vitest";
import { defaultSystemConfig } from "../defaults/settings";
import {
  CONFIG_BACKUP_SCHEMA_VERSION,
  CONFIG_BACKUP_TYPE,
  CONFIG_META_VERSION_KEY,
  createConfigBackup,
  mergeRestoredSettingsState,
  mergeRestoredStatusState,
  parseConfigBackup,
  pickStatusUiPreferences,
  sanitizeMainConfig,
} from "./backup";

/** 构造包含本机字段与密钥的完整主进程配置夹具 */
const makePopulatedMainConfig = () => {
  const cfg = structuredClone(defaultSystemConfig) as unknown as Record<string, unknown>;
  const player = cfg.player as Record<string, unknown>;
  player.volume = 0.72;
  player.outputDevice = "WASAPI-Speakers-1";
  player.lyricOffsets = { "123|netease": -150 };

  (cfg.library as Record<string, unknown>).scanDirs = ["D:\\Music", "E:\\FLAC"];
  (cfg.library as Record<string, unknown>).hiddenFolders = ["D:\\Music\\Hidden"];
  (cfg.download as Record<string, unknown>).dir = "D:\\Downloads";
  (cfg.cache as Record<string, unknown>).dir = "D:\\Cache";
  (cfg.localLyric as Record<string, unknown>).repoDirs = ["D:\\Lyrics"];
  (cfg.mcp as Record<string, unknown>).enabled = true;
  (cfg.mcp as Record<string, unknown>).accessKey = "super-secret-mcp-token";
  (cfg.update as Record<string, unknown>).channel = "beta";

  const system = cfg.system as Record<string, unknown>;
  system.onboardingCompleted = true;
  system.agreedAgreementVersion = 3;
  system.uiZoom = 110;

  cfg[CONFIG_META_VERSION_KEY] = 2;
  return cfg;
};

describe("shared/config/backup", () => {
  describe("createConfigBackup", () => {
    it("默认便携模式导出 v2 载荷，剥离密钥与本机字段并包含主题与界面偏好", () => {
      const backup = createConfigBackup({
        main: makePopulatedMainConfig(),
        appVersion: "1.2.1",
        exportedAt: 1_750_000_000_000,
        renderer: {
          settings: {
            locale: "en-US",
            player: { songLevel: "lossless", outputDevice: "device-abc" },
            isDesktopLyricOpen: true,
            system: { shouldBeDropped: true },
          },
          theme: {
            mode: "dark",
            source: "custom",
            customColor: "#ff5500",
            globalTint: true,
            appearanceStyle: "image",
            imageBackground: { src: "cache://bg/1.jpg", blur: 12, dim: 0.5, scale: 1.3 },
            imageBackgroundColor: "#112233",
          },
          status: {
            repeatMode: "one",
            shuffleMode: "on",
            searchPlatform: "qqmusic",
            sortPreferences: { library: { field: "artist", order: "desc" } },
            // 额外运行态字段应被过滤
            playIndex: 5,
            volume: 0.3,
          } as unknown as Record<string, unknown>,
        },
      });

      expect(backup.type).toBe(CONFIG_BACKUP_TYPE);
      expect(backup.schemaVersion).toBe(CONFIG_BACKUP_SCHEMA_VERSION);
      expect(backup.portable).toBe(true);
      expect(backup.appVersion).toBe("1.2.1");
      expect(backup.exportedAt).toBe(1_750_000_000_000);

      // 敏感密钥绝不导出
      expect((backup.main.mcp as Record<string, unknown>).accessKey).toBeUndefined();
      expect((backup.main.mcp as Record<string, unknown>).enabled).toBe(true);

      // 本机字段已剥离
      expect(backup.main.windowStates).toBeUndefined();
      expect(backup.main[CONFIG_META_VERSION_KEY]).toBeUndefined();
      expect((backup.main.player as Record<string, unknown>).outputDevice).toBeUndefined();
      expect((backup.main.player as Record<string, unknown>).volume).toBe(0.72);
      expect((backup.main.library as Record<string, unknown>).scanDirs).toBeUndefined();
      expect((backup.main.library as Record<string, unknown>).hiddenFolders).toBeUndefined();
      expect((backup.main.library as Record<string, unknown>).minDurationMs).toBe(
        defaultSystemConfig.library.minDurationMs,
      );
      expect((backup.main.download as Record<string, unknown>).dir).toBeUndefined();
      expect((backup.main.cache as Record<string, unknown>).dir).toBeUndefined();
      expect((backup.main.localLyric as Record<string, unknown>).repoDirs).toBeUndefined();
      expect((backup.main.system as Record<string, unknown>).onboardingCompleted).toBeUndefined();
      expect(
        (backup.main.system as Record<string, unknown>).agreedAgreementVersion,
      ).toBeUndefined();
      expect((backup.main.system as Record<string, unknown>).uiZoom).toBe(110);

      // 渲染端便携清洗
      expect(backup.renderer.settings).toEqual({
        locale: "en-US",
        player: { songLevel: "lossless" },
      });
      expect(backup.renderer.theme).toEqual({
        mode: "dark",
        source: "custom",
        customColor: "#ff5500",
        globalTint: true,
        appearanceStyle: "image",
        imageBackground: { src: "", blur: 12, dim: 0.5, scale: 1.3 },
        imageBackgroundColor: null,
      });
      expect(backup.renderer.status).toEqual({
        repeatMode: "one",
        shuffleMode: "on",
        searchPlatform: "qqmusic",
        sortPreferences: { library: { field: "artist", order: "desc" } },
      });
    });

    it("同机完整备份保留本机路径与窗口状态，但仍严格脱敏 mcp.accessKey", () => {
      const backup = createConfigBackup({
        main: makePopulatedMainConfig(),
        appVersion: "1.2.1",
        portable: false,
        includeTheme: false,
        includeUiPrefs: false,
        renderer: {
          settings: { locale: "zh-CN", player: { outputDevice: "device-abc" } },
          theme: { mode: "dark" },
          status: { repeatMode: "one" },
        },
      });

      expect(backup.portable).toBe(false);
      expect((backup.main.mcp as Record<string, unknown>).accessKey).toBeUndefined();
      expect(backup.main.windowStates).toBeDefined();
      expect(backup.main[CONFIG_META_VERSION_KEY]).toBe(2);
      expect((backup.main.player as Record<string, unknown>).outputDevice).toBe(
        "WASAPI-Speakers-1",
      );
      expect((backup.main.library as Record<string, unknown>).scanDirs).toEqual([
        "D:\\Music",
        "E:\\FLAC",
      ]);
      expect((backup.main.download as Record<string, unknown>).dir).toBe("D:\\Downloads");
      expect((backup.main.cache as Record<string, unknown>).dir).toBe("D:\\Cache");
      expect((backup.main.localLyric as Record<string, unknown>).repoDirs).toEqual(["D:\\Lyrics"]);
      expect((backup.main.system as Record<string, unknown>).onboardingCompleted).toBe(true);
      expect((backup.main.system as Record<string, unknown>).agreedAgreementVersion).toBe(3);

      expect(backup.renderer.settings).toEqual({
        locale: "zh-CN",
        player: { outputDevice: "device-abc" },
      });
      expect(backup.renderer.theme).toBeUndefined();
      expect(backup.renderer.status).toBeUndefined();
    });
  });

  describe("parseConfigBackup", () => {
    it("100% 向后兼容旧版 v1 splayer-settings 备份文件", () => {
      const v1Payload = {
        type: "splayer-settings",
        appVersion: "1.1.0",
        exportedAt: 1_700_000_000_000,
        main: {
          player: { autoPlay: true, volume: 0.8 },
          update: { channel: "alpha" },
          mcp: { enabled: true, port: 14559, accessKey: "leaked-v1-key" },
          lyric: { amllDbServer: "https://amlldb.bikonoo.com/%p/%s.ttml" },
        },
        renderer: {
          settings: {
            locale: "zh-CN",
            appearance: { layoutMode: "floating" },
            isDesktopLyricOpen: false,
            isDynamicIslandOpen: false,
            isTaskbarLyricOpen: false,
          },
        },
      };

      const parsed = parseConfigBackup(v1Payload);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.preview.schemaVersion).toBe(1);
      expect(parsed.preview.portable).toBe(false);
      expect(parsed.preview.appVersion).toBe("1.1.0");
      expect(parsed.preview.exportedAt).toBe(1_700_000_000_000);
      expect(parsed.preview.sections).toEqual(["main", "settings"]);

      // v1 中残留的 mcp.accessKey 被脱敏并报告告警
      expect((parsed.data.main.mcp as Record<string, unknown>).accessKey).toBeUndefined();
      expect(parsed.preview.warnings).toEqual([
        { code: "redacted_secret", path: "main.mcp.accessKey" },
      ]);

      // v1 未标记 __configVersion 时允许旧 alpha 通道进入迁移流程
      expect((parsed.data.main.update as Record<string, unknown>).channel).toBe("alpha");
      // 旧版 Pinia 顺带落盘的运行时窗口开关不产生误报告警
      expect(parsed.data.renderer.settings).toEqual({
        locale: "zh-CN",
        appearance: { layoutMode: "floating" },
      });
    });

    it("剥离未知任意键、非法值与敏感分区，并返回完整告警列表", () => {
      const crafted = {
        type: "splayer-settings",
        schemaVersion: 2,
        appVersion: "1.2.1",
        exportedAt: 1_750_000_000_000,
        portable: true,
        unexpectedTopKey: 123,
        main: {
          unknownSection: { foo: "bar" },
          player: {
            autoPlay: "yes",
            volume: 2.5,
            fadeDuration: 300,
            equalizer: { bands: [1, 2, 3] },
            lyricOffsets: { "track-1|local": 100, badOffset: "NaN" },
            extraPlayerField: true,
          },
          update: { channel: "canary" },
          mcp: { port: 99999, accessKey: "stolen" },
          plugins: {
            enabled: { "plugin-a": true, "plugin-b": "yes" },
            permissions: { "plugin-a": { network: true, root: true } },
            perPlugin: { "plugin-a": { token: "abc", fn: { nested: 1 } } },
          },
        },
        renderer: {
          user: { cookie: "secret" },
          data: { searchHistory: ["song"] },
          extraRenderer: 42,
          settings: {
            locale: "fr-FR",
            system: { hacked: true },
            unknownProp: "x",
            preset: { hideVipTag: true },
          },
          theme: {
            mode: "neon",
            customColor: "not-a-hex",
            globalTint: true,
            extraTheme: 1,
          },
          status: {
            repeatMode: "one",
            shuffleMode: "chaos",
            playIndex: 10,
            sortPreferences: {
              library: { field: "title", order: "asc" },
              unknownScope: { field: "title", order: "asc" },
            },
          },
        },
      };

      const parsed = parseConfigBackup(crafted);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;

      expect(parsed.data.main).toEqual({
        player: {
          fadeDuration: 300,
          lyricOffsets: { "track-1|local": 100 },
        },
        plugins: {
          enabled: { "plugin-a": true },
          permissions: { "plugin-a": { network: true } },
          perPlugin: { "plugin-a": { token: "abc" } },
        },
      });

      expect(parsed.data.renderer).toEqual({
        settings: { preset: { hideVipTag: true } },
        theme: { globalTint: true },
        status: {
          repeatMode: "one",
          sortPreferences: { library: { field: "title", order: "asc" } },
        },
      });

      const warningSet = new Set(parsed.preview.warnings.map((w) => `${w.code}:${w.path}`));
      expect(warningSet.has("unknown_key:unexpectedTopKey")).toBe(true);
      expect(warningSet.has("unknown_key:main.unknownSection")).toBe(true);
      expect(warningSet.has("invalid_value:main.player.autoPlay")).toBe(true);
      expect(warningSet.has("invalid_value:main.player.volume")).toBe(true);
      expect(warningSet.has("invalid_value:main.player.equalizer.bands")).toBe(true);
      expect(warningSet.has("invalid_value:main.player.lyricOffsets.badOffset")).toBe(true);
      expect(warningSet.has("unknown_key:main.player.extraPlayerField")).toBe(true);
      expect(warningSet.has("invalid_value:main.update.channel")).toBe(true);
      expect(warningSet.has("invalid_value:main.mcp.port")).toBe(true);
      expect(warningSet.has("redacted_secret:main.mcp.accessKey")).toBe(true);
      expect(warningSet.has("invalid_value:main.plugins.enabled.plugin-b")).toBe(true);
      expect(warningSet.has("unknown_key:main.plugins.permissions.plugin-a.root")).toBe(true);
      expect(warningSet.has("invalid_value:main.plugins.perPlugin.plugin-a.fn")).toBe(true);
      expect(warningSet.has("excluded_section:renderer.user")).toBe(true);
      expect(warningSet.has("excluded_section:renderer.data")).toBe(true);
      expect(warningSet.has("unknown_key:renderer.extraRenderer")).toBe(true);
      expect(warningSet.has("invalid_value:renderer.settings.locale")).toBe(true);
      expect(warningSet.has("excluded_section:renderer.settings.system")).toBe(true);
      expect(warningSet.has("unknown_key:renderer.settings.unknownProp")).toBe(true);
      expect(warningSet.has("invalid_value:renderer.theme.mode")).toBe(true);
      expect(warningSet.has("invalid_value:renderer.theme.customColor")).toBe(true);
      expect(warningSet.has("unknown_key:renderer.theme.extraTheme")).toBe(true);
      expect(warningSet.has("invalid_value:renderer.status.shuffleMode")).toBe(true);
      expect(warningSet.has("unknown_key:renderer.status.playIndex")).toBe(true);
      expect(warningSet.has("unknown_key:renderer.status.sortPreferences.unknownScope")).toBe(true);
    });

    it("拒绝无效载荷、错误标识或不支持的 schemaVersion", () => {
      expect(parseConfigBackup(null).ok).toBe(false);
      expect(parseConfigBackup([]).ok).toBe(false);
      expect(parseConfigBackup({ type: "other", main: {} }).ok).toBe(false);
      expect(parseConfigBackup({ type: "splayer-settings", main: "bad" }).ok).toBe(false);
      expect(
        parseConfigBackup({
          type: "splayer-settings",
          schemaVersion: 99,
          appVersion: "2.0.0",
          exportedAt: 1,
          portable: true,
          main: {},
        }).ok,
      ).toBe(false);
      expect(
        parseConfigBackup({
          type: "splayer-settings",
          schemaVersion: 2,
          appVersion: "1.2.1",
          exportedAt: 1,
          main: {},
        }).ok,
      ).toBe(false);
      expect(
        parseConfigBackup({
          type: "splayer-settings",
          schemaVersion: 2,
          appVersion: "1.2.1",
          exportedAt: 1,
          portable: true,
          main: {},
          renderer: [],
        }).ok,
      ).toBe(false);
    });

    it("阻断原型链污染键", () => {
      const malicious = JSON.parse(
        '{"__proto__":{"polluted":true},"player":{"constructor":{"x":1},"autoPlay":true}}',
      );
      const { data, warnings } = sanitizeMainConfig(malicious);
      expect(data).toEqual({ player: { autoPlay: true } });
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(warnings.some((w) => w.path === "__proto__")).toBe(true);
      expect(warnings.some((w) => w.path === "player.constructor")).toBe(true);
    });
  });

  describe("渲染端恢复合并辅助函数", () => {
    it("pickStatusUiPreferences 仅提取白名单界面偏好", () => {
      const picked = pickStatusUiPreferences({
        playIndex: 9,
        volume: 0.4,
        repeatMode: "one",
        shuffleMode: "on",
        searchPlatform: "kugou",
        sortPreferences: { folders: { field: "mtime", order: "desc" } },
      });
      expect(picked).toEqual({
        repeatMode: "one",
        shuffleMode: "on",
        searchPlatform: "kugou",
        sortPreferences: { folders: { field: "mtime", order: "desc" } },
      });
    });

    it("mergeRestoredSettingsState 在便携模式下保留本机输出设备", () => {
      const current = { player: { outputDevice: "Local-DAC", songLevel: "hq" } };
      const imported = { locale: "en-US", player: { songLevel: "lossless" } };

      const portableMerged = mergeRestoredSettingsState(current, imported, true);
      expect(portableMerged).toEqual({
        locale: "en-US",
        player: { songLevel: "lossless", outputDevice: "Local-DAC" },
      });

      const fullMerged = mergeRestoredSettingsState(current, imported, false);
      expect(fullMerged).toEqual({
        locale: "en-US",
        player: { songLevel: "lossless" },
      });
    });

    it("mergeRestoredStatusState 仅覆盖界面偏好并保留播放运行态", () => {
      const current = {
        playIndex: 4,
        position: 85000,
        volume: 0.65,
        repeatMode: "list",
        shuffleMode: "off",
      };
      const merged = mergeRestoredStatusState(current, {
        repeatMode: "one",
        searchPlatform: "qqmusic",
      });
      expect(merged).toEqual({
        playIndex: 4,
        position: 85000,
        volume: 0.65,
        repeatMode: "one",
        shuffleMode: "off",
        searchPlatform: "qqmusic",
      });
    });
  });
});
