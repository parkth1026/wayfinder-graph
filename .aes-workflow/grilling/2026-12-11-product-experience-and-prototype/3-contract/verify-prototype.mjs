import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const mode = process.argv.find(a => a.startsWith('--check='))?.slice('--check='.length);
if (!['q4', 'c1c2c3', 'glossary', 'closeout'].includes(mode)) {
  console.error('Usage: node verify-prototype.mjs --check=q4|c1c2c3|glossary|closeout');
  process.exit(2);
}

const repoRoot = process.cwd();
const protoDir = resolve(repoRoot, 'docs/research/prototypes/2026-11-28-billboard-graph');
const SEMANTICS_SHA = '1c8d9e30c3e7fc90ac6645163214314b5107107d';
const PROTOTYPE_SHA = '7a684ab495bcab8950db29a96b022b3a32d3941c';

function rebuildBundle() {
  execFileSync(process.execPath, [resolve(protoDir, 'build.mjs')], { cwd: repoRoot, stdio: 'pipe' });
}

async function startPrototypeServer() {
  const fixturesMod = await import(pathToFileURL(resolve(repoRoot, 'fixtures/index.mjs')).href);
  const { loadIssueFixture, loadIssueFixtureEvidence } = fixturesMod;
  const assets = {
    '/': { file: resolve(protoDir, 'index.html'), type: 'text/html' },
    '/prototype.bundle.js': { file: resolve(protoDir, 'prototype.bundle.js'), type: 'text/javascript' },
    '/prototype.bundle.css': { file: resolve(protoDir, 'prototype.bundle.css'), type: 'text/css' }
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/api/dataset') {
      const platform = url.searchParams.get('platform');
      const id = platform === 'github'
        ? 'recorded-github-parking-agents-20261129'
        : 'recorded-gitlab-aes-agent-20261129';
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ dataset: loadIssueFixture(id), evidence: loadIssueFixtureEvidence(id) }));
      return;
    }
    const asset = assets[url.pathname];
    if (!asset) { res.writeHead(404); res.end(); return; }
    res.setHeader('Content-Type', asset.type + '; charset=utf-8');
    res.end(readFileSync(asset.file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}`, loadIssueFixture };
}

async function launchBrowser() {
  try { return await chromium.launch({ headless: true }); }
  catch {
    for (const channel of ['chrome', 'msedge']) {
      try { return await chromium.launch({ headless: true, channel }); } catch {}
    }
    throw new Error('No Chromium, Chrome, or Edge executable available for Playwright');
  }
}

async function runThreeTimes(fn) {
  rebuildBundle();
  const { server, baseUrl, loadIssueFixture } = await startPrototypeServer();
  let browser;
  try {
    browser = await launchBrowser();
    for (let run = 1; run <= 3; run++) {
      const context = await browser.newContext({ viewport: { width: 760, height: 850 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(String(e)));
      try {
        await fn(page, baseUrl, loadIssueFixture, run);
        assert.deepEqual(errors, [], `Run ${run} unexpected page errors: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }
  } finally {
    if (browser) await browser.close();
    await new Promise(r => server.close(r));
  }
}

async function checkQ4() {
  await runThreeTimes(async (page, baseUrl, loadIssueFixture) => {
    const gh = loadIssueFixture('recorded-github-parking-agents-20261129');
    const byId = new Map(gh.issues.map(i => [i.id, i]));
    const ancestors = id => {
      const out = [];
      let cur = byId.get(id);
      while (cur && cur.parent != null) { out.push(cur.parent); cur = byId.get(cur.parent); }
      return out;
    };

    await page.goto(baseUrl + '/?project=parkth1026%2Fparking-agents');
    await page.waitForFunction(() => document.querySelector('.p-repo')?.textContent === 'parkth1026/parking-agents');

    // 1. Default open view keeps roots collapsed.
    assert.equal(await page.locator('[data-row="119"]').count(), 0);
    assert.equal(await page.locator('#p-status').inputValue(), 'open');

    // 2. Search "lease" auto-expands exact row set [100, 119] and hides #p-reveal until user manually collapses.
    await page.locator('#p-query').fill('lease');
    await page.locator('[data-row="119"]').waitFor({ state: 'visible', timeout: 3000 });
    const leaseRows = await page.locator('[data-row]').evaluateAll(els => els.map(e => Number(e.dataset.row)));
    assert.deepEqual(leaseRows, [100, 119]);
    const summaryText = await page.locator('.p-summary > span').innerText();
    assert.equal(summaryText, '1 个事项命中 · 另保留 1 个祖先路径节点');
    assert.equal(await page.locator('#p-reveal').isHidden(), true, '#p-reveal stays hidden when all matched paths are auto-expanded');

    // Manual collapse during filter hides #119 and reveals #p-reveal; clicking #p-reveal re-expands without polluting manual set.
    await page.locator('[data-toggle="100"]').click();
    assert.equal(await page.locator('[data-row="119"]').count(), 0);
    assert.equal(await page.locator('#p-reveal').isVisible(), true);
    await page.locator('#p-reveal').click();
    assert.equal(await page.locator('[data-row="119"]').count(), 1);

    // Emptying search input directly restores pre-filter collapsed state.
    await page.locator('#p-query').fill('');
    assert.equal(await page.locator('[data-row="119"]').count(), 0);

    // 3. Manually expand #100, apply wide tag wayfinder:task, verify exact hit+ancestor count, then #p-clear restores status=open, OR, and manual #100 only.
    await page.locator('[data-toggle="100"]').click();
    assert.equal(await page.locator('[data-row="119"]').count(), 1);
    await page.locator('.p-label-filter summary').click();
    await page.locator('#p-tagmatch').selectOption('all');
    await page.locator('.p-label-filter summary').click();
    await page.locator('[data-preset="wayfinder:task"]').click();

    const expectedTaskHits = gh.issues.filter(i => i.status === 'open' && i.tags.includes('wayfinder:task')).map(i => i.id);
    const expectedRetained = new Set([...expectedTaskHits, ...expectedTaskHits.flatMap(ancestors)]);
    const actualTaskRows = await page.locator('[data-row]').evaluateAll(els => els.map(e => Number(e.dataset.row)).sort((a, b) => a - b));
    assert.deepEqual(actualTaskRows, [...expectedRetained].sort((a, b) => a - b));

    await page.locator('#p-status').selectOption('closed');
    await page.locator('#p-clear').click();
    assert.equal(await page.locator('#p-status').inputValue(), 'open', 'Clear must reset status to open');
    assert.equal(await page.locator('#p-tagmatch').inputValue(), 'any', 'Clear must reset tagMatch to any (OR)');
    const expandedAfterClear = await page.locator('[data-toggle][aria-expanded="true"]').evaluateAll(els => els.map(e => Number(e.dataset.toggle)));
    assert.deepEqual(expandedAfterClear, [100], 'Only manually expanded #100 remains expanded after Clear');

    // 4. Empty search message + restore, and status-only switch keeps roots collapsed.
    await page.locator('#p-query').fill('zzznonexistent-term-999');
    const emptyText = await page.locator('.p-empty').innerText();
    assert.match(emptyText, /没有匹配的事项/);
    assert.match(emptyText, /隐藏不代表事项不存在/);
    await page.locator('#p-clear').click();
    assert.equal(await page.locator('[data-row="119"]').count(), 1);
    await page.locator('[data-toggle="100"]').click();
    await page.locator('#p-status').selectOption('closed');
    assert.equal(await page.locator('[data-toggle][aria-expanded="true"]').count(), 0);
  });
  console.log('PASS: AC-001 Q4 verified 3x consecutively with exact row sets & clear=open');
}

async function checkC1C2C3() {
  const protoJs = readFileSync(resolve(protoDir, 'prototype.js'), 'utf8');
  const readingJs = readFileSync(resolve(protoDir, 'reading-ui.js'), 'utf8');
  assert.equal(protoJs.includes('function scopeFor('), true, 'scopeFor must remain for frozen golden v1');
  assert.equal(/renderGraphDemo/.test(protoJs), false, 'renderGraphDemo must be removed');
  assert.equal(/function enhanceGraph/.test(readingJs), false, 'enhanceGraph must be removed');

  await runThreeTimes(async (page, baseUrl) => {
    await page.goto(baseUrl + '/?project=parkth1026%2Fparking-agents');
    await page.waitForFunction(() => document.querySelector('.p-repo')?.textContent === 'parkth1026/parking-agents');
    const views = await page.locator('[data-project-view]').evaluateAll(els => els.map(e => e.dataset.projectView));
    assert.deepEqual(views, ['billboard', 'atlas']);
    assert.equal(await page.locator('#p-graph-host').count(), 0);

    // Even if legacy OPEN is dispatched, no single-issue local Graph host renders.
    await page.evaluate(() => dispatch({ type: 'OPEN', id: 141 }));
    assert.equal(await page.locator('#p-graph-host').count(), 0);

    // Legacy history.state.reading.view='graph' migrates cleanly to Billboard, while explicit ?view=graph wins (D5).
    await page.evaluate(() => history.replaceState({ project: 'parkth1026/parking-agents', reading: { view: 'graph', status: 'open', tags: [] } }, ''));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#p-board') !== null);
    await page.goto(baseUrl + '/?project=parkth1026%2Fparking-agents&view=graph');
    await page.waitForFunction(() => document.querySelector('.star-sky') !== null);

    // GitHub #141 shows exact blocked by #126.
    await page.locator('[data-project-view="billboard"]').click();
    await page.locator('#p-query').fill('141');
    await page.locator('[data-read="141"]').click();
    await page.locator('#p-reader').waitFor({ state: 'visible', timeout: 3000 });
    assert.match(await page.locator('#p-reader').innerText(), /blocked by[\s\S]*?#126/i);

    // GitLab switches repo and hides/disables native workflow selector (C3).
    await page.goto(baseUrl + '/?project=neon%2FTWE%2Faes-agent');
    await page.waitForFunction(() => document.querySelector('.p-repo')?.textContent === 'neon/TWE/aes-agent');
    assert.equal(await page.locator('#p-workflow').isHidden(), true);
    assert.equal(await page.locator('#p-workflow').isDisabled(), true);
  });
  console.log('PASS: AC-002 C1/C2/C3 & D5 verified 3x consecutively');
}

function checkGlossary() {
  const text = readFileSync(resolve(repoRoot, 'GLOSSARY.md'), 'utf8');
  assert.equal(text.includes('展示所选事项范围内关系的图视图'), false);
  const sections = Object.fromEntries(
    [...text.matchAll(/\*\*([^*]+)\*\*：\r?\n([\s\S]*?)(?=\r?\n\*\*|$)/g)].map(m => [m[1], m[2]])
  );
  for (const term of ['Billboard', 'Graph', 'Issue 导航', '关系来源', '主状态', '原生工作流', '派生阻塞提示', '未收录（状态未知）']) {
    assert(sections[term], `GLOSSARY.md missing entry: ${term}`);
  }
  assert.equal(sections['Billboard'].includes('并进入 Graph 阅读关系'), false, 'Billboard entry must not keep stale local Graph phrasing');
  assert.match(sections['Graph'], /项目级关系星图/);
  assert.match(sections['Issue 导航'], /blocked by/);

  const adrPath = resolve(repoRoot, 'docs/adr/0001-graph-is-project-star-map.md');
  assert.equal(existsSync(adrPath), true, 'ADR-0001 must exist');
  assert.match(readFileSync(adrPath, 'utf8'), /#10/);
  console.log('PASS: AC-003 GLOSSARY.md entries and ADR-0001 verified');
}

function checkCloseout() {
  assert.equal(existsSync(resolve(repoRoot, '.playwright-cli')), false, '.playwright-cli must not exist');
  const prodRangeDiff = execFileSync('git', ['diff', '--name-only', '4a79b10..HEAD', '--', 'server/', 'web-src/', 'hub/', 'launcher/'], { encoding: 'utf8' }).trim();
  assert.equal(prodRangeDiff, '', `Production directories must have zero committed diff since 4a79b10; found:\n${prodRangeDiff}`);
  const dirtyTargets = execFileSync('git', ['status', '--porcelain', '--', 'server/', 'web-src/', 'hub/', 'launcher/', 'docs/research/prototypes/2026-11-28-billboard-graph/', 'GLOSSARY.md', 'docs/adr/'], { encoding: 'utf8' }).trim();
  assert.equal(dirtyTargets, '', `Target paths must be cleanly committed; found:\n${dirtyTargets}`);

  for (const sha of [SEMANTICS_SHA, PROTOTYPE_SHA]) {
    execFileSync('git', ['merge-base', '--is-ancestor', sha, 'HEAD']);
    const remoteBranches = execFileSync('git', ['branch', '-r', '--contains', sha], { encoding: 'utf8' }).trim();
    assert(remoteBranches.length > 0, `Commit ${sha} must be pushed to remote`);
  }

  const query = `{
    repository(owner: "parkth1026", name: "wayfinder-graph") {
      i1: issue(number: 1) { state body }
      i3: issue(number: 3) { state closedAt comments(last: 5) { nodes { body } } }
      i4: issue(number: 4) { state closedAt comments(last: 5) { nodes { body } } }
      i6: issue(number: 6) { state closedAt comments(last: 5) { nodes { body } } }
      i7: issue(number: 7) { state closedAt comments(last: 5) { nodes { body } } }
      i11: issue(number: 11) { state closedAt comments(last: 5) { nodes { body } } }
      i12: issue(number: 12) { state closedAt comments(last: 5) { nodes { body } } }
    }
  }`;
  const repo = JSON.parse(execFileSync('gh', ['api', 'graphql', '-f', `query=${query}`], { encoding: 'utf8' })).data.repository;
  const requiredShaByIssue = {
    4: SEMANTICS_SHA,
    3: PROTOTYPE_SHA,
    11: PROTOTYPE_SHA,
    6: PROTOTYPE_SHA,
    12: PROTOTYPE_SHA,
    7: PROTOTYPE_SHA
  };
  for (const [numStr, sha] of Object.entries(requiredShaByIssue)) {
    const issue = repo['i' + numStr];
    assert.equal(issue.state, 'CLOSED', `Issue #${numStr} must be CLOSED`);
    assert(issue.comments.nodes.some(c => c.body.includes(sha)), `Issue #${numStr} must contain exact 40-char SHA ${sha}`);
  }
  const t = n => Date.parse(repo['i' + n].closedAt);
  assert(t(4) <= t(11) && t(11) <= t(6) && t(6) <= t(7), 'Topological close order #4 -> #11 -> #6 -> #7 violated');
  assert(t(3) <= t(6) && t(12) <= t(7), 'Topological close order #3 -> #6 and #12 -> #7 violated');
  assert.equal(repo.i1.state, 'CLOSED', 'Map #1 root issue must be CLOSED with updated Decisions so far');
  console.log('PASS: AC-004 pushed SHAs, zero production diff, topological ticket closures, and Map #1 closeout verified');
}

if (mode === 'q4') await checkQ4();
else if (mode === 'c1c2c3') await checkC1C2C3();
else if (mode === 'glossary') checkGlossary();
else if (mode === 'closeout') checkCloseout();
