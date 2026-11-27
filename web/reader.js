import { byId, labelPlatform, safe, timeOrRaw } from "./dom.js";
export async function fetchDetail(ctx, iid, { preferFresh = false } = {}) {
    const projectId = ctx.state.projectId;
    if (projectId == null)
        throw new Error("尚未选择项目，无法读取 Issue 详情");
    const cacheKey = `${projectId}:${iid}`;
    const cached = ctx.detailCache.get(cacheKey);
    if (cached && !preferFresh && cached.syncKey === ctx.syncedAt)
        return cached.detail;
    const response = await ctx.api.issueDetail(projectId, iid, preferFresh);
    ctx.detailCache.set(cacheKey, { detail: response.issue, syncKey: response.syncedAt });
    return response.issue;
}
export async function openReader(ctx, iid) {
    const projectEpoch = ctx.projectEpoch;
    ctx.rememberPosition();
    ctx.state.selected = iid;
    try {
        const detail = await fetchDetail(ctx, iid, { preferFresh: true });
        if (ctx.projectEpoch !== projectEpoch || ctx.state.selected !== iid)
            return;
        ctx.state.reader = {
            id: iid,
            tab: "body",
            trail: [],
            target: iid,
            includeComments: false,
            syncKey: ctx.syncedAt,
            bodySnapshot: detail.description,
            updatePending: false,
        };
        renderReader(ctx);
        const dialog = byId("reader");
        if (!dialog.open)
            dialog.showModal();
        ctx.save();
    }
    catch (error) {
        ctx.reportError(error);
    }
}
export async function followReader(ctx, iid) {
    const reader = ctx.state.reader;
    if (!reader)
        return;
    const scroll = byId("readerScroll");
    const previousScroll = reader.tabScroll
        ? { ...reader.tabScroll }
        : {};
    if (previousScroll[reader.tab] === undefined)
        previousScroll[reader.tab] = scroll.scrollTop;
    reader.trail.push({
        id: reader.id,
        tab: reader.tab,
        top: scroll.scrollTop,
        tabScroll: previousScroll,
        bodySnapshot: reader.bodySnapshot,
        syncKey: reader.syncKey,
        updatePending: reader.updatePending,
    });
    reader.id = iid;
    reader.tab = "body";
    reader.tabScroll = {};
    reader.updatePending = false;
    try {
        const detail = await fetchDetail(ctx, iid, { preferFresh: true });
        if (ctx.state.reader !== reader || reader.id !== iid)
            return;
        reader.syncKey = ctx.syncedAt;
        reader.bodySnapshot = detail.description;
        renderReader(ctx);
        byId("readerScroll").scrollTop = 0;
        ctx.save();
    }
    catch (error) {
        ctx.reportError(error);
    }
}
export async function readerBack(ctx) {
    const reader = ctx.state.reader;
    if (!reader)
        return;
    const prev = reader.trail.pop();
    if (!prev)
        return;
    reader.id = prev.id;
    reader.tab = prev.tab;
    reader.tabScroll = prev.tabScroll ?? { [prev.tab]: prev.top };
    reader.bodySnapshot = prev.bodySnapshot;
    reader.syncKey = prev.syncKey;
    reader.updatePending = prev.updatePending;
    await renderReader(ctx);
    byId("readerScroll").scrollTop = reader.tabScroll?.[reader.tab] ?? prev.top;
    ctx.save();
}
function relationLabel(kind) {
    return ({
        map: "所属 Map",
        child: "子 Issue",
        "blocked-by": "被其阻塞",
        blocks: "阻塞此项",
        relates: "普通关联",
        "native-parent": "原生父 Issue",
        "native-child": "原生子 Issue",
    }[kind] ?? kind);
}
function relationRow(ctx, relation) {
    const div = document.createElement("div");
    div.className = "relation-row";
    const button = document.createElement("button");
    button.className = "quiet";
    const stateText = relation.missing
        ? "（不在当前快照，可能已删除）"
        : relation.state === "closed"
            ? "已关闭"
            : "未关闭";
    button.textContent = `${relationLabel(relation.kind)} #${relation.iid} ${relation.title ?? ""}`;
    if (relation.crossProject) {
        button.textContent = `${relationLabel(relation.kind)} 项目 ${relation.projectId} #${relation.iid} ${relation.title ?? ""}`;
        button.disabled = true;
        if (relation.sourceUrl && /^https?:/.test(relation.sourceUrl)) {
            const link = document.createElement("a");
            link.href = relation.sourceUrl;
            link.textContent = "打开来源项目";
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            div.append(link);
        }
    }
    else if (!relation.missing)
        button.onclick = () => void followReader(ctx, relation.iid);
    else
        button.disabled = true;
    div.append(button);
    const evidence = document.createElement("p");
    evidence.className = "small muted";
    evidence.style.margin = "6px 0 0";
    evidence.textContent = `${relation.evidence}${relation.missing ? "" : ` · ${stateText}${relation.external ? " · 外部依赖（跨 Map）" : ""}`}`;
    div.append(evidence);
    return div;
}
/** prompt 载荷：明确项目身份 + 目标 + 来源 + 同步时间 + 正文 + 直接关系摘要（+可选讨论）。 */
export function promptFor(ctx, targetDetail, withComments) {
    const project = targetDetail.project;
    const host = ctx.backendInfo ? new URL(ctx.backendInfo.source.baseUrl).host : "";
    const lines = [];
    lines.push(`项目：${project ? `${project.name}（${project.path} @ ${host}）` : host}`);
    lines.push(`目标：#${targetDetail.iid} ${targetDetail.title}`);
    lines.push(`来源：${targetDetail.sourceUrl}`);
    lines.push(`同步时间：${ctx.syncedAt ?? "未同步"}`);
    lines.push("");
    lines.push("## 正文");
    lines.push(targetDetail.description ?? "（无正文）");
    lines.push("");
    lines.push("## 直接关系");
    let anyRelation = false;
    for (const relation of targetDetail.relations ?? []) {
        if (relation.crossProject) {
            lines.push(`${relationLabel(relation.kind)}：项目 ${relation.projectId} #${relation.iid} ${relation.title ?? ""} · ${relation.sourceUrl ?? "来源不可用"} · ${relation.evidence}`);
            anyRelation = true;
            continue;
        }
        if (relation.kind === "map") {
            lines.push(`所属Map：#${relation.iid} ${relation.title} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "blocked-by") {
            lines.push(`被以下Issue阻塞：#${relation.iid} ${relation.title ?? "（不在当前快照）"} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "blocks") {
            lines.push(`阻塞以下Issue：#${relation.iid} ${relation.title} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "relates") {
            lines.push(`关联：#${relation.iid} ${relation.title ?? "（不在当前快照）"} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "child") {
            lines.push(`子Issue：#${relation.iid} ${relation.title} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "native-parent") {
            lines.push(`原生父Issue：#${relation.iid} ${relation.title ?? "（不在当前快照）"} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
        else if (relation.kind === "native-child") {
            lines.push(`原生子Issue：#${relation.iid} ${relation.title ?? "（不在当前快照）"} [${relation.state === "closed" ? "已关闭" : "未关闭"}]`);
            anyRelation = true;
        }
    }
    if (!anyRelation)
        lines.push("未记录直接关系");
    lines.push("关系来源：阻塞来自 Issue 正文 Blocked by 或 GitLab 原生阻塞；普通关联来自原生 links（无向，不等于阻塞）。");
    for (const relation of targetDetail.relations ?? [])
        lines.push(`- #${relation.iid} 来源依据：${relation.evidence}`);
    if (withComments) {
        lines.push("");
        lines.push("## 当前Issue讨论");
        if (targetDetail.notes?.length) {
            for (const note of targetDetail.notes) {
                lines.push(`- ${note.author}（${timeOrRaw(note.createdAt)}）：${note.body}`);
            }
        }
        else {
            lines.push("无讨论");
        }
    }
    lines.push("");
    lines.push("说明：由 Graph 本机只读工具生成；closed 不代表验收通过，assigned 不代表正在执行。");
    return lines.join("\n");
}
async function copyText(text, success, textarea) {
    try {
        await navigator.clipboard.writeText(text);
        byId("readerStatus").textContent = success;
    }
    catch {
        byId("readerStatus").textContent =
            "浏览器未允许剪贴板写入，请选中文本后 Ctrl+C";
        if (textarea) {
            textarea.focus();
            textarea.select();
        }
    }
}
export async function renderReader(ctx) {
    const reader = ctx.state.reader;
    if (!reader)
        return;
    const { state } = ctx;
    const projectEpoch = ctx.projectEpoch;
    const renderingId = reader.id;
    const renderingTab = reader.tab;
    const savedScroll = reader.tabScroll?.[reader.tab] ?? 0;
    const current = () => ctx.projectEpoch === projectEpoch &&
        ctx.state.reader === reader &&
        reader.id === renderingId &&
        reader.tab === renderingTab;
    let detail;
    try {
        detail = await fetchDetail(ctx, reader.id);
        if (!current())
            return;
    }
    catch (error) {
        ctx.reportError(error);
        return;
    }
    const project = ctx.projects.find((p) => String(p.id) === String(state.projectId));
    byId("readerTitle").textContent = `#${detail.iid} ${detail.title}`;
    byId("readerMeta").textContent =
        `${project ? project.name : ""} · ${detail.state === "closed" ? "已关闭" : "未关闭"} · ${detail.assignee || "未分配"} · 更新于 ${detail.updatedAt ?? ""}`;
    byId("readerBack").disabled = !reader.trail.length;
    byId("trail").textContent = reader.trail.length
        ? `${reader.trail.map((t) => `#${t.id}`).join(" › ")} › #${reader.id}`
        : `从${state.view === "graph" ? "关系图" : "Issue列表"}打开`;
    const original = byId("gitlabOriginal");
    original.href = detail.sourceUrl;
    original.textContent = `${labelPlatform(ctx.backendInfo)} 原文`;
    const updateNotice = byId("readerUpdate");
    updateNotice.classList.toggle("hidden", !reader.updatePending);
    updateNotice.replaceChildren(document.createTextNode("正文有新版本。当前保留你打开时的内容。 "));
    const viewNew = document.createElement("button");
    viewNew.className = "small";
    viewNew.textContent = "查看新版本";
    viewNew.onclick = async () => {
        const fresh = await fetchDetail(ctx, reader.id, { preferFresh: true });
        if (!current())
            return;
        reader.bodySnapshot = fresh.description;
        reader.syncKey = ctx.syncedAt;
        reader.updatePending = false;
        renderReader(ctx);
        const note = document.createElement("div");
        note.className = "notice";
        note.textContent = `已加载新版本（同步于 ${timeOrRaw(ctx.syncedAt)}）。`;
        byId("readerBody").prepend(note);
        ctx.save();
    };
    updateNotice.append(viewNew);
    document
        .querySelectorAll("[data-reader-tab]")
        .forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.readerTab === reader.tab)));
    const body = byId("readerBody");
    body.replaceChildren();
    if (reader.tab === "body") {
        const heading = document.createElement("h3");
        heading.textContent = "正文";
        body.append(heading);
        const snapshot = reader.bodySnapshot ?? detail.description ?? "";
        for (const block of String(snapshot).split(/\n{2,}/)) {
            const p = document.createElement("p");
            p.innerHTML = safe(block).replaceAll("\n", "<br>");
            body.append(p);
        }
        if (reader.updatePending) {
            const notice = document.createElement("div");
            notice.className = "notice";
            notice.textContent = "外部有新版本，见顶部提示。";
            body.append(notice);
        }
        const source = document.createElement("h3");
        source.textContent = "来源";
        body.append(source);
        const sourceLine = document.createElement("p");
        sourceLine.className = "small muted";
        sourceLine.textContent = `${labelPlatform(ctx.backendInfo)} Issue 正文 · ${detail.sourceUrl} · 同步快照时间 ${ctx.syncedAt ?? "未同步"}`;
        body.append(sourceLine);
    }
    else if (reader.tab === "comments") {
        const heading = document.createElement("h3");
        heading.textContent = `讨论 · ${detail.notes?.length ?? 0}`;
        body.append(heading);
        if (!detail.notes?.length) {
            const empty = document.createElement("p");
            empty.className = "muted";
            empty.textContent = "暂无讨论。";
            body.append(empty);
        }
        for (const note of detail.notes ?? []) {
            const div = document.createElement("div");
            div.className = "relation-row";
            div.innerHTML = `<b>${safe(note.author)}</b> <span class="small muted">${safe(note.createdAt)}</span><p style="margin:8px 0 0">${safe(note.body).replaceAll("\n", "<br>")}</p>`;
            body.append(div);
        }
    }
    else if (reader.tab === "relations") {
        if (!detail.relations?.length) {
            const empty = document.createElement("p");
            empty.textContent = "没有记录归属或直接关系。不自动推断。";
            body.append(empty);
        }
        for (const relation of detail.relations ?? [])
            body.append(relationRow(ctx, relation));
    }
    else {
        const target = await fetchDetail(ctx, reader.target);
        if (!current())
            return;
        const heading = document.createElement("h3");
        heading.textContent = `交接目标：#${target.iid} ${target.title}`;
        body.append(heading);
        const intro = document.createElement("p");
        intro.className = "small muted";
        intro.textContent =
            "默认包含此目标正文、直接关系摘要、原始链接和同步时间。不会因阅读了关联 Issue 而更换目标。";
        body.append(intro);
        if (reader.id !== reader.target) {
            const warning = document.createElement("div");
            warning.className = "notice";
            warning.append(document.createTextNode(`当前正在阅读 #${reader.id}，复制目标仍为 #${reader.target}。 `));
            const retarget = document.createElement("button");
            retarget.className = "small";
            retarget.textContent = `改为当前 Issue #${reader.id}`;
            retarget.onclick = () => {
                reader.target = reader.id;
                renderReader(ctx);
            };
            warning.append(retarget);
            body.append(warning);
        }
        const label = document.createElement("label");
        label.className = "small";
        const checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = reader.includeComments;
        checkbox.setAttribute("aria-label", "附带目标 Issue 的讨论");
        checkbox.onchange = () => {
            reader.includeComments = checkbox.checked;
            renderReader(ctx);
            ctx.save();
        };
        label.append(checkbox, document.createTextNode(" 附带目标 Issue 的讨论"));
        body.append(label);
        const textarea = document.createElement("textarea");
        textarea.className = "prompt-text";
        textarea.readOnly = true;
        textarea.setAttribute("aria-label", "prompt预览");
        textarea.value = promptFor(ctx, target, reader.includeComments);
        body.append(textarea);
        const copyButton = document.createElement("button");
        copyButton.className = "primary";
        copyButton.textContent = "复制 prompt";
        copyButton.onclick = () => void copyText(textarea.value, "prompt 已复制", textarea);
        body.append(copyButton);
    }
    byId("readerStatus").textContent = "";
    byId("readerScroll").scrollTop = savedScroll;
    ctx.save();
}
