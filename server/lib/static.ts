// 静态资源：只服务包内 web/ 目录，路径穿越防护，同源无 CORS。
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

export function serveStatic(
  webRoot: string,
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
): void {
  const root = resolve(webRoot);
  let target = resolve(join(root, pathname === "/" ? "index.html" : pathname));
  if (!target.startsWith(root + sep) && target !== root) {
    response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    response.end("forbidden");
    return;
  }
  if (!existsSync(target) || !statSync(target).isFile()) {
    // 非 API 的未知路径回落到应用入口（前端路由处理深链）。
    target = join(root, "index.html");
    if (!existsSync(target)) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("web assets missing");
      return;
    }
  }
  const type = MIME[extname(target)] ?? "application/octet-stream";
  response.writeHead(200, { "content-type": type, "cache-control": "no-cache" });
  createReadStream(target).pipe(response);
}
