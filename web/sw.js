// 离线壳（G'3）：后端没跑时浏览器仍能拿到界面，界面再从本机缓存的快照渲染「离线数据 · 正在连接」。
// 只缓存静态壳；API 一律不经缓存直通网络——数据快照由页面自己按身份缓存。
// A15 实现义务①：「API 不缓存」闸门按注册 scope 相对计算（经 hub 反代时 scope 为 /c/{id}/，
// 业务 API 路径是 /c/{id}/api/…、hub 端点是 scope 外的 /api/hub/…，两者都不得进缓存）。
// 导航网络优先。离线回落到缓存页面后，仅该页面启动时优先读取已缓存的脚本和样式。
const CACHE = "wayfinder-graph-shell-v2";
const SHELL = ["./","./index.html","./styles.css","./api.js","./app.js","./billboard.js","./constellation.js","./create.js","./dom.js","./events.js","./graph-analysis.js","./graph-simulation.js","./graph.js","./portfolio.js","./reader-graph.js","./reader-local.js","./reader-markdown.js","./reader-position.js","./reader.js","./shell.js","./workroom.js","./workspace.js","./write-intent.js","./studio.js"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => Promise.all(SHELL.map((path) => cache.add(path).catch(() => undefined))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key === "wayfinder-graph-shell-v1").map((key) => caches.delete(key))),
      ),
  );
});

/** 请求是否落在注册 scope 内的业务 API 面（scope 相对路径以 api/ 开头，
 * 覆盖直连的 /api/… 与反代的 /c/{id}/api/… 两种形态）。 */
function isScopedApi(url) {
  if (url.origin !== self.location.origin) return false;
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return false;
  const remainder = url.pathname.slice(scope.pathname.length);
  return remainder.startsWith("api/") || remainder === "api";
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // scope 内业务 API（直连 /api/… 或反代 /c/{id}/api/…）一律不经缓存直通网络。
  if (isScopedApi(url)) return;
  // scope 之外的同源请求（hub 端点 /api/hub/…、hub 首屏 /、其他连接 /c/{other}/…）
  // 不属本壳：包括导航（返回 hub 首页不该被兜成应用壳），全部直通。
  const scope = new URL(self.registration.scope);
  if (!url.pathname.startsWith(scope.pathname)) return;
  event.respondWith(loadShell(event, scope));
});

const staticFiles = new Set(SHELL.filter((path) => path.endsWith(".js") || path.endsWith(".css")));
const offlineUntil = new Map();

async function loadShell(event, scope) {
  const { request, clientId, resultingClientId, replacesClientId } = event;
  const navigation = request.mode === "navigate";
  if (navigation) {
    offlineUntil.delete(replacesClientId);
    offlineUntil.delete(resultingClientId);
  } else if (
    offlineUntil.get(clientId) > Date.now() &&
    (request.destination === "script" || request.destination === "style") &&
    staticFiles.has("./" + request.url.slice(scope.href.length))
  ) {
    const hit = await caches.open(CACHE).then((cache) => cache.match(request)).catch(() => undefined);
    if (hit) return hit;
  }

  const key = navigation ? "./index.html" : request;
  let response;
  try {
    response = await fetch(request);
  } catch (error) {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(key);
    if (navigation && resultingClientId && hit?.ok && error instanceof TypeError) {
      // 关闭窗口没有可靠通知。限制启动时间和记录数，工作线程重启后默认网络优先。
      if (offlineUntil.size >= 64) offlineUntil.delete(offlineUntil.keys().next().value);
      offlineUntil.set(resultingClientId, Date.now() + 10000);
    }
    return hit ?? Response.error();
  }
  if (response.ok && response.type === "basic") {
    const copy = response.clone();
    caches
      .open(CACHE)
      .then((cache) => cache.put(key, copy))
      .catch(() => undefined);
  }
  return response;
}
