// @vitest-environment node
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer as createTcpServer, type Socket } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  storeGet: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("@main/store", () => ({ store: { get: mocks.storeGet } }));
vi.mock("@main/utils/logger", () => ({
  systemLog: { info: vi.fn(), warn: mocks.warn },
}));

import { fetchWithYTMusicProxy, resolveYTMusicProxyRoute } from "./proxy";

const sockets = new Set<Socket>();
const targets: string[] = [];
const received: string[] = [];
const origin = createHttpServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk.toString();
  received.push(req.method + " " + body);
  res.writeHead(429).end("rate limited");
});
let originPort: number;

const socks = createTcpServer((socket) => {
  sockets.add(socket);
  socket.once("close", () => sockets.delete(socket));
  socket.on("error", () => {});
  socket.once("data", (greeting) => {
    if (!greeting.equals(Buffer.from([5, 1, 0]))) {
      socket.destroy();
      return;
    }
    socket.write(Buffer.from([5, 0]));
    socket.once("data", (command) => {
      if (command[0] !== 5 || command[1] !== 1 || command[3] !== 3) {
        socket.destroy();
        return;
      }
      const portOffset = 5 + command[4];
      const host = command.toString("ascii", 5, portOffset);
      targets.push(host + ":" + command.readUInt16BE(portOffset));
      if (host === "slow.test") return;
      const tunnel = createConnection({ host: "127.0.0.1", port: originPort }, () => {
        socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        socket.pipe(tunnel).pipe(socket);
      });
      socket.once("close", () => tunnel.destroy());
      tunnel.on("error", () => socket.destroy());
    });
  });
});
let socksPort: number;

beforeAll(async () => {
  await Promise.all([
    once(origin.listen(0, "127.0.0.1"), "listening"),
    once(socks.listen(0, "127.0.0.1"), "listening"),
  ]);
  const originAddress = origin.address();
  const socksAddress = socks.address();
  if (
    !originAddress ||
    typeof originAddress === "string" ||
    !socksAddress ||
    typeof socksAddress === "string"
  ) {
    throw new Error("Unable to start local proxy fixtures");
  }
  originPort = originAddress.port;
  socksPort = socksAddress.port;
});

afterEach(() => {
  mocks.storeGet.mockReturnValue({ mode: "direct" });
  resolveYTMusicProxyRoute();
  for (const socket of sockets) socket.destroy();
  targets.length = 0;
  received.length = 0;
});

afterAll(async () => {
  await Promise.all([once(socks.close(), "close"), once(origin.close(), "close")]);
});

describe("YTMusic via real Undici SOCKS5 on loopback", () => {
  it("uses the dedicated SOCKS route for POST and returns the origin's HTTP status", async () => {
    mocks.storeGet.mockImplementation((key) =>
      key === "system.ytmusicProxy"
        ? { mode: "socks5", host: "127.0.0.1", port: socksPort }
        : { protocol: "off" },
    );
    const response = await fetchWithYTMusicProxy("http://music.test:8765/player", {
      method: "POST",
      body: '{"query":"fixture"}',
    });
    expect(response.status).toBe(429);
    expect(await response.text()).toBe("rate limited");
    expect(targets).toEqual(["music.test:8765"]);
    expect(received).toEqual(['POST {"query":"fixture"}']);
  });

  it("labels SOCKS handshake timeout without exposing the request URL", async () => {
    mocks.storeGet.mockImplementation((key) =>
      key === "system.ytmusicProxy"
        ? { mode: "socks5", host: "127.0.0.1", port: socksPort }
        : { protocol: "off" },
    );
    await expect(
      fetchWithYTMusicProxy("http://slow.test:8765/player?token=fixture-secret", {
        signal: AbortSignal.timeout(250),
      }),
    ).rejects.toMatchObject({
      name: "TimeoutError",
      message: expect.stringContaining("dedicated/socks5"),
    });
    expect(targets).toEqual(["slow.test:8765"]);
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn).not.toHaveBeenCalledWith(expect.stringContaining("fixture-secret"));
  });
});
