// @vitest-environment node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { serveBackgroundVideo } from "./backgroundVideo";

it("按字节范围读取并释放视频文件", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "splayer-background-"));
  const file = path.join(directory, "sample.mov");
  try {
    await fs.writeFile(file, "0123456789");
    const url = "cache://backgrounds/0123456789abcdef.mov";
    const result = await serveBackgroundVideo(
      new Request(url, {
        headers: { range: "bytes=2-4" },
      }),
      file,
      "mov",
    );
    expect(result.status).toBe(206);
    expect(result.headers.get("Content-Type")).toBe("video/quicktime");
    expect(result.headers.get("Content-Range")).toBe("bytes 2-4/10");
    expect(await result.text()).toBe("234");
    const suffix = await serveBackgroundVideo(
      new Request(url, {
        headers: { range: "bytes=-2" },
      }),
      file,
      "mov",
    );
    expect(await suffix.text()).toBe("89");
    const invalid = await serveBackgroundVideo(
      new Request(url, {
        headers: { range: "bytes=10-" },
      }),
      file,
      "mov",
    );
    expect(invalid.status).toBe(416);
    const full = await serveBackgroundVideo(new Request(url), file, "mov");
    await full.body?.cancel();
    await fs.unlink(file);
    expect((await serveBackgroundVideo(new Request(url), file, "mov")).status).toBe(404);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
