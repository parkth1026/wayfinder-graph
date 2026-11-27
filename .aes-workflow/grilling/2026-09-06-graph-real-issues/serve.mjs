// 静态预览服务器：仅为浏览器查看 issue 目录下的 html/md/json 产物，只读。
import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("./", import.meta.url)));
const port = 8175;

const types = {
  ".html": "text/html; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (req.method !== "GET" || url.pathname === "/") {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found（用完整文件路径访问，如 /2-prototype/drafts/ui-change-map-v1.html）");
    return;
  }
  const target = resolve(join(root, decodeURIComponent(url.pathname)));
  if (!target.startsWith(root + sep) || !existsSync(target) || !statSync(target).isFile()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(`not found: ${normalize(url.pathname)}`);
    return;
  }
  res.writeHead(200, { "content-type": types[extname(target)] ?? "application/octet-stream" });
  createReadStream(target).pipe(res);
}).listen(port, "127.0.0.1", () => {
  console.log(`preview: http://127.0.0.1:${port}/ (root: ${root})`);
});
