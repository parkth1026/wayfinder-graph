// hub 连接首屏逻辑：连接列表 / 启动并进入（异步先进入）/ 添加连接（本地凭据检测，零上游）。
"use strict";

const els = {
  hubVersion: document.getElementById("hubVersion"),
  hubUrl: document.getElementById("hubUrl"),
  offlineBanner: document.getElementById("offlineBanner"),
  emptyState: document.getElementById("emptyState"),
  listHint: document.getElementById("listHint"),
  cards: document.getElementById("cards"),
  originInput: document.getElementById("originInput"),
  detectBtn: document.getElementById("detectBtn"),
  detectResult: document.getElementById("detectResult"),
  startingCard: document.getElementById("startingCard"),
  startingTitle: document.getElementById("startingTitle"),
  startingUrl: document.getElementById("startingUrl"),
  targetBanner: document.getElementById("targetBanner"),
  targetHost: document.getElementById("targetHost"),
  targetRef: document.getElementById("targetRef"),
  targetNote: document.getElementById("targetNote"),
  clearTarget: document.getElementById("clearTarget"),
  pickHeading: document.getElementById("pickHeading"),
  otherConnections: document.getElementById("otherConnections"),
  otherSummary: document.getElementById("otherSummary"),
  otherCards: document.getElementById("otherCards"),
  addTitle: document.getElementById("addTitle"),
};

// 待打开目标（wayfinder open 交出的根页参数）：只代表目标，不授权写入或外部跳转。
// 只要出现 openHost 就抑制 autoEnter；非法值停止并解释。
const SEGMENT = /^[A-Za-z0-9_.~-]+$/;
function parseTarget(search) {
  const q = new URLSearchParams(search);
  if (!q.has("openHost")) return null;
  const host = (q.get("openHost") ?? "").trim().toLowerCase();
  const project = (q.get("openProject") ?? "").trim();
  const issueRaw = q.get("openIssue");
  const view = q.get("openView") ?? "graph";
  const add = q.get("add") === "1";
  const base = { host, project, issue: null, view, add, invalid: null };
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[1-9]\d{0,4})?$/.test(host)) return { ...base, invalid: "实例域名无效。" };
  const parts = project.split("/");
  if (parts.length < 2 || parts.some((p) => !p || p === "." || p === ".." || !SEGMENT.test(p)))
    return { ...base, invalid: "项目路径无效。" };
  if (view !== "graph" && view !== "billboard") return { ...base, invalid: "视图参数无效。" };
  let issue = null;
  if (issueRaw != null) {
    if (!/^[1-9]\d{0,9}$/.test(issueRaw) || Number(issueRaw) > 2147483647) return { ...base, invalid: "事项编号无效。" };
    issue = Number(issueRaw);
  }
  return { ...base, issue };
}
let target = parseTarget(location.search);
let generation = 0;
let pendingButton = null;
const targetSuppressedAutoEnter = target != null;

function targetRef(t) {
  return t.project + (t.issue != null ? " #" + t.issue : "");
}

/** 连接内深链：项目用路径，由该连接在本身份下映射为数字 ID（未收录则确认加入）。 */
function targetQuery(t) {
  return "?" + new URLSearchParams({ project: t.project, view: t.view, ...(t.issue != null ? { issue: String(t.issue) } : {}) });
}

function targetOrigin(host) {
  return (/^(127\.0\.0\.1|localhost)(:|$)/.test(host) ? "http://" : "https://") + host;
}

function cardMatchesTarget(card) {
  return target && !target.invalid && !card.directOnly && String(card.host).toLowerCase() === target.host;
}

function recordedIn(card) {
  return (card.localProjects ?? []).find((p) => String(p.path).toLowerCase() === target.project.toLowerCase()) ?? null;
}

function renderTarget() {
  els.targetBanner.classList.toggle("hidden", !target);
  if (!target) return;
  els.targetBanner.classList.toggle("invalid", Boolean(target.invalid));
  els.targetHost.textContent = "待打开目标 · " + (target.host || "未知实例");
  els.targetRef.textContent = target.invalid ? "无法打开" : targetRef(target);
  els.targetNote.classList.toggle("hidden", !target.invalid);
  els.targetNote.textContent = target.invalid ? target.invalid + "未自动进入任何连接。请清除目标后重新发起。" : "";
}

function setPendingButton(button) {
  if (pendingButton) pendingButton.disabled = false;
  pendingButton = button;
  if (button) button.disabled = true;
}

function beginOperation(button = null) {
  generation++;
  setPendingButton(button);
  els.startingCard.classList.add("hidden");
  if (button?.dataset.act !== "register") {
    els.detectResult.classList.add("hidden");
    els.detectResult.replaceChildren();
  }
  return generation;
}

function clearTarget() {
  beginOperation();
  els.originInput.value = "";
  target = null;
  history.replaceState(null, "", location.pathname);
  els.addTitle.textContent = "添加连接";
  els.detectBtn.textContent = "检测并添加";
  els.cards.replaceChildren();
  els.pickHeading.classList.add("hidden");
  els.otherConnections.classList.add("hidden");
  renderTarget();
  void refresh();
}

function esc(value) {
  return String(value ?? "").replace(
    /[&<>"']/g,
    (ch) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[ch],
  );
}

async function call(path, init) {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body = await response.json().catch(() => null);
  if (!response.ok)
    throw Object.assign(new Error(body?.error?.message ?? response.statusText), {
      status: response.status,
      code: body?.error?.code ?? "HTTP_" + response.status,
      action: body?.error?.action ?? null,
    });
  return body;
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function statusLine(card) {
  const parts = [card.platform === "github" ? "GitHub" : "GitLab"];
  if (card.starting) parts.push("启动中…");
  else if (card.running) parts.push("运行中");
  else parts.push("未运行");
  if (card.lastUsed) parts.push("上次使用");
  if (card.credentialAccount && card.credentialAccount !== card.identityUsername)
    parts.push("凭据槽 " + card.credentialAccount);
  if (card.credentialVerifiedAt && !card.running)
    parts.push("上次验证 " + fmtDate(card.credentialVerifiedAt));
  if (card.directOnly) parts.push("直连模式（非 hub 启动）");
  if (card.productVersion) parts.push("v" + card.productVersion);
  return parts.join(" · ");
}

function directAction(card) {
  if (!card.running) return '<span class="small">直连后端未运行，请先从本机启动。</span>';
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/$/.exec(card.entry)?.[1];
  if (!port || Number(port) > 65535)
    return '<span class="small">直连地址不可用，请核对本机后端并刷新。</span>';
  return `<button class="act small" data-act="direct" data-id="${esc(card.connectionId)}" data-entry="${esc(card.entry)}">直连打开 ↗</button>`;
}

function pickCardHtml(card) {
  const name = card.identityUsername || card.identityId;
  const recorded = recordedIn(card);
  const label = "用 @" + name + " 打开 " + (target.issue != null ? "#" + target.issue : "星图");
  return `<div class="card" data-card="${esc(card.connectionId)}">
    <div class="grow">
      <strong>@${esc(name)}</strong>
      <p>${esc(statusLine(card))} · <span class="${recorded ? "recorded" : ""}">${recorded ? "已收录" : "未收录"}</span></p>
    </div>
    <div class="actions"><button class="act small primary" data-act="pick" data-id="${esc(card.connectionId)}">${esc(label)}</button></div>
  </div>`;
}

function cardHtml(card) {
  const current = card.lastUsed && card.running;
  const actions = card.directOnly
    ? directAction(card)
    : `${
        card.running
          ? `<button class="act small ${current ? "" : "primary"}" data-act="enter" data-id="${esc(card.connectionId)}">进入</button>`
          : `<button class="act small primary" data-act="start" data-id="${esc(card.connectionId)}">启动并进入</button>`
      }
       <button class="act small" data-act="window" data-id="${esc(card.connectionId)}">新窗口打开</button>`;
  return `<div class="card ${current ? "selected" : ""}" data-card="${esc(card.connectionId)}">
    <div class="grow">
      <strong>${esc(card.identityUsername || card.identityId)} @ ${esc(card.host)}</strong>
      <p>${esc(statusLine(card))}</p>
      <div data-notifications></div>
    </div>
    ${current ? '<span class="badge green">使用中</span>' : ""}
    <div class="actions">${actions}</div>
  </div>`;
}

function renderConnections(data) {
  els.offlineBanner.classList.add("hidden");
  els.hubVersion.textContent = "v" + data.hubVersion;
  els.hubUrl.textContent = location.origin + "/";
  const all = data.connections ?? [];
  const picking = Boolean(target && !target.invalid);
  const cards = picking ? all.filter(cardMatchesTarget) : all;
  const others = picking ? all.filter((card) => !cardMatchesTarget(card)) : [];
  els.emptyState.classList.toggle("hidden", cards.length > 0);
  els.listHint.classList.toggle("hidden", cards.length === 0);
  els.pickHeading.classList.toggle("hidden", !picking || cards.length === 0);
  els.cards.innerHTML = picking ? cards.map(pickCardHtml).join("") : cards.map(cardHtml).join("");
  els.otherConnections.classList.toggle("hidden", others.length === 0);
  els.otherSummary.textContent = "其他实例连接 · " + others.length;
  els.otherCards.innerHTML = others
    .map(
      (card) =>
        `<div class="card"><div class="grow"><strong>${esc(card.host)} · @${esc(card.identityUsername || card.identityId)}</strong><p>${esc(card.directOnly ? "直连模式，不参与打开。" : "域名不匹配，不参与打开。")}</p></div></div>`,
    )
    .join("");
  if (picking) {
    if (pendingButton?.dataset.act === "pick") {
      const id = CSS.escape(pendingButton.dataset.id);
      const replacement = els.cards.querySelector(`[data-act="pick"][data-id="${id}"]`);
      if (replacement) setPendingButton(replacement);
    }
    els.addTitle.textContent = cards.length === 0 ? "添加第一个连接" : "添加连接";
    return;
  }
  for (const node of els.cards.querySelectorAll("[data-card]")) {
    const id = node.dataset.card;
    const card = cards.find(item => item.connectionId === id);
    if (!card?.running || card.directOnly || card.starting) continue;
    const base = "/c/" + encodeURIComponent(id) + "/";
    void call(base + "api/notifications").then(summary => {
      if (!node.isConnected || !summary.totalRelevantIssues) return;
      const list = node.querySelector("[data-notifications]");
      list.textContent = "与你有关的变化 · " + summary.totalRelevantIssues + " 项";
      for (const item of summary.items.slice(0, 3)) {
        const link = document.createElement("a");
        link.href = base + "?" + new URLSearchParams({ project: item.projectKey, issue: item.issueIid });
        link.textContent = item.projectKey + " #" + item.issueIid + " " + item.issueTitle;
        list.append(document.createElement("br"), link);
      }
    }).catch(() => {});
  }
}

async function refresh() {
  const current = generation;
  try {
    const data = await call("/api/hub/connections");
    if (current !== generation) return;
    renderConnections(data);
    return data;
  } catch {
    if (current !== generation) return;
    els.offlineBanner.classList.remove("hidden");
  }
}

function showStarting() {
  els.startingCard.classList.remove("hidden");
  els.startingTitle.textContent = "正在进入连接…";
  els.startingUrl.textContent = location.host;
}

function checkedEntry(result, connectionId) {
  if (!result?.entry || result.status === "error")
    throw new Error("连接尚未启动，请核对本机凭据后重试。");
  if (!connectionId || result.connectionId !== connectionId || result.entry !== `/c/${encodeURIComponent(connectionId)}/`)
    throw new Error("连接地址不匹配，请刷新后重试。");
  return result.entry;
}

async function startAndEnter(connectionId, query = "", button = null) {
  const current = beginOperation(button);
  showStarting();
  try {
    const result = await call("/api/hub/connections/start", {
      method: "POST",
      body: JSON.stringify({ connectionId }),
    });
    if (current !== generation) return;
    // 异步先进入（A-3）：立即跳转 entry；就绪/认证状态由 /c/{id}/ 转场壳页面内回填。
    location.href = checkedEntry(result, connectionId) + query;
  } catch (error) {
    if (current !== generation) return;
    setPendingButton(null);
    els.startingCard.classList.add("hidden");
    alert(
      `无法进入连接：${error.message}${error.action?.label ? `\n建议：${error.action.label}` : ""}`,
    );
    await refresh();
  }
}

async function detect() {
  const current = beginOperation();
  const origin = els.originInput.value.trim();
  els.detectResult.classList.remove("hidden");
  els.detectResult.innerHTML = '<p class="small muted">检测本机凭据中（不访问网络）…</p>';
  try {
    const result = await call("/api/hub/connections/detect", {
      method: "POST",
      body: JSON.stringify({ origin }),
    });
    if (current !== generation) return;
    if (result.next === "start") {
      els.detectResult.innerHTML = `<div class="guide">
        <strong>${esc(new URL(origin).host)}</strong>
        <p class="small">找到 ${result.slots.length} 个本机凭据槽：</p>
        ${result.slots
          .map(
            (slot, i) => `
          <p class="small"><code>${esc(slot.sourceKind)}</code> 账号槽「${esc(slot.account || "默认")}」 · 缓存验证：${esc(slot.verifiedFromCache)}</p>
          <button class="act small primary" data-act="register" data-origin="${esc(origin)}" data-slot="${esc(slot.slotTarget)}">添加此连接并启动</button>
        `,
          )
          .join("")}
      </div>`;
    } else if (result.next === "login") {
      els.detectResult.innerHTML = `<div class="guide">
        <strong>${esc(new URL(origin).host)}</strong>
        <p>未找到该实例的凭据。请在任意终端运行：</p>
        <p><code>${esc(result.loginHint?.command ?? "")}</code></p>
        <p class="small muted">hub 不会替你登录，也不在浏览器里输入 token。</p>
        <button class="act primary" data-act="redetect">我已登录，重新检测</button>
      </div>`;
    } else if (result.next === "unsupported") {
      els.detectResult.innerHTML = `<div class="guide">
        <strong>${esc(new URL(origin).host)}</strong>
        <p>${esc(result.note ?? "")}</p>
      </div>`;
    }
  } catch (error) {
    if (current !== generation) return;
    els.detectResult.innerHTML = `<div class="guide"><p>检测失败：${esc(error.message)}</p></div>`;
  }
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-act]");
  if (!button) return;
  const act = button.dataset.act;
  const id = button.dataset.id;
  if (act === "start" || act === "enter") void startAndEnter(id);
  else if (act === "pick") {
    // 显式选择：固定本次目标，只进入所选连接；不改变上次使用记录以外的任何状态。
    if (!target || target.invalid) return;
    void startAndEnter(id, targetQuery(target), button);
  }
  else if (act === "window") window.open(`/c/${encodeURIComponent(id)}/`, "_blank");
  else if (act === "direct") {
    window.open(button.dataset.entry, "_blank", "noopener,noreferrer");
  } else if (act === "register") {
    void (async () => {
      const current = beginOperation(button);
      showStarting();
      els.startingTitle.textContent = "登记并启动中…";
      try {
        const result = await call("/api/hub/connections", {
          method: "POST",
          body: JSON.stringify({ origin: button.dataset.origin, slotTarget: button.dataset.slot }),
        });
        if (current !== generation) return;
        const entry = checkedEntry(result, result?.connectionId);
        showStarting();
        // 首次登记后继续打开原目标：只有同一实例域名的登记才承接目标。
        const sameHost = target && !target.invalid && new URL(button.dataset.origin).host.toLowerCase() === target.host;
        location.href = entry + (sameHost ? targetQuery(target) : "");
      } catch (error) {
        if (current !== generation) return;
        els.startingCard.classList.add("hidden");
        setPendingButton(null);
        alert(
          `添加失败：${error.message}${error.action?.label ? `\n建议：${error.action.label}` : ""}`,
        );
      }
    })();
  } else if (act === "redetect") void detect();
});

document.getElementById("githubOrigin").addEventListener("click", () => {
  els.originInput.value = "https://github.com";
  els.detectBtn.focus();
});
els.detectBtn.addEventListener("click", () => void detect());
els.clearTarget.addEventListener("click", clearTarget);
els.originInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void detect();
});

// autoEnter（A2/A3）：上次连接（或唯一已验证候选）自动直入；sessionStorage 防返回循环。
(async () => {
  const data = await refresh();
  try {
    const auto = data?.connections?.find((c) => c.autoEnter && !c.directOnly);
    if (generation === 0 && auto && !targetSuppressedAutoEnter && !sessionStorage.getItem("hub-autoentered")) {
      sessionStorage.setItem("hub-autoentered", "1");
      await startAndEnter(auto.connectionId);
    }
  } catch {}
  setInterval(() => void refresh(), 4000);
})();

renderTarget();
if (target && !target.invalid) {
  // 预填目标实例（HTTPS），聚焦检测；登记仍需用户在检测结果中明确选择。
  els.originInput.value = targetOrigin(target.host);
  els.detectBtn.textContent = "检测账号";
  els.detectBtn.focus();
} else if (new URLSearchParams(location.search).get("add") === "1") {
  els.originInput.focus();
}
