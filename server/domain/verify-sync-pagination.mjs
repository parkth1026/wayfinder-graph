import assert from "node:assert/strict";
import test from "node:test";
import { startReviewWorkspace } from "../../acceptance/lib/review-workspace.mjs";
import { loadIssueFixture, platformApi } from "../../fixtures/index.mjs";
import { Backend } from "../lib/api.ts";

async function pagination(t, platform) {
  const github = platform === "GitHub";
  const id = github ? 1001 : 2390;
  const fixture = loadIssueFixture("gitlab-wide-120");
  fixture.issues = fixture.issues.slice(0, 101).map(row => ({ ...row, id: row.id + 1000000, parent: null }));
  fixture.edges = [];
  const workspace = await startReviewWorkspace({ isolatedWriteTest: false, upstream: { 2390: fixture } });
  const mock = github ? workspace.ghMock : workspace.glMock;
  const initial = github ? workspace.ghBackend : workspace.glBackend;
  let backend = initial;
  t.after(async () => {
    if (backend !== initial) backend.stop();
    await workspace.close();
  });
  const restart = async () => {
    backend.stop();
    const { config, dataDir, webRoot } = initial;
    backend = new Backend({
      config: { ...config, sync: { auditBatchSize: 1 } },
      dataDir, webRoot, portOverride: 0, isolatedWriteTest: false,
    });
    await backend.start();
    await backend.authReady;
  };
  const request = async (path, reason) => {
    const response = await fetch("http://127.0.0.1:" + backend.port + path, {
      signal: AbortSignal.timeout(15000), redirect: "error",
      ...(reason && { method: "POST", body: JSON.stringify({ reason }) }),
    });
    return { ...await response.json(), http: response.status };
  };
  const sync = reason => request("/api/projects/" + id + "/sync", reason);
  const read = path => request("/api/v2/projects/" + id + "/" + path);
  const board = () => read("billboard?status=all");
  if (!github) assert.equal((await sync("full")).summary.total, 101);
  const pages = [];
  const intercept = handler => {
    const [original] = mock.listeners("request");
    mock.removeListener("request", original);
    mock.on("request", (req, res) => {
      const url = new URL(req.url, initial.apiBase);
      if (url.pathname.endsWith("/" + id + "/issues") && url.searchParams.get("per_page") === "100") {
        const page = Number(url.searchParams.get("page") || 1);
        pages.push(page);
        const writeHead = res.writeHead.bind(res);
        let code, headers;
        res.writeHead = (status, fields) => {
          code = status;
          headers = fields;
          return res;
        };
        const end = res.end.bind(res);
        res.end = body => {
          const rows = handler(JSON.parse(body), page, headers, url, req.headers["if-none-match"]);
          writeHead(code, headers);
          return end(JSON.stringify(rows));
        };
      }
      original.call(mock, req, res);
    });
  };
  return { read, sync, board, restart, intercept, pages };
}

for (const platform of ["GitHub", "GitLab"]) {
  const github = platform === "GitHub";
  const key = github ? "number" : "iid";
  const sample = github ? platformApi.generateGitHubDatasets().issues[904][0] : platformApi.generateDatasets().issues[104][0];
  for (const fault of ["empty", "repeated"]) {
    test(platform + " retries from the committed cursor after " + fault + " incremental page 2", async t => {
      const { board, intercept, pages, restart, sync } = await pagination(t, platform);
      const before = await board();
      const cursors = [];
      const validators = [];
      let retry = false;
      const changed = { ...sample, [key]: before.data.matchingIids[0], updated_at: "2030-01-01T00:00:00Z" };
      intercept((_, page, headers, url, validator) => {
        cursors.push(url.searchParams.get(github ? "since" : "updated_after"));
        validators.push(validator);
        headers.ETag = '"first"';
        if (retry) {
          if (!github) Object.assign(headers, { "X-Total": "1", "X-Total-Pages": "1" });
          return [changed];
        }
        if (github) {
          url.searchParams.set("page", "2");
          if (page === 1) headers.Link = "<" + url.href + '>; rel="next"';
        } else if (page === 1) {
          headers["X-Next-Page"] = "2";
        }
        delete headers["X-Total"];
        delete headers["X-Total-Pages"];
        return page === 2 && fault === "empty" ? [] : [changed];
      });
      assert.equal((await sync("auto")).http, 502);
      assert.deepEqual(pages, [1, 2]);
      await restart();
      const retained = await board();
      assert.deepEqual(retained.data, before.data);
      assert.equal(retained.resourceState.coverage, "partial");
      assert.equal(retained.resourceState.lastCheckedAt, before.resourceState.lastCheckedAt);
      retry = true;
      const recovered = await sync("auto");
      assert.equal(recovered.http, 200);
      assert.equal(recovered.full, false);
      assert.deepEqual(recovered.changes.updated, [changed[key]]);
      assert.deepEqual(pages, [1, 2, 1]);
      assert.ok(cursors[0] && cursors.every(cursor => cursor === cursors[0]));
      assert.deepEqual(validators, [undefined, undefined, undefined]);
      const after = await board();
      assert.equal(after.resourceState.coverage, "complete");
      assert.equal(after.data.nodes.find(row => row.iid === changed[key]).title, changed.title);
    });
  }
  for (const [fault, inject] of [
    ["same-page duplicate", rows => { rows[1] = { ...rows[0], title: rows[1].title }; }],
    ["invalid number", rows => { rows[1][key] = 0; }],
    ["skipped page", (_, headers) => {
      if (github) headers.Link = headers.Link.replace("page=2", "page=3");
      else headers["X-Next-Page"] = "3";
    }],
    ["contradictory pagination", (_, headers) => {
      if (github) headers.Link = headers.Link.replace('rel="next"', 'rel="last"');
      else headers["X-Page"] = "2";
    }],
    ["changed query", (_, headers) => {
      if (github) headers.Link = headers.Link.replace("state=all", "state=open");
      else headers["X-Per-Page"] = "50";
    }],
    ["truncated page metadata", (rows, headers) => {
      if (github) headers.Link = headers.Link.slice(0, -4);
      else {
        rows.pop();
        delete headers["X-Total"];
        delete headers["X-Next-Page"];
      }
    }],
  ]) {
    test(platform + " rejects " + fault + " before requesting more pages", async t => {
      const { sync, board, restart, intercept, pages } = await pagination(t, platform);
      const before = await board();
      let broken = true;
      intercept((rows, page, headers) => {
        if (broken && page === 1) inject(rows, headers);
        return rows;
      });
      const failed = await sync("full");
      assert.equal(failed.http, 502);
      assert.deepEqual(pages, [1]);
      await restart();
      const retained = await board();
      assert.deepEqual(retained.data, before.data);
      assert.equal(retained.resourceState.coverage, "partial");
      assert.equal(retained.resourceState.lastTraversalCompleteAt, before.resourceState.lastTraversalCompleteAt);
      broken = false;
      const recovered = await sync("auto");
      assert.equal(recovered.summary.total, 101);
      assert.deepEqual(recovered.changes.removed, []);
      assert.deepEqual(pages, [1, 1, 2]);
      assert.equal((await board()).resourceState.coverage, "complete");
    });
  }
  test(platform + " full sync rejects overlapping pages even when the URL advances", async t => {
    const { read, sync, board, restart, intercept, pages } = await pagination(t, platform);
    const before = await board();
    let last, missing, healthy = false;
    intercept((rows, page, headers) => {
      if (healthy) {
        if (!rows.length) return rows;
        delete headers.Link;
        if (platform === "GitLab") {
          Object.assign(headers, { "X-Total": "100", "X-Total-Pages": "1", "X-Next-Page": "" });
        }
        return rows;
      }
      if (page === 1) last = rows.at(-1);
      if (page === 2) {
        missing = rows[0].number ?? rows[0].iid;
        return [last];
      }
      return rows;
    });
    const failed = await sync("full");
    assert.deepEqual(pages, [1, 2]);
    assert.ok(before.data.matchingIids.includes(missing));
    const retained = async () => {
      const after = await board();
      assert.deepEqual({
        http: failed.http, removed: failed.changes?.removed,
        count: after.data.totalCount, coverage: after.resourceState.coverage,
      }, { http: 502, removed: undefined, count: 101, coverage: "partial" });
      assert.deepEqual(after.data, before.data);
      assert.equal(after.resourceState.error.code, "UPSTREAM_UNAVAILABLE");
      assert.equal(after.resourceState.lastCheckedAt, before.resourceState.lastCheckedAt);
      assert.equal(after.revision, before.revision);
    };
    await retained();
    await restart();
    await retained();
    assert.equal((await read("issues/" + missing)).http, 200);
    await restart();
    healthy = true;
    const retry = await sync("auto");
    assert.equal(retry.full, true);
    assert.deepEqual(retry.changes.removed, [missing]);
    assert.equal(retry.summary.total, 100);
    assert.equal((await read("issues/" + missing)).http, 404);
    const recovered = await board();
    assert.equal(recovered.resourceState.coverage, "complete");
    assert.equal(recovered.resourceState.error, null);
    assert.equal((await sync("auto")).full, false);
    assert.deepEqual(pages, [1, 2, 1, 1]);
  });
}
