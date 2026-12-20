import { byId, createButton, createTagBadge, maybeById, textSpan } from "./dom.js";
import { PAGE, actionLabels, defaultFilters, flatList, hasAnyNonDefaultFilter, updateFilter } from "./workspace.js";
function* visibleRows(data, state) {
    if (flatList(state)) {
        const ids = data.rowIndex?.flat ?? data.nodes.filter(n => n.isHit).map(n => n.iid);
        for (const iid of ids)
            yield [iid, 0, false, false];
        return;
    }
    const byId = new Map((data.rowIndex?.branches ?? data.nodes).map(node => [node.iid, node]));
    const stack = [data.rootIids.values()];
    while (stack.length) {
        const current = stack[stack.length - 1].next();
        if (current.done) {
            stack.pop();
            continue;
        }
        const node = byId.get(current.value);
        const branch = !!node?.childIids.length;
        const open = branch && isExpanded(state, node, data.hasDeepFilter);
        yield [current.value, stack.length - 1, branch, open];
        if (open)
            stack.push(node.childIids.values());
    }
}
async function mountBillboardRows(root, ctx, data) {
    const { state } = ctx;
    const mounted = new Map();
    const list = document.createElement("div");
    list.className = "billboard-list";
    list.dataset.testid = "billboard-list";
    const previous = createButton("", () => move(-PAGE));
    previous.id = "previousRows";
    const more = createButton("", () => move(PAGE));
    more.id = "loadMoreRows";
    async function move(delta) {
        state.listLimit += delta;
        await draw();
        if (!list.isConnected)
            return;
        const pos = delta > 0 ? PAGE : 0;
        const next = list.children[pos]?.querySelector("[data-row-open]");
        next?.focus({ preventScroll: true });
        next?.scrollIntoView({ block: "center" });
        ctx.rememberPosition();
        ctx.persistHistory();
    }
    async function draw() {
        let count = 0;
        const range = [];
        for (const row of visibleRows(data, state)) {
            if (count < state.listLimit && count >= state.listLimit - PAGE * 2)
                range.push(row);
            count++;
        }
        if (state.listLimit - PAGE >= count && state.listLimit > PAGE) {
            state.listLimit = Math.max(PAGE, Math.ceil(count / PAGE) * PAGE);
            return draw();
        }
        const start = Math.max(0, state.listLimit - PAGE * 2);
        const end = start + range.length;
        const visible = new Set(range.map(([id]) => id));
        let byId = new Map(data.nodes.map(node => [node.iid, node]));
        if (range.some(([iid]) => !byId.has(iid))) {
            list.inert = true;
            previous.disabled = more.disabled = true;
            const nodes = await ctx.loadRange([...visible]);
            if (!list.isConnected || !nodes)
                return;
            data.nodes = nodes;
            byId = new Map(nodes.map(node => [node.iid, node]));
            previous.disabled = more.disabled = list.inert = false;
        }
        for (const [iid, row] of mounted) {
            if (visible.has(iid))
                continue;
            row.element.remove();
            mounted.delete(iid);
        }
        for (const [index, [iid, depth, branch, expanded]] of range.entries()) {
            const old = mounted.get(iid);
            if (old && old.expanded === expanded)
                continue;
            const node = byId.get(iid);
            if (!node)
                continue;
            const element = buildBillboardRow({
                ctx,
                node,
                visualDepth: depth,
                hasChildren: branch,
                expanded,
                data,
                refresh: draw,
            });
            if (old)
                old.element.replaceWith(element);
            else
                list.insertBefore(element, list.children[index] ?? null);
            mounted.set(iid, { element, expanded });
        }
        previous.hidden = !start;
        previous.textContent = `上一批 · 当前 ${start + 1}–${end} / ${count}`;
        more.hidden = end >= count;
        more.textContent = `加载更多 · 当前 ${start + 1}–${end} / ${count}`;
    }
    root.append(previous, list, more);
    await draw();
    return list;
}
export const billboard = {
    render: renderBillboard,
    focusFirst(root) {
        root.querySelector('.record[data-hit="true"] [data-row-open]')?.focus();
    },
    restoreFocus(root, { kind, trigger, iid }) {
        const source = trigger && root.ownerDocument.querySelector(kind === "history"
            ? `[data-history-trigger="${CSS.escape(trigger)}"]`
            : `.record[data-iid="${CSS.escape(trigger)}"] [data-row-blocker="${iid}"]`);
        const target = source || root.querySelector(`[data-row-open="${iid}"]`);
        const details = target?.closest("details");
        if (details)
            details.open = true;
        (target ?? root).focus({ preventScroll: true });
    },
};
function isExpanded(state, node, hasDeepFilter) {
    if (hasDeepFilter) {
        const override = state.filterExpandOverrides[String(node.iid)];
        if (typeof override === "boolean")
            return override;
        return node.autoExpanded || Boolean(state.expanded?.includes(node.iid));
    }
    return Boolean(state.expanded?.includes(node.iid));
}
function showDecision(ctx, action) {
    const { state } = ctx;
    state.query = "";
    state.flat = undefined;
    state.filters = defaultFilters();
    state.filters.action = action;
    if (action === "impact")
        state.filters.sort = "impact";
    if (action === "recent")
        state.filters.state = "all";
    ctx.filtersChanged();
}
function appendHighlight(el, value, needle) {
    const offset = needle ? value.toLowerCase().indexOf(needle.toLowerCase()) : -1;
    if (offset < 0) {
        el.textContent = value;
        return;
    }
    const mark = document.createElement("mark");
    mark.textContent = value.slice(offset, offset + needle.length);
    el.append(value.slice(0, offset), mark, value.slice(offset + needle.length));
}
function goalActivity(ctx, node) {
    const source = node.decision?.activity;
    const cutoff = Date.parse(ctx.checkedAt ?? "");
    const since = Date.parse(source?.updatedAt ?? "");
    const days = Math.floor((cutoff - since) / 86_400_000);
    if (!source || !Number.isFinite(days) || days < 0)
        return null;
    const local = (ms) => new Date(ms).toLocaleString("zh-CN", {
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }) + " 本地";
    return {
        since, cutoff: local(cutoff), source: source.iid,
        label: days ? `${days} 天未更新` : "24 小时内有更新",
        evidence: `目标及已收录后代最近更新于 ${local(since)}（#${source.iid}），截至 ${local(cutoff)}`,
    };
}
function pathButton(ctx, iid, key, text, cls) {
    const button = createButton(text, () => ctx.navigate("graph", iid, key), cls);
    button.dataset.historyTrigger = key;
    return button;
}
function renderOverview(ctx, data) {
    const { state } = ctx;
    ctx.clearListActions();
    const o = data.overview;
    if (!o)
        return;
    const { filters, hasDeepFilter } = data;
    const section = document.createElement("section");
    section.id = "boardSummary";
    section.setAttribute("aria-label", "项目概览");
    if (o.topBlocker && !hasDeepFilter && filters.status === "open" && filters.action === "all") {
        const top = o.topBlocker;
        const lead = pathButton(ctx, top.iid, "overview", "", "board-focus");
        const context = textSpan("优先核对", "focus-kicker");
        if (top.goal) {
            const progress = (data.rowIndex?.goals ?? data.nodes).find(n => n.iid === top.goal)?.decision?.progress;
            context.append(textSpan(`◆ 目标 #${top.goal}`, "focus-goal"));
            if (progress)
                context.append(textSpan(`已收录后代中已关闭 ${progress.closed} / ${progress.total}`, "focus-progress"));
        }
        if (top.uncertain)
            context.append(textSpan("关系待核实", "board-note"));
        const title = textSpan("", "board-focus-title");
        title.append(textSpan(`#${top.iid}`), " ", top.title);
        const refs = (ids, count) => ids.map(id => "#" + id).join("、") + (ids.length < count ? ` 等 ${count} 项` : "");
        const reason = textSpan("", "focus-reason");
        if (top.direct && top.indirect) {
            reason.append(textSpan("直接阻塞 " + refs(top.direct, top.directCount)));
            if (top.indirect.length)
                reason.append(textSpan("间接影响 " + refs(top.indirect, top.count - top.directCount)));
        }
        reason.append(textSpan(`去重后共影响 ${top.count} 项未关闭事项`));
        lead.append(context, title, reason, textSpan("查看路径 →", "focus-go"));
        lead.dataset.overviewLead = "true";
        section.append(lead);
    }
    const drawer = document.createElement("details");
    drawer.className = "project-overview";
    const headline = document.createElement("summary");
    const count = textSpan(`未关闭 ${o.open} / ${data.totalCount}`);
    headline.append(textSpan(`开放目标 ${o.targets}`), count, textSpan(`受阻 ${o.actions.blocked}`, o.actions.blocked ? "board-risk" : ""), textSpan(`阻塞其他事项 ${o.actions.impact}`), textSpan(`待决策 ${o.actions.human}`));
    if (o.actions.uncertain)
        headline.append(textSpan(`待核实 ${o.actions.uncertain}`, "board-note"));
    if (o.actions.cycle)
        headline.append(textSpan(`依赖环 ${o.actions.cycle}`, "board-risk"));
    headline.append(textSpan("项目概览", "overview-toggle"));
    const line = document.createElement("div");
    line.className = "board-overview-line";
    const summary = createButton("恢复项目默认视图", () => showDecision(ctx, "all"), "board-heading");
    line.append(summary);
    drawer.append(headline, textSpan("以下分组可重叠。选择分组会重置当前筛选。", "board-help"));
    const lead = section.querySelector("[data-overview-lead]");
    if (lead)
        drawer.append(lead);
    const windowEnd = o.recentAnchor?.slice(0, 10);
    const help = {
        ready: "未关闭、非目标、没有开放子项及已知阻塞。排除关系不完整、冲突和待人工处理的事项。仅供筛选候选工作。",
        impact: "影响数合并直接和间接影响的未关闭事项。重复路径只计一次，已关闭节点会截断路径。",
        human: "未关闭且带有 ready-for-human 或 wayfinder:grilling 标签的事项。",
        recent: windowEnd ? `截至项目最近一次更新（${windowEnd} UTC）的 7 天内，包含已关闭事项。` : "没有可用的更新时间。",
        blocked: "至少有一项未关闭前置。待核实的关系可能同时存在。",
        cycle: "处在闭合阻塞路径上的未关闭事项。请先核对关系方向。",
        uncertain: "关系冲突、前置未收录或关系尚未完整更新。请查证后再开始。",
    };
    const actionButton = (action) => {
        const active = filters.action === action;
        const btn = createButton(actionLabels[action], () => showDecision(ctx, active ? "all" : action), "board-action");
        btn.dataset.actionFilter = action;
        btn.append(textSpan(String(o.actions[action]), "board-count"));
        btn.setAttribute("aria-pressed", String(active));
        btn.title = `切换项目视图并重置筛选。 ${help[action]}`;
        return btn;
    };
    line.append(actionButton("blocked"));
    if (o.actions.uncertain)
        line.append(actionButton("uncertain"));
    if (o.actions.cycle)
        line.append(actionButton("cycle"));
    drawer.append(line);
    const actions = document.createElement("div");
    actions.className = "board-actions";
    for (const action of ["ready", "impact", "human", "recent"])
        actions.append(actionButton(action));
    drawer.append(actions);
    section.append(drawer);
    if (filters.action !== "all")
        drawer.append(textSpan(help[filters.action], "board-help"));
    if (o.targets && !hasDeepFilter && filters.status === "open") {
        const goals = (data.rowIndex?.goals ?? data.nodes.filter(n => n.wayfinderKind === "map" && n.status === "open"))
            .map(n => ({ node: n, activity: goalActivity(ctx, n) }))
            .sort((a, b) => (a.activity?.since ?? Infinity) - (b.activity?.since ?? Infinity) || a.node.iid - b.node.iid);
        const oldest = goals[0];
        if (oldest?.activity) {
            const panel = document.createElement("details");
            panel.className = "goal-activity";
            const heading = document.createElement("summary");
            heading.append(textSpan("目标动态"), textSpan(`#${oldest.node.iid} ${oldest.node.title}`, "board-focus-title"), textSpan(oldest.activity.label), textSpan(`截至 ${oldest.activity.cutoff}`, "goal-cutoff"));
            heading.title = `按最久未更新排序。 ${oldest.activity.evidence}`;
            panel.append(heading, textSpan("按目标及已收录后代（含已关闭）的最后更新时间排序。每满 24 小时计一天，更新不代表进度。", "board-help"));
            const list = document.createElement("div");
            for (const { node, activity } of goals) {
                const item = createButton("", () => ctx.openReader(node.iid), "goal-item");
                item.append(textSpan(`#${node.iid} ${node.title}`, "board-focus-title"), textSpan(activity?.label ?? "更新时间待核实"));
                if (activity) {
                    item.title = activity.evidence;
                    item.append(textSpan(`最近 #${activity.source} · ${new Date(activity.since).toLocaleDateString("zh-CN")}`, "goal-cutoff"));
                }
                list.append(item);
            }
            panel.append(list);
            drawer.append(panel);
        }
        else {
            drawer.append(textSpan("目标动态 · 更新或同步时间待核实", "board-help"));
        }
    }
    byId("boardIntro").replaceChildren(section);
    const control = document.createElement("div");
    control.className = "board-control";
    const roots = data.rootIids.length;
    const flat = flatList(state);
    const caption = textSpan(flat ? `${data.matchingIids.length} 项` :
        hasDeepFilter ? `${data.matchingIids.length} 个命中 · ${data.visibleIids.length - data.matchingIids.length} 个祖先` :
            `${roots} 个根事项`, "board-caption");
    if (filters.q && !/^#?\d+$|^https?:\/\//i.test(filters.q)) {
        const narrow = filters.scope === "title";
        const scope = createButton(narrow ? "搜索全文" : "只看标题", () => {
            state.filters.scope = narrow ? "all" : "title";
            ctx.filtersChanged();
        }, "board-link");
        control.append(scope);
    }
    if (!flat) {
        const parents = data.rowIndex?.branches ?? data.nodes.filter(n => n.childIids.length > 0);
        const collapsed = parents.some(n => !isExpanded(state, n, hasDeepFilter));
        if (parents.length) {
            const expand = createButton(hasDeepFilter ? "展开命中路径" : collapsed ? "全部展开" : "全部折叠", () => {
                if (hasDeepFilter)
                    state.filterExpandOverrides = {};
                else
                    state.expanded = parents.some(n => !isExpanded(state, n, false)) ? parents.map(n => n.iid) : [];
                ctx.save();
                renderBillboard(ctx, data);
                byId("expandBoard").focus({ preventScroll: true });
            }, "board-link");
            expand.id = "expandBoard";
            expand.hidden = hasDeepFilter && !collapsed;
            control.append(expand);
        }
    }
    const toggle = createButton(flat ? "切换层级" : "平铺", () => {
        state.flat = !flat;
        state.listLimit = PAGE;
        if (state.projectId)
            state.scroll[`${state.projectId}:billboard`] = 0;
        ctx.save();
        ctx.renderSummary();
        renderBillboard(ctx, data);
        byId("toggleFlat").focus({ preventScroll: true });
    }, "board-link");
    toggle.id = "toggleFlat";
    toggle.setAttribute("aria-pressed", String(flat));
    toggle.title = flat ? "恢复树状层级和手动展开位置" : "平铺命中事项并对全部结果排序";
    control.append(toggle);
    const sort = document.createElement("select");
    sort.className = "board-sort";
    sort.setAttribute("aria-label", flat ? "排序" : "同级排序");
    for (const opt of byId("fSort").options)
        sort.add(new Option(opt.text, opt.value));
    sort.value = filters.sort;
    sort.onchange = () => {
        updateFilter(state.filters, "sort", sort.value);
        ctx.filtersChanged();
    };
    control.append(sort);
    byId("boardTools").replaceChildren(control);
    if (!hasAnyNonDefaultFilter(state)) {
        count.append(" · ", caption);
    }
    else if (!flat && !hasDeepFilter) {
        control.prepend(caption);
    }
}
export async function renderBillboard(ctx, data, restore = true) {
    const { state } = ctx;
    const root = ctx.dom.mainContent;
    if (!root)
        return;
    root.replaceChildren();
    renderOverview(ctx, data);
    if (data.nodes.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty";
        const link = /^https?:\/\//i.test(data.filters.q);
        const heading = document.createElement("h2");
        heading.textContent = "没有匹配的事项";
        const hint = document.createElement("p");
        hint.textContent = link
            ? `链接仅匹配当前项目 ${ctx.projectPath}。请核对仓库、编号和状态。`
            : data.filters.status === "all"
                ? "请检查编号或关键词，也可以清除其他筛选条件。"
                : "其他状态中可能有匹配项。查看全部状态会保留关键词和其他条件。";
        empty.append(heading, hint);
        if (link)
            empty.append(createButton("选择项目", ctx.pickProject, "small"));
        if (data.filters.status !== "all")
            empty.append(createButton("查看全部状态", () => {
                state.filters.state = "all";
                ctx.filtersChanged();
            }, "small"));
        if (hasAnyNonDefaultFilter(state))
            empty.append(createButton("清除条件", ctx.clearFilters, "small"));
        root.append(empty);
        return;
    }
    const savedTop = state.scroll[`${state.projectId}:${state.view}`];
    const list = await mountBillboardRows(root, ctx, data);
    if (restore && typeof savedTop === "number" && list.isConnected)
        root.scrollTop = savedTop;
}
function buildBillboardRow(params) {
    const { ctx, node, visualDepth, hasChildren, expanded, data, refresh } = params;
    const { state } = ctx;
    const row = document.createElement("article");
    row.className =
        "record" +
            (state.selected === node.iid ? " selected" : "") +
            (node.isAncestorContext && !node.isHit ? " is-ancestor-context" : "");
    row.dataset.iid = String(node.iid);
    row.dataset.hit = String(node.isHit);
    row.dataset.ancestorContext = String(node.isAncestorContext && !node.isHit);
    row.dataset.depth = String(visualDepth);
    const indent = document.createElement("div");
    indent.className = "record-indent";
    if (visualDepth > 0) {
        indent.style.paddingLeft = `${Math.min(72, visualDepth * 18)}px`;
    }
    if (hasChildren) {
        const expBtn = document.createElement("button");
        expBtn.type = "button";
        expBtn.dataset.slot = "button";
        expBtn.className = "record-expand-btn";
        expBtn.dataset.toggleExpand = String(node.iid);
        expBtn.setAttribute("aria-expanded", String(expanded));
        expBtn.setAttribute("aria-label", `${expanded ? "折叠" : "展开"} #${node.iid} 子项`);
        expBtn.textContent = expanded ? "▾" : "▸";
        expBtn.onclick = (ev) => {
            ev.stopPropagation();
            if (data.hasDeepFilter) {
                state.filterExpandOverrides[String(node.iid)] = !expanded;
            }
            else {
                const manual = new Set(state.expanded ?? []);
                if (expanded)
                    manual.delete(node.iid);
                else
                    manual.add(node.iid);
                state.expanded = [...manual];
            }
            refresh();
            const toggleAll = maybeById("expandBoard");
            if (toggleAll) {
                const collapsed = (data.rowIndex?.branches ?? data.nodes).some(n => n.childIids.length > 0 && !isExpanded(state, n, data.hasDeepFilter));
                toggleAll.hidden = data.hasDeepFilter && !collapsed;
                if (!data.hasDeepFilter)
                    toggleAll.textContent = collapsed ? "全部展开" : "全部折叠";
            }
            ctx.rememberPosition();
            document.querySelector(`[data-toggle-expand="${node.iid}"]`)?.focus({ preventScroll: true });
        };
        indent.append(expBtn);
    }
    else {
        const spacer = document.createElement("span");
        spacer.className = "record-expand-spacer";
        indent.append(spacer);
    }
    const dot = document.createElement("span");
    dot.className = `record-status-dot${node.status === "closed" ? " is-closed" : ""}`;
    dot.title = node.status === "closed" ? "已关闭" : "未关闭";
    dot.setAttribute("aria-label", dot.title);
    dot.setAttribute("role", "img");
    dot.textContent = node.status === "closed" ? "✓" : "○";
    const main = document.createElement("div");
    main.className = "record-main";
    const head = document.createElement("div");
    head.className = "record-head";
    const iidSpan = document.createElement("span");
    iidSpan.className = "record-iid";
    iidSpan.textContent = `#${node.iid}`;
    const titleTextSpan = document.createElement("span");
    titleTextSpan.className = "record-title-copy";
    appendHighlight(titleTextSpan, node.title, node.match?.source === "标题" ? data.filters.q : "");
    const titleBtn = document.createElement("button");
    titleBtn.type = "button";
    titleBtn.dataset.slot = "button";
    titleBtn.className = "record-open-btn title";
    titleBtn.dataset.rowOpen = String(node.iid);
    titleBtn.setAttribute("aria-label", `#${node.iid} ${node.title} · ${dot.title}`);
    titleBtn.append(iidSpan, document.createTextNode(" "), titleTextSpan);
    titleBtn.onclick = (ev) => {
        ev.stopPropagation();
        if (!titleBtn.isConnected || !ctx.isCurrent(data))
            return;
        ctx.openReader(node.iid);
    };
    head.append(titleBtn);
    if (node.isAncestorContext && !node.isHit) {
        const ctxBadge = document.createElement("span");
        ctxBadge.className = "ancestor-pill";
        ctxBadge.textContent = "上下文父项";
        head.append(ctxBadge);
    }
    const meta = document.createElement("div");
    meta.className = "record-meta metadata";
    const statusBadge = document.createElement("span");
    statusBadge.className = `badge wf-status-pill is-${node.status}`;
    statusBadge.textContent = node.status === "closed" ? "已关闭" : "未关闭";
    if (node.status === "closed" || data.filters.status === "all" || !node.isHit)
        meta.append(statusBadge);
    if (node.openBlockerIids.length > 0) {
        const blkGroup = document.createElement("span");
        blkGroup.className = "nav-inline-blockers";
        const verb = document.createElement("span");
        verb.className = "nav-blocker-verb";
        verb.textContent = "受阻于";
        blkGroup.append(verb);
        for (const bIid of node.openBlockerIids) {
            const bBtn = document.createElement("button");
            bBtn.type = "button";
            bBtn.dataset.slot = "button";
            bBtn.className = "rel-iid-pill is-blockedBy";
            bBtn.dataset.rowBlocker = String(bIid);
            bBtn.textContent = `#${bIid}`;
            bBtn.onclick = (ev) => {
                ev.stopPropagation();
                ctx.openReader(bIid, {
                    mode: "preview",
                    preferredNavGroup: "blocks",
                    originTrigger: String(node.iid),
                });
            };
            blkGroup.append(bBtn);
        }
        meta.append(blkGroup);
    }
    for (const unk of node.unknownBlockers) {
        const unkBadge = document.createElement("span");
        unkBadge.className = "rel-iid-unknown";
        unkBadge.title = unk.evidence;
        unkBadge.textContent = `受阻于 #${unk.displayNumber}（未收录 / 状态未知）· ${unk.projectLocator}`;
        meta.append(unkBadge);
    }
    if (node.conflicts.length > 0) {
        const cBadge = document.createElement("span");
        cBadge.className = "rel-iid-unknown";
        cBadge.dataset.rowConflict = String(node.iid);
        cBadge.textContent = `关系冲突 ×${node.conflicts.length}`;
        meta.append(cBadge);
    }
    const d = node.decision;
    for (const id of node.openBlockingIids.slice(0, 4)) {
        meta.append(createButton("阻塞 #" + id, () => ctx.openReader(id, { originTrigger: String(node.iid) }), "board-link"));
    }
    if (node.parentIid)
        meta.append(createButton("父项 #" + node.parentIid, () => ctx.openReader(node.parentIid), "board-link"));
    if (d?.ready)
        meta.append(textSpan("可推进", "board-ready"));
    if (d?.human)
        meta.append(textSpan("待决策", "board-note"));
    if (d?.cycle)
        meta.append(textSpan("依赖环", "board-risk"));
    if (d?.uncertain && !node.conflicts.length && !node.unknownBlockers.length) {
        meta.append(textSpan("关系待核实", "board-note"));
    }
    if (data.hasNativeWorkflow && node.workflowStatus) {
        const wf = document.createElement("span");
        wf.className = "wf-workflow-pill";
        wf.textContent = node.workflowStatus;
        meta.append(wf);
    }
    for (const tag of node.tags) {
        meta.append(createTagBadge(tag));
    }
    if (node.owner || data.filters.owner === "none") {
        meta.append(textSpan(node.owner && node.owner !== "未分配" ? `@${node.owner}` : "未分配", "board-owner"));
    }
    if (data.filters.map === "none")
        meta.append(textSpan("无所属Map", "board-owner"));
    if (node.wayfinderKind === "map" && node.status === "open") {
        const activity = goalActivity(ctx, node);
        if (activity) {
            meta.append(textSpan(activity.label, "board-owner"));
            const link = createButton(`最近 #${activity.source}`, () => ctx.openReader(activity.source), "board-link goal-source");
            link.title = activity.evidence;
            link.setAttribute("aria-label", `${link.textContent}。 ${activity.evidence}`);
            meta.append(link);
        }
        else
            meta.append(textSpan("更新时间待核实", "board-note"));
    }
    if (flatList(state)) {
        if (d?.map)
            meta.append(createButton(`所属目标 #${d.map}`, () => ctx.openReader(d.map), "board-link"));
        if (node.updatedAt)
            meta.append(textSpan(`${node.wayfinderKind === "map" ? "目标本身" : ""}更新于 ${node.updatedAt.slice(0, 10)}`, "board-owner"));
    }
    main.append(head);
    if (meta.childElementCount)
        main.append(meta);
    if (node.match && !["标题", "编号"].includes(node.match.source)) {
        const excerpt = textSpan("", "board-excerpt");
        const detail = textSpan("");
        appendHighlight(detail, node.match.excerpt, data.filters.q);
        excerpt.append(textSpan(`${node.match.source}命中`), detail);
        main.append(excerpt);
    }
    const progress = d?.progress;
    if (progress) {
        const stats = document.createElement("div");
        stats.className = "board-progress";
        const bar = document.createElement("progress");
        bar.max = progress.total;
        bar.value = progress.closed;
        bar.setAttribute("aria-label", `#${node.iid} 后代中已关闭比例`);
        stats.append(bar, textSpan(`${progress.closed} / ${progress.total} 已关闭`));
        if (progress.blocked)
            stats.append(textSpan(`${progress.blocked} 受阻`, "board-risk"));
        if (progress.ready)
            stats.append(textSpan(`${progress.ready} 可推进`, "board-ready"));
        const top = d?.topBlocker;
        if (top) {
            const jump = pathButton(ctx, top.iid, `blocker-${node.iid}`, `主要阻塞 #${top.iid}`, "board-link");
            jump.title = `${top.title} · 影响 ${top.count} 项`;
            stats.append(jump);
        }
        main.append(stats);
    }
    const locate = pathButton(ctx, node.iid, `locate-${node.iid}`, d?.impact ? `影响 ${d.impact} 项 →` : "查看路径", "board-locate");
    locate.dataset.locate = String(node.iid);
    locate.setAttribute("aria-label", `在星图中定位 #${node.iid}`);
    locate.title = `在星图中查看 #${node.iid} 的归属和依赖路径`;
    row.append(indent, dot, main, locate);
    row.onclick = (ev) => {
        if (!row.isConnected || !ctx.isCurrent(data))
            return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (target?.closest("button, a, input, select, summary"))
            return;
        ctx.openReader(node.iid);
    };
    return row;
}
