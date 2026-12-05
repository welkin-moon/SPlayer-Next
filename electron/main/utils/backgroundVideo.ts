import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { Readable } from "node:stream";

/**
 * 按 Chromium 请求的字节范围流式读取本地视频
 * @param request - 播放器资源请求
 * @param file - 已校验的缓存路径
 * @param extension - 视频文件扩展名
 * @returns 完整或部分视频响应
 */
export const serveBackgroundVideo = async (
  request: Request,
  file: string,
  extension: "mp4" | "mov",
): Promise<Response> => {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405 });
  }
  const stat = await lstat(file).catch(() => null);
  if (!stat?.isFile() || !stat.size) return new Response(null, { status: 404 });
  const { size } = stat;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Content-Type": extension === "mov" ? "video/quicktime" : "video/mp4",
    "X-Content-Type-Options": "nosniff",
  });
  let start = 0;
  let end = size - 1;
  const range = request.headers.get("range");
  if (range !== null) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) {
      start = Math.max(0, size - Number(match[2]));
    }
    if (!match || (!match[1] && !match[2]) || start > end) {
      headers.set("Content-Range", `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
  }
  headers.set("Content-Length", String(end - start + 1));
  const body =
    request.method === "HEAD"
      ? null
      : (Readable.toWeb(createReadStream(file, { start, end, signal: request.signal }), {
          strategy: { highWaterMark: 64 * 1024, size: (chunk: Uint8Array) => chunk.byteLength },
        }) as ReadableStream<Uint8Array>);
  return new Response(body, { status: range === null ? 200 : 206, headers });
};
