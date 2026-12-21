import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright";
import { chromiumLaunchOptions } from "../acceptance/lib/browser.mjs";

const baseline = "d482649ac38d84c7e4436a306cbe61c84ed03b28";
const options = {viewport: {width: 760, height: 850}, locale: "zh-CN", deviceScaleFactor: 1, serviceWorkers: "block"};

function fingerprint(root) {
  const hash = createHash("sha256");
  for (const dir of ["server", "web", "shared", "hub/lib", "acceptance/lib"]) {
    for (const name of readdirSync(join(root, dir), {recursive:true, withFileTypes:true}).filter(x => x.isFile())
      .map(x => join(x.parentPath, x.name)).sort()) hash.update(relative(root, name)).update(readFileSync(name));
  }
  return hash.digest("hex");
}

async function withProduct(root, work) {
  const previous = process.cwd();
  const output = console.log;
  console.log = (...args) => {
    if (!String(args[0]).startsWith("[backend]")) output(...args);
  };
  process.chdir(root);
  let workspace, browser;
  try {
    const api = await import(pathToFileURL(resolve("acceptance/lib/review-workspace.mjs")));
    assert(api.hasPrivateGitLab, "FULL fixtures required");
    workspace = await api.startReviewWorkspace({isolatedWriteTest:false});
    browser = await chromium.launch({channel:"chrome", ...chromiumLaunchOptions});
    const {ghBase, glBase} = workspace;
    const newPage = async () => {
      const page = await browser.newPage(options);
      page.setDefaultTimeout(4000);
      await page.context().route("**/*", route =>
        [ghBase, glBase].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      return page;
    };
    return await work({newPage, ghBase, glBase, version:browser.version()});
  } finally {
    await browser?.close();
    await workspace?.close();
    process.chdir(previous);
    console.log = output;
  }
}

async function capture(root) {
  return withProduct(root, async ({newPage, ghBase, version}) => {
    const images = [];
    for (const state of ["list", "graph", "reader"]) {
      const page = await newPage();
      const pending = trackQueries(page);
      await page.goto(ghBase + "/?project=1001&view=billboard");
      await page.locator('[data-row-open="171"]').first().waitFor();
      if (state === "graph") {
        await page.getByRole("button", {name: /^(?:Graph|星图(?: Graph)?)$/}).click();
        await page.locator('.star-map-shell, [data-testid="project-star-map"]').waitFor();
      }
      if (state === "reader") {
        await page.locator('[data-row-open="171"]').first().click();
        await page.locator("#reader[open] .p-reader-copy").first().waitFor();
      }
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await stable(page, pending);
      images.push(await page.screenshot({animations:"disabled"}));
      await page.close();
    }
    return {images, version};
  });
}

function unpack(root, version, ref) {
  const tree = join(root, version);
  mkdirSync(tree);
  const archive = tree + ".tar";
  execFileSync("git", ["archive", "-o", archive, ref, "package.json", "server", "web", "shared", "hub/lib", "acceptance/lib"]);
  execFileSync("tar", ["-xf", archive, "-C", tree]);
  mkdirSync(join(tree, "fixtures"));
  writeFileSync(join(tree, "fixtures/index.mjs"), `export * from "${pathToFileURL(resolve("fixtures/index.mjs"))}";`);
  return tree;
}

export async function prepare(folder, sessions, template) {
  const root = resolve(folder);
  mkdirSync(resolve(root, ".."), {recursive:true});
  mkdirSync(root);
  const head = execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8"}).trim();
  const old = await capture(unpack(root, "baseline", baseline));
  const candidate = unpack(root, "candidate", head);
  const build = fingerprint(candidate);
  const current = await capture(candidate);
  assert.equal(current.version, old.version);
  assert.equal(build, fingerprint(candidate), "candidate changed");
  const labels = ["A", "A", "B", "B", randomInt(2) ? "A" : "B"];
  const versions = {};
  for (const id of sessions) {
    const label = labels.splice(randomInt(labels.length), 1)[0];
    versions[id] = label;
    mkdirSync(join(root, id));
    for (const side of ["A", "B"]) {
      (label === side ? current : old).images.forEach((bytes, i) =>
        writeFileSync(join(root, id, side + (i + 1) + ".png"), bytes));
    }
  }
  writeFileSync(join(root, "key.json"), JSON.stringify({baseline, head, build, browser:current.version, versions}, null, 2));
  writeFileSync(join(root, "grades.csv"), template + "\n");
  console.log("AI evidence ready", folder, head, build);
}

async function act(page, line) {
  const [verb, ...args] = line.split(" ");
  const [x, y, dy] = args.map(Number);
  switch (verb) {
    case "click": return page.mouse.click(x, y);
    case "move": return page.mouse.move(x, y);
    case "wheel":
      await page.mouse.move(x, y);
      return page.mouse.wheel(0, dy);
    case "key": return page.keyboard.press(args[0]);
    case "type": return page.keyboard.insertText(args.join(" "));
    case "offline": case "online": return page.context().setOffline(verb === "offline");
    case "reload": return page.reload();
    case "wait": return page.waitForTimeout(500);
    default: throw Error("click x y | move x y | wheel x y dy | key NAME | type TEXT | offline | online | reload | wait");
  }
}

function trackQueries(page) {
  const pending = new Set();
  page.on("request", r => {
    if (["fetch","xhr"].includes(r.resourceType())) pending.add(r);
  });
  for (const event of ["requestfinished","requestfailed"]) page.on(event, r => pending.delete(r));
  return pending;
}

async function stable(page, pending) {
  const deadline = performance.now() + 8000;
  let last, since;
  while (performance.now() < deadline) {
    const state = await page.evaluate(() => [
      document.body.innerText, document.activeElement?.value, document.querySelector("[aria-busy=true]") != null
    ]);
    const text = JSON.stringify(state);
    if (text !== last || pending.size || state[2]) {
      since = performance.now();
      last = text;
    } else if (performance.now() - since >= 180) {
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      return;
    }
    await page.waitForTimeout(35);
  }
  throw Error("UI not stable");
}

export async function session(root, id, items, key) {
  const candidate = resolve(root, "candidate");
  assert.equal(fingerprint(candidate), key.build, "candidate changed");
  const dir = resolve(root, id);
  const file = join(dir, "events.jsonl");
  writeFileSync(file, "", {flag:"wx"});
  const log = event => appendFileSync(file, JSON.stringify({at:new Date(), ...event}) + "\n");
  const lines = createInterface({input:process.stdin, terminal:false});
  const input = lines[Symbol.asyncIterator]();
  const next = async () => {
    const line = await input.next();
    assert(!line.done, "session incomplete");
    return line.value.trim();
  };
  try {
    console.log("AI_ONLY", id, "rate AAAA BBBB");
    const match = /^rate ([1-7]{4}) ([1-7]{4})$/.exec(await next());
    assert(match, "rate AAAA BBBB (1..7)");
    log({id, build:key.build, ratings:{A:match[1], B:match[2]}});
    await withProduct(candidate, async ({newPage, ghBase, glBase, version}) => {
      assert.equal(version, key.browser);
      for (const item of items) {
        const page = await newPage();
        const project = item === "Q5" ? 2390 : ["Q1","Q6"].includes(item) ? 1002 : 1001;
        const url = (project === 2390 ? glBase : ghBase) + "/?project=" + project;
        const pending = trackQueries(page);
        await page.addInitScript(() => {
          Object.defineProperty(navigator, "clipboard", { value: {
            writeText: async value => { window.copiedText = value; }
          }});
        });
        let total = 0, step = 0, handoff = false;
        let line = "open";
        for (;;) {
          const t0 = performance.now();
          let error;
          try {
            if (!step) await page.goto(url);
            else await act(page, line);
            await stable(page, pending);
          } catch (e) {
            error = e.message;
          }
          const ms = Math.ceil(performance.now() - t0);
          total += ms;
          const name = item + "-" + (++step);
          await page.screenshot({path:join(dir, name + ".png"), animations:"disabled"});
          const text = await page.locator("body").ariaSnapshot();
          const copied = await page.evaluate(() => window.copiedText);
          writeFileSync(join(dir, name + ".txt"), text + (copied ? "\nCOPIED\n" + copied : ""));
          log({item, name, action:line, ms, error});
          console.log(name, ms, "ms", error ?? "ready");
          line = await next();
          if (line === "handoff" && item === "Q7" && !handoff) {
            handoff = true;
            log({item, readingMs:total});
            total = 0;
            console.log("handoff ready");
            line = await next();
          }
          if (/^answer .+/.test(line)) {
            log({item, answer:line.slice(7), ms:total, handoff});
            await page.close();
            break;
          }
        }
      }
    });
    assert.equal(fingerprint(candidate), key.build, "candidate changed");
    log({finished:true});
    console.log("AI_ONLY finished", id);
  } finally {
    lines.close();
  }
}
