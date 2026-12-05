import assert from "node:assert/strict";
import test from "node:test";
import { lanProviderRoutes } from "./provider";

test("目录 RPC 仅执行允许的查询并过滤嵌套凭据和音频地址", async () => {
  let calls = 0;
  const app = lanProviderRoutes(async () => {
    calls++;
    return {
      ok: true,
      status: 200,
      body: {
        code: 200,
        cookie: "not-for-browser",
        result: {
          songs: [
            {
              id: 10,
              name: "Example",
              url: "https://example.test/audio",
              accessToken: "not-for-browser",
              al: { name: "Album", picUrl: "https://p1.music.126.net/cover.jpg?token=opaque" },
            },
          ],
        },
      },
    };
  });
  const request = (name: string, params: unknown) =>
    app.request("/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ platform: "netease", name, params }),
    });

  assert.equal((await request("song_url_v1", { id: "1" })).status, 400);
  assert.equal(
    (await request("playlist_detail", { id: 1, cookie: { MUSIC_U: "fake" } })).status,
    400,
  );
  assert.equal(calls, 0);
  const response = await request("playlist_detail", { id: 1 });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    status: 200,
    body: {
      code: 200,
      result: {
        songs: [
          {
            id: 10,
            name: "Example",
            al: { name: "Album", picUrl: "https://p1.music.126.net/cover.jpg" },
          },
        ],
      },
    },
  });
});

test("YouTube Music 只对网页开放目录字段", async () => {
  const app = lanProviderRoutes(async () => ({
    ok: true,
    data: {
      code: 200,
      songs: [
        {
          id: "exampleTest",
          name: "Track",
          cover: "https://i.ytimg.com/vi/exampleTest/default.jpg?token=opaque",
          url: "https://cdn.googlevideo.com/private",
          cookie: "hidden",
        },
      ],
    },
  }));
  const search = await app.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      platform: "ytmusic",
      name: "search",
      params: { keywords: "Track", type: "songs", page: 1, limit: 10 },
    }),
  });
  assert.deepEqual(await search.json(), {
    ok: true,
    data: {
      code: 200,
      songs: [
        {
          id: "exampleTest",
          name: "Track",
          cover: "https://i.ytimg.com/vi/exampleTest/default.jpg",
        },
      ],
    },
  });
  const media = await app.request("/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ platform: "ytmusic", name: "song_url", params: { id: "exampleTest" } }),
  });
  assert.equal(media.status, 400);
});
