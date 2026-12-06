// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { parseBackgroundUrl } from "@shared/utils/background";

const state = vi.hoisted(() => ({
  dir: "",
  pick: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
}));

vi.mock("electron", () => ({
  dialog: { showOpenDialog: state.pick },
  ipcMain: { handle: (name: string, handler: never) => state.handlers.set(name, handler) },
}));
vi.mock("@main/utils/config", () => ({ getBackgroundsDir: () => state.dir }));
vi.mock("@main/utils/logger", () => ({ systemLog: { warn: vi.fn() } }));

import { registerThemeIpc } from "./theme";

it("复制用户选择的本地背景，校验读取标识并在替换或清除时回收旧文件", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "splayer-import-"));
  state.dir = path.join(root, "backgrounds");
  registerThemeIpc();
  const pick = state.handlers.get("theme:pickBackgroundImage")!;
  const read = state.handlers.get("theme:readBackgroundHtml")!;
  const clear = state.handlers.get("theme:clearBackgroundImages")!;
  try {
    const source = path.join(root, "custom #1.HTML");
    await fs.writeFile(source, "<h1>背景</h1>");
    state.pick.mockResolvedValue({ canceled: false, filePaths: [source] });
    const url = (await pick()) as string;
    const asset = parseBackgroundUrl(url);
    expect(asset?.kind).toBe("html");
    expect(url).not.toContain("custom");
    expect(await read(null, url)).toBe("<h1>背景</h1>");
    expect(await read(null, "file:///" + source)).toBeNull();
    expect(await read(null, "cache://backgrounds/%2e%2e/secret.html")).toBeNull();

    const invalid = path.join(root, "unsupported.exe");
    state.pick.mockResolvedValue({ canceled: false, filePaths: [invalid] });
    await expect(pick()).rejects.toThrow();
    expect(await read(null, url)).toBe("<h1>背景</h1>");

    const video = path.join(root, "background.MP4");
    await fs.writeFile(video, "fixture");
    state.pick.mockResolvedValue({ canceled: false, filePaths: [video] });
    const newAsset = parseBackgroundUrl((await pick()) as string);
    expect(newAsset?.kind).toBe("video");
    expect(await read(null, url)).toBeNull();
    expect(await fs.readdir(state.dir)).toEqual([newAsset?.name]);
    await clear();
    expect(await fs.readdir(state.dir)).toEqual([]);
    expect(await fs.readFile(source, "utf8")).toBe("<h1>背景</h1>");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
