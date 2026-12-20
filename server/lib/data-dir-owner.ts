import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, statSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";

function directoryKey(dir: string) {
  const stat = statSync(dir, { bigint: true });
  if (!stat.isDirectory() || !stat.dev || !stat.ino)
    throw new Error("无法确认数据目录标识");
  return createHash("sha256").update(String(stat.dev) + ":" + stat.ino).digest("hex");
}

function hubPipe(key: string) {
  const name = "wayfinder-graph-hub-" + key;
  if (process.platform === "win32") return "\\\\.\\pipe\\" + name;
  if (process.platform === "linux") return "\0" + name;
  throw new Error("当前平台不支持 Hub 数据根互斥");
}

async function bindPipe(key: string, port: number, clients?: Set<Socket>) {
  const owner = createServer(socket => {
    clients?.add(socket);
    if (clients) socket.once("close", () => clients.delete(socket));
    socket.on("error", () => socket.destroy());
    socket.end(process.pid + ":" + port);
  });
  owner.listen({ path: hubPipe(key), exclusive: true });
  await once(owner, "listening");
  owner.unref();
  return owner;
}

export async function bindHubRoot(root: string, port: number) {
  const clients = new Set<Socket>();
  const owner = await bindPipe(directoryKey(root), port, clients);
  const pipes = [owner];
  async function release() {
    const closed = pipes.map(pipe => new Promise<void>((resolve, reject) =>
      pipe.ref().close(error => error ? reject(error) : resolve())));
    for (const client of clients) client.destroy();
    await Promise.all(closed);
  }
  if (port) {
    try {
      pipes.push(await bindPipe("instance-" + process.pid + "-" + port, port, clients));
    } catch (error) {
      await release();
      throw error;
    }
  }
  return {
    address: () => owner.address(),
    close: (done?: () => void) => release().then(done),
  };
}

export function matchesHubRoot(root: string, pid: number, port: number) {
  return matchesPipe(directoryKey(root), pid, port);
}

export function hasHubBinding(pid: number, port: number) {
  return matchesPipe("instance-" + pid + "-" + port, pid, port);
}

function matchesPipe(key: string, pid: number, port: number): Promise<boolean> {
  const expected = pid + ":" + port;
  return new Promise(resolve => {
    const socket = createConnection(hubPipe(key));
    let reply = "";
    socket.setTimeout(1000, () => socket.destroy());
    socket.on("data", chunk => {
      reply += chunk;
      if (!expected.startsWith(reply)) socket.destroy();
    });
    socket.on("error", () => socket.destroy());
    socket.on("end", () => resolve(reply === expected));
    socket.on("close", () => resolve(false));
  });
}

function backendKey(key: string, backendId: string) {
  return "backend-" + createHash("sha256").update(key + ":" + backendId).digest("hex");
}

export async function matchesBackend(dir: string, backendId: string, pid: number, port: number) {
  return matchesPipe(backendKey(directoryKey(dir), backendId), pid, port);
}

export async function acquireDataDir(dir: string) {
  if (process.platform !== "win32") throw new Error("无法确认 Windows 数据目录标识");
  const key = directoryKey(dir);
  const owner = createServer(socket => socket.destroy());
  owner.listen({ path: "\\\\.\\pipe\\wayfinder-graph-datadir-" + key, exclusive: true });
  await once(owner, "listening");
  owner.unref();
  return {
    async publish(backendId: string, port: number) {
      const instance = await bindPipe(backendKey(key, backendId), port);
      owner.once("close", () => instance.close());
    },
    release: () => new Promise<void>((resolve, reject) =>
      owner.close(error => error ? reject(error) : resolve())),
  };
}

export function configDigest(dir: string): string {
  return createHash("sha256").update(readFileSync(join(dir, "backend.json"))).digest("hex");
}
