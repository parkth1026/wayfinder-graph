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
};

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
  const cards = data.connections ?? [];
  els.emptyState.classList.toggle("hidden", cards.length > 0);
  els.listHint.classList.toggle("hidden", cards.length === 0);
  els.cards.innerHTML = cards.map(cardHtml).join("");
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
  try {
    const data = await call("/api/hub/connections");
    renderConnections(data);
    return data;
  } catch {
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

async function startAndEnter(connectionId) {
  showStarting();
  try {
    const result = await call("/api/hub/connections/start", {
      method: "POST",
      body: JSON.stringify({ connectionId }),
    });
    // 异步先进入（A-3）：立即跳转 entry；就绪/认证状态由 /c/{id}/ 转场壳页面内回填。
    location.href = checkedEntry(result, connectionId);
  } catch (error) {
    els.startingCard.classList.add("hidden");
    alert(
      `无法进入连接：${error.message}${error.action?.label ? `\n建议：${error.action.label}` : ""}`,
    );
    await refresh();
  }
}

async function detect() {
  const origin = els.originInput.value.trim();
  els.detectResult.classList.remove("hidden");
  els.detectResult.innerHTML = '<p class="small muted">检测本机凭据中（不访问网络）…</p>';
  try {
    const result = await call("/api/hub/connections/detect", {
      method: "POST",
      body: JSON.stringify({ origin }),
    });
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
    els.detectResult.innerHTML = `<div class="guide"><p>检测失败：${esc(error.message)}</p></div>`;
  }
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("button[data-act]");
  if (!button) return;
  const act = button.dataset.act;
  const id = button.dataset.id;
  if (act === "start" || act === "enter") void startAndEnter(id);
  else if (act === "window") window.open(`/c/${encodeURIComponent(id)}/`, "_blank");
  else if (act === "direct") {
    window.open(button.dataset.entry, "_blank", "noopener,noreferrer");
  } else if (act === "register") {
    void (async () => {
      button.disabled = true;
      button.textContent = "登记并启动中…";
      try {
        const result = await call("/api/hub/connections", {
          method: "POST",
          body: JSON.stringify({ origin: button.dataset.origin, slotTarget: button.dataset.slot }),
        });
        const entry = checkedEntry(result, result?.connectionId);
        showStarting();
        location.href = entry;
      } catch (error) {
        button.disabled = false;
        button.textContent = "添加此连接并启动";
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
els.originInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") void detect();
});

// autoEnter（A2/A3）：上次连接（或唯一已验证候选）自动直入；sessionStorage 防返回循环。
(async () => {
  const data = await refresh();
  try {
    const auto = data?.connections?.find((c) => c.autoEnter && !c.directOnly);
    if (auto && !sessionStorage.getItem("hub-autoentered")) {
      sessionStorage.setItem("hub-autoentered", "1");
      await startAndEnter(auto.connectionId);
    }
  } catch {}
  setInterval(() => void refresh(), 4000);
})();

if (new URLSearchParams(location.search).get("add") === "1") {
  els.originInput.focus();
}
