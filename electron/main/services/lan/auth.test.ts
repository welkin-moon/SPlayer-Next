import assert from "node:assert/strict";
import test from "node:test";
import { createLanAuth } from "./auth";

const origin = "http://192.168.1.8:14560";
const headers = { host: new URL(origin).host, origin, "content-type": "application/json" };

test("未设置密码的局域网可直接访问，无需配对或 Cookie", async () => {
  const app = createLanAuth(origin);
  app.get("/lan-api/playback", (c) => c.json({ state: "paused" }));
  app.post("/lan-api/command", (c) => c.json({ ok: true }));
  const session = await app.request(origin + "/lan-api/session", { headers });
  assert.equal(session.status, 200);
  assert.deepEqual(await session.json(), { ok: true, passwordProtected: false });
  const playback = await app.request(origin + "/lan-api/playback", { headers });
  assert.deepEqual(await playback.json(), { state: "paused" });
  assert.equal(
    (await app.request(origin + "/lan-api/command", { method: "POST", headers })).status,
    200,
  );
  const logout = await app.request(origin + "/lan-api/logout", { method: "POST", headers });
  assert.equal(logout.status, 200);
  assert.equal((await app.request(origin + "/lan-api/session", { headers })).status, 200);
  assert.equal(
    (
      await app.request(origin + "/lan-api/command", {
        method: "POST",
        headers: { ...headers, origin: "http://evil.test" },
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await app.request(origin + "/lan-api/playback", {
        headers: { ...headers, host: "evil.test" },
      })
    ).status,
    403,
  );
});

test("自选 4 位密码通过后才能访问，大小写区分且密码不会返回客户端", async () => {
  const app = createLanAuth(origin, "1aBc");
  app.get("/lan-api/playback", (c) => c.json({ state: "playing" }));
  const pairWith = (code: unknown, customHeaders = headers) =>
    app.request(origin + "/lan-api/pair", {
      method: "POST",
      headers: customHeaders,
      body: JSON.stringify({ code }),
    });
  assert.equal((await app.request(origin + "/lan-api/session", { headers })).status, 401);
  assert.equal((await pairWith("1abc")).status, 401);
  assert.equal((await pairWith("123")).status, 401);
  assert.equal((await pairWith("1aBc", { ...headers, origin: "http://evil.test" })).status, 403);
  const response = await pairWith("1aBc");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, passwordProtected: true });
  const cookie = response.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Strict/i);
  const authorized = { ...headers, cookie: cookie.split(";")[0] };
  assert.deepEqual(
    await (await app.request(origin + "/lan-api/playback", { headers: authorized })).json(),
    { state: "playing" },
  );
  assert.deepEqual(
    await (await app.request(origin + "/lan-api/session", { headers: authorized })).json(),
    { ok: true, passwordProtected: true },
  );
  assert.equal(
    (await app.request(origin + "/lan-api/logout", { method: "POST", headers: authorized })).status,
    200,
  );
  assert.equal(
    (await app.request(origin + "/lan-api/playback", { headers: authorized })).status,
    401,
  );
});

test("密码错误有一分钟限速，超时后仍可正常登录", async () => {
  let current = 1;
  const app = createLanAuth(origin, "1234", () => current);
  const pair = (code: string) =>
    app.request(origin + "/lan-api/pair", {
      method: "POST",
      headers,
      body: JSON.stringify({ code }),
    });
  for (let i = 0; i < 8; i++) assert.equal((await pair("0000")).status, 401);
  assert.equal((await pair("1234")).status, 429);
  current += 60_001;
  assert.equal((await pair("1234")).status, 200);
});

test("密码会话独立到期，新的局域网服务不继承旧 Cookie", async () => {
  let current = 1;
  const app = createLanAuth(origin, "3210", () => current);
  const response = await app.request(origin + "/lan-api/pair", {
    method: "POST",
    headers,
    body: JSON.stringify({ code: "3210" }),
  });
  const cookie = response.headers.get("set-cookie")!.split(";")[0];
  const auth = { headers: { ...headers, cookie } };
  current += 5 * 60_000;
  assert.equal((await app.request(origin + "/lan-api/session", auth)).status, 200);
  assert.equal(
    (await createLanAuth(origin, "3210").request(origin + "/lan-api/session", auth)).status,
    401,
  );
  current += 12 * 60 * 60_000;
  assert.equal((await app.request(origin + "/lan-api/session", auth)).status, 401);
});
