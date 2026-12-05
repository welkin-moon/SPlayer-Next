import { expect, it } from "vitest";
import { acquireYTMusicTransfer } from "./transfer";

it("同曲排队、不同曲并行，并释放取消的等待者", async () => {
  const first = await acquireYTMusicTransfer("same", new AbortController().signal, "playback");
  const seek = await acquireYTMusicTransfer("same", new AbortController().signal, "playback");
  const other = await acquireYTMusicTransfer("other", new AbortController().signal);
  const controller = new AbortController();
  const blocked = acquireYTMusicTransfer("same", controller.signal);
  const aborted = expect(blocked).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await aborted;
  let acquired = false;
  const next = acquireYTMusicTransfer("same", new AbortController().signal).then((release) => {
    acquired = true;
    return release;
  });
  await Promise.resolve();
  expect(acquired).toBe(false);
  first();
  await Promise.resolve();
  expect(acquired).toBe(false);
  seek();
  (await next)();
  other();
});
