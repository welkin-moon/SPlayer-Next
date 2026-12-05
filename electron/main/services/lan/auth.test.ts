import assert from "node:assert/strict";
import test from "node:test";
import { createLanAuth } from "./auth";

const origin = "http://192.168.1.8:14560";
const code = "1234567890abcdef1234567890abcdef";

test("局域网入口验证来源与配对，并支持注销会话", async () => {
  const app = createLanAuth(origin, code);
  app.get("/lan-api/playback", (c) => c.json({ state: "paused" }));
  const headers = { host: new URL(origin).host, origin, "content-type": "application/json" };
  const pair = { method: "POST", headers, body: JSON.stringify({ code }) };

  assert.equal((await app.request(origin + "/lan-api/playback", { headers })).status, 401);
  assert.equal(
    (
      await app.request(origin + "/lan-api/pair", {
        ...pair,
        headers: { ...headers, host: "evil.test" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await app.request(origin + "/lan-api/pair", {
        ...pair,
        headers: { ...headers, origin: "http://evil.test" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await app.request(origin + "/lan-api/pair", {
        ...pair,
        body: JSON.stringify({ code: "0".repeat(32) }),
      })
    ).status,
    401,
  );

  const result = await app.request(origin + "/lan-api/pair", pair);
  assert.equal(result.status, 200);
  const cookie = result.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  const authenticated = { ...headers, cookie: cookie.split(";")[0] };
  const playback = await app.request(origin + "/lan-api/playback", { headers: authenticated });
  assert.deepEqual(await playback.json(), { state: "paused" });
  assert.equal(
    (await app.request(origin + "/lan-api/logout", { method: "POST", headers: authenticated }))
      .status,
    200,
  );
  assert.equal(
    (await app.request(origin + "/lan-api/playback", { headers: authenticated })).status,
    401,
  );
});

test("配对和已建立的会话分别到期，重启会清除会话", async () => {
  let time = 1;
  const app = createLanAuth(origin, code, () => time);
  const headers = { host: new URL(origin).host, origin, "content-type": "application/json" };
  const pair = { method: "POST", headers, body: JSON.stringify({ code }) };
  const result = await app.request(origin + "/lan-api/pair", pair);
  const cookie = result.headers.get("set-cookie")!.split(";")[0];
  time += 5 * 60_000;
  assert.equal((await app.request(origin + "/lan-api/pair", pair)).status, 403);
  const session = { headers: { ...headers, cookie } };
  assert.equal((await app.request(origin + "/lan-api/session", session)).status, 200);
  assert.equal(
    (await createLanAuth(origin, code).request(origin + "/lan-api/session", session)).status,
    401,
  );
  time += 12 * 60 * 60_000;
  assert.equal((await app.request(origin + "/lan-api/session", session)).status, 401);
});
