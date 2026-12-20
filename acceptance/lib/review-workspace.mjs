import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { startMockPlatformServer } from "./write-upstream.mjs";
import { join } from "node:path";
import { listIssueFixtures, loadIssueFixture } from "../../fixtures/index.mjs";
import { Backend } from "../../server/lib/api.ts";
import { HubServer } from "../../hub/lib/server.ts";
import { PRODUCT_VERSION } from "../../server/lib/product.ts";
import { registerBackendEntry, writeHubRuntime } from "../../server/lib/registry.ts";
import { buildDomainGraph, fromFixtureDataset, queryBillboard } from "../../server/domain/kernel.ts";

const WEB_ROOT = join(process.cwd(), "web");
assert.ok(existsSync(join(WEB_ROOT, "app.js")), "missing built web/app.js — run npm run build:web first");
assert.ok(
  !existsSync(join(WEB_ROOT, "types.js")),
  "web/types.js must not exist (shared/types.ts & web-src/types.ts must erase to zero runtime JS)",
);

export function seedStoreFromDomainInput(store, domainInput) {
  const github = domainInput.platform === "github";
  const incoming = github ? "blocked_by" : "is_blocked_by";
  store.data.syncCount = 1;
  store.data.revision = 1;
  store.data.lastSuccessAt = "2026-12-12T02:00:00Z";
  store.data.issues = {};
  store.data.relates = [];

  for (const item of domainInput.issues) {
    const nativeLinks = (item.nativeBlockedBy ?? []).map((b) => ({
      iid: b.blockerIid,
      linkType: incoming,
    }));
    const externalLinks = [];
    for (const unk of item.unknownBlockers ?? []) {
      if (unk.reason === "cross-project") {
        externalLinks.push({
          number: unk.displayNumber,
          title: null,
          state: "opened",
          repoUrl: unk.projectLocator,
          htmlUrl: null,
          kind: "blocked-by",
        });
      } else {
        nativeLinks.push({
          iid: unk.displayNumber,
          linkType: incoming,
        });
      }
    }

    store.data.issues[String(item.iid)] = {
      iid: item.iid,
      title: item.title,
      state: item.status === "closed" ? "closed" : "opened",
      workflowStatus: item.workflowStatus ?? null,
      labels: [...item.tags],
      assignee: item.owner ?? "",
      updatedAt: item.updatedAt ?? "2026-12-12T01:00:00Z",
      createdAt: item.createdAt ?? "2026-12-01T00:00:00Z",
      description: item.body ?? "",
      webUrl: item.webUrl ?? "",
      mapIid: item.bodyPartOfIid ?? null,
      blockers: (item.bodyBlockedBy ?? []).map((b) => b.blockerIid),
      nativeParent: item.nativeParentIid ?? null,
      nativeChildren: [],
      nativeLinks,
      externalLinks,
      linksFetchedAtKey: item.updatedAt ?? "2026-12-12T01:00:00Z",
      notesCount: 1,
      notes: [
        {
          author: "legacy-archiver",
          createdAt: "2026-12-01T08:00:00Z",
          body: `Legacy snapshot note on #${item.iid}`,
        },
      ],
      notesFetchedAtKey: item.updatedAt ?? "2026-12-12T01:00:00Z",
    };
  }

  for (const item of domainInput.issues) {
    if (item.nativeParentIid != null) {
      store.data.issues[String(item.nativeParentIid)]?.nativeChildren.push(item.iid);
    }
  }

  for (const edge of domainInput.edges) {
    if (edge.kind === "relates") {
      const a = Math.min(edge.from, edge.to);
      const b = Math.max(edge.from, edge.to);
      if (a !== b && !store.hasRelates(a, b)) {
        store.data.relates.push([a, b]);
      }
    } else if (edge.kind === "blocks") {
      const target = store.issue(edge.to);
      if (target) {
        if (edge.source === "body-blocked-by") {
          if (!target.blockers.includes(edge.from)) target.blockers.push(edge.from);
        } else if (
          !target.nativeLinks.some(
            (l) => l.iid === edge.from && (l.linkType === "is_blocked_by" || l.linkType === "blocked_by"),
          )
        ) {
          target.nativeLinks.push({ iid: edge.from, linkType: incoming });
        }
      }
    }
  }

  // GitHub snapshots store incoming dependencies followed by outgoing dependencies.
  if (github) {
    for (const edge of domainInput.edges) {
      if (edge.source === "native-dependencies") {
        store.issue(edge.from).nativeLinks.push({ iid: edge.to, linkType: "blocks" });
      }
    }
  }
  store.persist();
}

const metas = listIssueFixtures({ includePrivate: true });
export const hasPrivateGitLab = metas.some(
  (m) => m.id === "recorded-gitlab-aes-agent-20261129" && m.available,
);

const ghFixture = loadIssueFixture("recorded-github-parking-agents-20261129");
const ghDomainInput = fromFixtureDataset(ghFixture);
export const ghExpectedLease = queryBillboard(buildDomainGraph(ghDomainInput), {
  q: "lease",
  status: "all",
});

const glFixtureId = hasPrivateGitLab
  ? "recorded-gitlab-aes-agent-20261129"
  : "gitlab-unknown-blocks-incoming-open";
const glFixture = loadIssueFixture(glFixtureId);
const glDomainInput = fromFixtureDataset(glFixture);
// The public synthetic fixture stores Part of as evidence only. GitLab transports it in the description.
if (!hasPrivateGitLab) {
  for (const issue of glDomainInput.issues) {
    if (!issue.body && issue.bodyPartOfIid != null) issue.body = "Part of #" + issue.bodyPartOfIid;
  }
}
export const glExpectedMapTaskOr = queryBillboard(buildDomainGraph(glDomainInput), {
  status: "open",
  tags: ["wayfinder:map", "wayfinder:task"],
  tagMatch: "any",
});

// 基于注册 fixture 派生带原生工作流、父项来源冲突与未收录跨仓阻塞的测试视图（零独立样本复制）
const unknownSample = fromFixtureDataset(loadIssueFixture("github-unknown-blocks-incoming-open"));
const openSeeds = ghDomainInput.issues.filter((i) => i.status === "open").slice(0, 3);
export const workflowConflictInput = {
  platform: "github",
  repo: "parkth1026/workflow-lab",
  edges: [],
  issues: openSeeds.map((iss, idx) => ({
    ...iss,
    status: "open",
    workflowStatus: idx % 2 === 0 ? "In Progress" : "Ready",
    tags:
      idx === 0
        ? [
            "wayfinder:map",
            "needs-triage",
            "needs-info",
            "ready-for-agent",
            "ready-for-human",
            "wontfix",
          ]
        : ["wayfinder:task", "ready-for-agent"],
    nativeParentIid: idx === 1 ? openSeeds[0].iid : null,
    bodyPartOfIid: idx === 1 ? openSeeds[2].iid : null,
    nativeBlockedBy: [],
    bodyBlockedBy: [],
    unknownBlockers:
      idx === 0
        ? [
            ...(unknownSample.issues.flatMap((u) => u.unknownBlockers ?? []).slice(0, 1)),
            {
              platform: "github",
              projectLocator: "parkth1026/external-core",
              displayNumber: 9999,
              reason: "cross-project",
              evidence: "GitHub 跨仓库阻塞 parkth1026/external-core#9999",
            },
          ]
        : [],
  })),
};

export async function startReviewWorkspace({ hub = false, directGitLab = false, isolatedWriteTest = true, upstream = {}, githubFixture = ghFixture } = {}) {
  assert.notEqual(process.env.WAYFINDER_CLI_READS, "1", "隔离工作区仅使用本机模拟平台");
  const ownership = hub ? await import("../../server/lib/data-dir-owner.ts") : null;
  const tmp = join(process.cwd(), "data", "tmp");
  mkdirSync(tmp, {recursive:true});
  const dataRoot = hub ? mkdtempSync(join(tmp, "wf-review-")) : null;
  const dirs = dataRoot ? join(dataRoot, "identities") : tmp;
  mkdirSync(dirs, { recursive: true });
  const tmpGhDir = mkdtempSync(join(dirs, "wf-u2-gh-"));
  const tmpGlDir = mkdtempSync(join(dirs, "wf-u2-gl-"));
  let hubServer = null;
  let hubBase = null;
  let ghMock = null;
  let glMock = null;
  const cleanup = new AsyncDisposableStack();
  cleanup.defer(() => {
    for (const dir of dataRoot ? [dataRoot] : [tmpGhDir, tmpGlDir])
      rmSync(dir, { recursive: true, force: true });
  });
  cleanup.defer(() => glMock && new Promise(resolve => glMock.close(resolve)));
  cleanup.defer(() => ghMock && new Promise(resolve => ghMock.close(resolve)));
  const close = () => cleanup.disposeAsync();

  async function startBackend(options) {
    const owner = ownership ? await ownership.acquireDataDir(options.dataDir) : null;
    if (owner) {
      cleanup.defer(owner.release);
      writeFileSync(join(options.dataDir, "backend.json"), JSON.stringify(options.config));
    }
    const backend = new Backend(options);
    cleanup.defer(() => backend.stop());
    await backend.start();
    await owner?.publish(backend.backendId, backend.port);
    return backend;
  }

  try {
    if (dataRoot) {
      hubServer = new HubServer({
        fixedConnections: true, dataRoot, packageRoot: process.cwd(),
        serverEntry: join(process.cwd(), "server", "index.ts"),
        webRoot: join(process.cwd(), "hub", "web"), productVersion: PRODUCT_VERSION,
        log(level, message) { if (level === "error") console.error(message); },
      });
      cleanup.defer(() => hubServer.stop());
      const { port } = await hubServer.bind();
      const binding = await ownership.bindHubRoot(dataRoot, port);
      cleanup.defer(() => new Promise((resolve, reject) =>
        binding.close(error => error ? reject(error) : resolve())));
      writeHubRuntime(dataRoot, {
        port, pid: process.pid, productVersion: PRODUCT_VERSION, startedAt: new Date().toISOString(),
      });
      hubBase = "http://127.0.0.1:" + port;
    }
    function project(id, platform, path, origin) {
      return {
        id, path, name: path.split("/").at(-1), webUrl: origin + "/" + path, platform,
        membership: true, issueAccess: "readable", snapshot: { lastSuccessAt: "2026-12-12T02:00:00Z" },
      };
    }
    const ghProjects = [
      project(1001, "github", "parkth1026/parking-agents", "https://github.com"),
      project(1002, "github", "parkth1026/workflow-lab", "https://github.com"),
    ];
    const glProjects = [project(2390, "gitlab", "neon/TWE/aes-agent", "http://git.51vr.local")];
    writeFileSync(join(tmpGhDir, "projects.json"), JSON.stringify(ghProjects));
    writeFileSync(join(tmpGlDir, "projects.json"), JSON.stringify(glProjects));
    const ghToken = "gh-u2-test-token";
    const glToken = "gl-u2-test-token";
    ghMock = await startMockPlatformServer("github", ghProjects, ghToken, {
      1001: upstream[1001] ?? githubFixture,
      1002: {
        issues: workflowConflictInput.issues.map(issue => ({
          ...issue, id: issue.iid, parent: issue.nativeParentIid, url: issue.webUrl,
        })),
        edges: workflowConflictInput.issues.flatMap(issue => issue.unknownBlockers.map(blocker => ({
          kind: "blocks", from: blocker.displayNumber, to: issue.iid,
          repository: blocker.reason === "cross-project" ? blocker.projectLocator : undefined,
        }))),
      },
    });
    glMock = await startMockPlatformServer("gitlab", glProjects, glToken, { 2390: upstream[2390] ?? glFixture });
    const ghMockPort = ghMock.address().port;
    const glMockPort = glMock.address().port;

    const ghBackend = await startBackend({
      isolatedWriteTest,
      dataDir: tmpGhDir,
      webRoot: WEB_ROOT,
      portOverride: 0,
      config: {
        backendId: "u2-gh-binding",
        trustProxy: hub ? { proxyToken: randomBytes(32).toString("base64url") } : undefined,
        source: {
          platform: "github",
          baseUrl: `http://127.0.0.1:${ghMockPort}`,
          apiBase: `http://127.0.0.1:${ghMockPort}/`,
        },
        auth: { adapter: "static-token", token: ghToken },
      },
    });

    const glBackend = await startBackend({
      isolatedWriteTest,
      dataDir: tmpGlDir,
      webRoot: WEB_ROOT,
      portOverride: 0,
      config: {
        backendId: directGitLab ? "direct" : "u2-gl-binding",
        trustProxy: hub && !directGitLab ? { proxyToken: randomBytes(32).toString("base64url") } : undefined,
        source: {
          platform: "gitlab",
          baseUrl: `http://127.0.0.1:${glMockPort}`,
          apiBase: `http://127.0.0.1:${glMockPort}/api/v4/`,
        },
        auth: { adapter: "static-token", token: glToken },
      },
    });

    if (ghBackend.authReady) await ghBackend.authReady;
    if (glBackend.authReady) await glBackend.authReady;

    const ghPort = ghBackend.server.address().port;
    const glPort = glBackend.server.address().port;
    const ghBase = `http://127.0.0.1:${ghPort}`;
    const glBase = `http://127.0.0.1:${glPort}`;
    if (dataRoot) {
      for (const backend of [ghBackend, glBackend]) {
        assert.ok(backend.identity && !backend.authError, "隔离连接未通过本机身份核对");
        const { username, id } = backend.identity;
        await registerBackendEntry(dataRoot, {
          candidateKey: backend.backendId, backendId: backend.backendId, platform: backend.platform,
          host: backend.currentAccessContext().host, account: username,
          identityId: String(id), identityUsername: username, pid: process.pid, port: backend.port,
          dataDir: backend.dataDir, packageDir: process.cwd(), productVersion: PRODUCT_VERSION,
          createdAt: new Date().toISOString(),
        });
      }
    }

    function reset(round = 1) {
      ghBackend.authGeneration = round;
      glBackend.authGeneration = round;
      seedStoreFromDomainInput(ghBackend.store("1001"), fromFixtureDataset(githubFixture));
      seedStoreFromDomainInput(ghBackend.store("1002"), workflowConflictInput);
      seedStoreFromDomainInput(glBackend.store("2390"), glDomainInput);
    }
    reset();
    const ghEntry = hubBase ? hubBase + "/c/" + ghBackend.backendId + "/" : ghBase + "/";
    const glEntry = hubBase && !directGitLab ? hubBase + "/c/" + glBackend.backendId + "/" : glBase + "/";
    return { ghBackend, glBackend, ghBase, glBase, ghMock, glMock, reset, close, hubBase, ghEntry, glEntry };
  } catch (error) {
    await close();
    throw error;
  }
}
