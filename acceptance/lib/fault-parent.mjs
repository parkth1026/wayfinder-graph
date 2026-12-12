import assert from "node:assert/strict";
import { platformApi } from "../../fixtures/index.mjs";
import { deriveIssue } from "../../server/lib/model.ts";
import { toCommonIssue } from "../../server/lib/github.ts";

export function injectExternalParent({ ghMock, ghBackend }) {
  const gh = platformApi.generateGitHubDatasets();
  const ref = gh.subIssues["901:20"][0];
  const outside = gh.issues[901].find(row => row.number === 20);
  const row = gh.issues[ref.repoId].find(row => row.number === ref.number);
  ghMock.seedIssue(1001, row);
  const child = deriveIssue(toCommonIssue(row));
  const store = ghBackend.store("1001");
  assert.ok(store.issue(outside.number));
  child.mapIid = outside.number;
  store.upsertIssue(child);
  store.persist();
  const repository_url = new URL("/repositories/901", ghBackend.apiBase).href;
  const [original] = ghMock.listeners("request");
  ghMock.removeListener("request", original);
  ghMock.on("request", (req, res) => {
    const url = new URL(req.url, ghBackend.apiBase);
    if (!url.pathname.endsWith("/" + child.iid + "/parent")) return original.call(ghMock, req, res);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ...outside, repository_url }));
  });
  return { child, outside, repository_url };
}
