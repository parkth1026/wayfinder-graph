import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { startMockPlatformServer } from "./write-upstream.mjs";
import { join } from "node:path";
import { listIssueFixtures, loadIssueFixture } from "../../fixtures/index.mjs";
import { Backend } from "../../server/lib/api.ts";
import { buildDomainGraph, fromFixtureDataset, queryBillboard } from "../../server/domain/kernel.ts";

const WEB_ROOT = join(process.cwd(), "web");
assert.ok(existsSync(join(WEB_ROOT, "app.js")), "missing built web/app.js — run npm run build:web first");
assert.ok(
  !existsSync(join(WEB_ROOT, "types.js")),
  "web/types.js must not exist (shared/types.ts & web-src/types.ts must erase to zero runtime JS)",
);

function seedStoreFromDomainInput(store, domainInput) {
  store.data.syncCount = 1;
  store.data.revision = 1;
  store.data.lastSuccessAt = "2026-12-12T02:00:00Z";
  store.data.issues = {};
  store.data.relates = [];

  for (const item of domainInput.issues) {
    const nativeLinks = (item.nativeBlockedBy ?? []).map((b) => ({
      iid: b.blockerIid,
      linkType: "is_blocked_by",
    }));
    const externalLinks = [];
    for (const unk of item.unknownBlockers ?? []) {
      if (unk.reason === "cross-project") {
        externalLinks.push({
          number: unk.displayNumber,
          iid: unk.displayNumber,
          repoUrl: unk.projectLocator,
          state: "open",
          kind: "blocked-by",
          linkType: "is_blocked_by",
          title: null,
        });
      } else {
        nativeLinks.push({
          iid: unk.displayNumber,
          linkType: "is_blocked_by",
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
          target.nativeLinks.push({ iid: edge.from, linkType: "is_blocked_by" });
        }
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

export async function startReviewWorkspace({ isolatedWriteTest = true } = {}) {
  const tmp = join(process.cwd(), "data", "tmp");
  mkdirSync(tmp, {recursive:true});
  const tmpGhDir = mkdtempSync(join(tmp, "wf-u2-gh-"));
  const tmpGlDir = mkdtempSync(join(tmp, "wf-u2-gl-"));
  let ghMock = null;
  let glMock = null;
  let ghBackend = null;
  let glBackend = null;
  async function close() {
    ghBackend?.stop();
    glBackend?.stop();
    if (ghMock) await new Promise((r) => ghMock.close(r));
    if (glMock) await new Promise((r) => glMock.close(r));
    rmSync(tmpGhDir, { recursive: true, force: true });
    rmSync(tmpGlDir, { recursive: true, force: true });
  }
  try {
    ghMock = await startMockPlatformServer("github");
    glMock = await startMockPlatformServer("gitlab");
    ghMock.snapshotCounts = new Map([["1001", ghDomainInput.issues.length], ["1002", workflowConflictInput.issues.length]]);
    glMock.snapshotCounts = new Map([["2390", glDomainInput.issues.length]]);
    const ghMockPort = ghMock.address().port;
    const glMockPort = glMock.address().port;

    writeFileSync(
      join(tmpGhDir, "projects.json"),
      JSON.stringify([
        {
          id: 1001,
          path: "parkth1026/parking-agents",
          name: "parking-agents",
          webUrl: "https://github.com/parkth1026/parking-agents",
          platform: "github",
          membership: true,
          issueAccess: "readable",
          snapshot: { lastSuccessAt: "2026-12-12T02:00:00Z" },
        },
        {
          id: 1002,
          path: "parkth1026/workflow-lab",
          name: "workflow-lab",
          webUrl: "https://github.com/parkth1026/workflow-lab",
          platform: "github",
          membership: true,
          issueAccess: "readable",
          snapshot: { lastSuccessAt: "2026-12-12T02:00:00Z" },
        },
      ]),
      "utf8",
    );

    writeFileSync(
      join(tmpGlDir, "projects.json"),
      JSON.stringify([
        {
          id: 2390,
          path: "neon/TWE/aes-agent",
          name: "aes-agent",
          webUrl: "http://git.51vr.local/neon/TWE/aes-agent",
          platform: "gitlab",
          membership: true,
          issueAccess: "readable",
          snapshot: { lastSuccessAt: "2026-12-12T02:00:00Z" },
        },
      ]),
      "utf8",
    );

    ghBackend = new Backend({
      isolatedWriteTest,
      dataDir: tmpGhDir,
      webRoot: WEB_ROOT,
      portOverride: 0,
      config: {
        backendId: "u2-gh-binding",
        source: {
          platform: "github",
          baseUrl: `http://127.0.0.1:${ghMockPort}`,
          apiBase: `http://127.0.0.1:${ghMockPort}/`,
        },
        auth: { adapter: "static-token", token: "gh-u2-test-token" },
      },
    });

    glBackend = new Backend({
      isolatedWriteTest,
      dataDir: tmpGlDir,
      webRoot: WEB_ROOT,
      portOverride: 0,
      config: {
        backendId: "u2-gl-binding",
        source: {
          platform: "gitlab",
          baseUrl: `http://127.0.0.1:${glMockPort}`,
          apiBase: `http://127.0.0.1:${glMockPort}/api/v4/`,
        },
        auth: { adapter: "static-token", token: "gl-u2-test-token" },
      },
    });

    await ghBackend.start();
    await glBackend.start();
    if (ghBackend.authReady) await ghBackend.authReady;
    if (glBackend.authReady) await glBackend.authReady;

    const ghPort = ghBackend.server.address().port;
    const glPort = glBackend.server.address().port;
    const ghBase = `http://127.0.0.1:${ghPort}`;
    const glBase = `http://127.0.0.1:${glPort}`;

    function reset(round = 1) {
      seedStoreFromDomainInput(ghBackend.store("1001"), ghDomainInput);
      seedStoreFromDomainInput(ghBackend.store("1002"), workflowConflictInput);
      seedStoreFromDomainInput(glBackend.store("2390"), glDomainInput);
      ghBackend.authGeneration = round;
      glBackend.authGeneration = round;

    }
    reset();
    return { ghBackend, glBackend, ghBase, glBase, ghMock, glMock, reset, close };
  } catch (error) {
    await close();
    throw error;
  }
}
