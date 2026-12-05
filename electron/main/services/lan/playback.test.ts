import assert from "node:assert/strict";
import test from "node:test";
import { createLanAuth } from "./auth";
import { lanPlaybackRoutes, type LanCommand } from "./playback";
import type { LanPlayback } from "@shared/types/lan";

test("已配对设备读取同一播放快照并把有效命令交给桌面", async () => {
  const origin = "http://192.168.1.8:14560";
  const code = "1234567890abcdef1234567890abcdef";
  const calls: LanCommand[] = [];
  const state: LanPlayback = {
    state: "playing",
    positionMs: 120,
    durationMs: 1000,
    volume: 0.5,
    isFinished: false,
    currentIndex: -1,
    repeat: "list",
    shuffle: "off",
    track: null,
    speed: 1,
    lyricOffsetMs: 0,
    lyricVersion: 1,
  };
  const app = createLanAuth(origin, code);
  app.route(
    "/lan-api/playback",
    lanPlaybackRoutes({
      state: () => state,
      lyrics: () => ({ version: 1, lines: [] }),
      queue: async (offset) => ({ offset, tracks: [], total: 0, currentIndex: -1 }),
      command: (value) => {
        calls.push(value);
        if (value.op === "seek") state.positionMs = value.positionMs;
      },
    }),
  );
  const headers = { host: new URL(origin).host, origin, "content-type": "application/json" };
  const result = await app.request(origin + "/lan-api/pair", {
    method: "POST",
    headers,
    body: JSON.stringify({ code }),
  });
  const authenticated = { ...headers, cookie: result.headers.get("set-cookie")!.split(";")[0] };

  const seek = { op: "seek", positionMs: 500 };
  const endpoint = origin + "/lan-api/playback";
  assert.equal(
    (
      await app.request(endpoint + "/command", {
        method: "POST",
        headers,
        body: JSON.stringify(seek),
      })
    ).status,
    401,
  );
  for (const value of [
    { op: "volume", volume: 5 },
    { op: "play-list", tracks: [{ id: "001", source: "local", path: "C:/private.mp3" }] },
    { op: "seek", positionMs: -1 },
  ]) {
    assert.equal(
      (
        await app.request(endpoint + "/command", {
          method: "POST",
          headers: authenticated,
          body: JSON.stringify(value),
        })
      ).status,
      400,
    );
  }
  assert.equal(calls.length, 0);
  assert.equal(
    (
      await app.request(endpoint + "/command", {
        method: "POST",
        headers: authenticated,
        body: JSON.stringify(seek),
      })
    ).status,
    200,
  );
  assert.deepEqual(calls, [seek]);
  assert.deepEqual(
    await (await app.request(endpoint + "/state", { headers: authenticated })).json(),
    state,
  );
  assert.equal(
    (await app.request(endpoint + "/queue?offset=-1", { headers: authenticated })).status,
    400,
  );
});
