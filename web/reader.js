// 统一 Issue 阅读器（ADR-0001 / ADR-0002 / U2 + U5）：
// 1) 右侧浮窗预览（>=1000px 双栏并排连续切换，<1000px 含 760px 半屏顶层模态抽屉，不篡改列表网址）
// 2) GitHub 风格独立完整页（?project=<id>&issue=<iid>，可复制、刷新、后退，窄屏右侧属性自动收进「属性」折叠卡）
// 3) 顶部 Issue 导航（子单 / blocked by / blocks / 关联 + 作用域内标签筛选 + 开启/已关闭/未收录分组 + 多层入栈逐层返回）
// 4) 四维 ResourceState 独立展示 + 四层能力矩阵驱动的 Command 增量写回（离线草稿、冲突差异、unknown 写入屏障）。
import { byId, createTagBadge, errorText, formatResourceStateSummary, labelPlatform, maybeById, renderSafeMarkdown, safe, timeOrRaw, } from "./dom.js";
const WIDE_SPLIT_BREAKPOINT = 1000;
export function defaultNavState(preferredGroup) {
    return {
        group: preferredGroup ?? "children",
        tag: null,
        status: "all",
        collapsed: false,
        rowsScrollTop: 0,
        expandedHeaderBlockedBy: false,
        expandedHeaderBlocks: false,
    };
}
function cloneNavState(nav) {
    return { ...nav };
}
function chooseInitialNavGroup(navigation, preferred) {
    if (preferred) {
        const grp = navigation[preferred];
        if (grp && (grp.total > 0 || grp.unknown.length > 0))
            return preferred;
    }
    if (navigation.children.total > 0)
        return "children";
    if (navigation.blockedBy.total > 0 || navigation.blockedBy.unknown.length > 0)
        return "blockedBy";
    if (navigation.blocks.total > 0)
        return "blocks";
    if (navigation.relates.total > 0)
        return "relates";
    return preferred ?? "children";
}
function makeClientRequestId(prefix) {
    return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
export function isWideSplitViewport() {
    return typeof window !== "undefined" && window.innerWidth >= WIDE_SPLIT_BREAKPOINT;
}
/** 同步 <dialog id="reader"> 的模态/非模态与完整页模式，绝不在 <1000px 半屏阻塞背后焦点恢复，也绝不在 >=1000px 锁死左侧列表。 */
export function syncReaderDialogPresentation(ctx) {
    const dialog = byId("reader");
    const reader = ctx.state.reader;
    if (!reader) {
        document.body.classList.remove("has-preview-split", "mode-fullpage");
        if (dialog.open)
            dialog.close();
        return;
    }
    if (reader.mode === "full") {
        document.body.classList.remove("has-preview-split");
        document.body.classList.add("mode-fullpage");
        // 完整页模式下使用非模态 open 承载文档流主视图，不生成 modal backdrop
        if (dialog.open && dialog.matches(":modal")) {
            dialog.close();
        }
        if (!dialog.open) {
            dialog.show();
        }
        return;
    }
    document.body.classList.remove("mode-fullpage");
    const wide = isWideSplitViewport();
    document.body.classList.toggle("has-preview-split", wide);
    if (wide) {
        if (dialog.open && dialog.matches(":modal")) {
            dialog.close();
        }
        if (!dialog.open) {
            dialog.show();
        }
    }
    else {
        if (dialog.open && !dialog.matches(":modal")) {
            dialog.close();
        }
        if (!dialog.open) {
            dialog.showModal();
        }
    }
}
export async function fetchReaderEnvelope(ctx, iid, options = {}) {
    const projectId = ctx.state.projectId;
    if (projectId == null)
        throw new Error("尚未选择项目");
    const cacheKey = `${projectId}:${iid}`;
    if (!options.refresh) {
        const cached = ctx.readerEnvelopeCache.get(cacheKey);
        if (cached)
            return cached;
    }
    const envelope = await ctx.api.issueReader(projectId, iid, {
        refresh: options.refresh,
    });
    ctx.readerEnvelopeCache.set(cacheKey, envelope);
    return envelope;
}
export async function openReader(ctx, iid, options = {}) {
    if (ctx.state.projectId == null)
        return;
    const targetMode = options.mode ?? "preview";
    const current = ctx.state.reader;
    if (current && options.pushTrail) {
        const scrollEl = maybeById("readerScroll");
        const navRowsEl = maybeById("issueNavRows");
        if (scrollEl)
            current.scrollTop = scrollEl.scrollTop;
        if (navRowsEl)
            current.nav.rowsScrollTop = navRowsEl.scrollTop;
        current.trail.push({
            id: current.id,
            tab: current.tab,
            scrollTop: current.scrollTop,
            nav: cloneNavState(current.nav),
            returnFocusSelector: options.returnFocusSelector ?? null,
            bodySnapshot: current.bodySnapshot,
            syncKey: current.syncKey,
            updatePending: current.updatePending,
        });
        current.id = iid;
        current.mode = targetMode;
        current.scrollTop = 0;
        current.bodySnapshot = null;
        current.syncKey = null;
        current.updatePending = false;
        current.nav = defaultNavState(options.preferredNavGroup ?? null);
    }
    else {
        ctx.rememberPosition();
        ctx.state.selected = iid;
        ctx.state.reader = {
            id: iid,
            mode: targetMode,
            tab: "body",
            trail: [],
            nav: defaultNavState(options.preferredNavGroup ?? null),
            originView: ctx.state.view,
            returnFocusSelector: options.returnFocusSelector ??
                (ctx.state.view === "graph"
                    ? `.star-node[data-iid="${iid}"]`
                    : `.record[data-iid="${iid}"] [data-row-open="${iid}"]`),
            scrollTop: 0,
            target: iid,
            includeComments: false,
            syncKey: null,
            bodySnapshot: null,
            updatePending: false,
            tabScroll: {},
        };
    }
    ctx.save();
    syncReaderDialogPresentation(ctx);
    await renderReader(ctx, { autoSelectInitialGroup: true, preferredGroup: options.preferredNavGroup });
    const scrollEl = maybeById("readerScroll");
    if (scrollEl)
        scrollEl.scrollTop = 0;
}
/** 退出一层阅读栈（点击 ×、点「返回 #上一单」或按 Esc 共用同一语义）：
 * - 若 trail 非空：退回上一层 Issue，精确恢复其展开态、导航分组/标签/滚动条与点击焦点；
 * - 若 trail 为空：关闭预览浮窗，恢复列表或星图的滚动/缩放平移位置与触发按钮焦点。 */
export async function popOrCloseReader(ctx) {
    const reader = ctx.state.reader;
    if (!reader)
        return;
    if (reader.trail.length > 0) {
        const prev = reader.trail.pop();
        reader.id = prev.id;
        reader.tab = prev.tab;
        reader.scrollTop = prev.scrollTop;
        reader.nav = cloneNavState(prev.nav);
        reader.bodySnapshot = prev.bodySnapshot;
        reader.syncKey = prev.syncKey;
        reader.updatePending = prev.updatePending;
        ctx.state.selected = prev.id;
        ctx.save();
        await renderReader(ctx, { autoSelectInitialGroup: false });
        const scrollEl = maybeById("readerScroll");
        if (scrollEl)
            scrollEl.scrollTop = prev.scrollTop;
        const navRowsEl = maybeById("issueNavRows");
        if (navRowsEl)
            navRowsEl.scrollTop = prev.nav.rowsScrollTop;
        if (prev.returnFocusSelector) {
            const focusTarget = document.querySelector(prev.returnFocusSelector);
            focusTarget?.focus({ preventScroll: true });
        }
        return;
    }
    if (reader.mode === "full") {
        returnToWorkspaceFromReader(ctx);
        return;
    }
    const originSelector = reader.returnFocusSelector;
    const originIid = reader.id;
    ctx.state.reader = null;
    ctx.pointerMovedSinceStarLock = false;
    ctx.save();
    syncReaderDialogPresentation(ctx);
    ctx.restoreOriginFocus(originSelector, originIid);
}
/** 从预览或完整页一键回到原一级视图（Billboard / Graph），保留筛选、展开、滚动与焦点。 */
export function returnToWorkspaceFromReader(ctx) {
    const reader = ctx.state.reader;
    const wasFull = reader?.mode === "full";
    const originView = reader?.originView ?? ctx.state.view;
    const originSelector = reader?.returnFocusSelector ?? null;
    const originIid = reader?.trail[0]?.id ?? reader?.id ?? ctx.state.selected;
    ctx.state.reader = null;
    ctx.state.view = originView;
    ctx.pointerMovedSinceStarLock = false;
    if (wasFull && typeof history !== "undefined") {
        const url = new URL(location.href);
        url.searchParams.delete("issue");
        url.searchParams.delete("show");
        if (ctx.state.projectId != null) {
            url.searchParams.set("project", String(ctx.state.projectId));
        }
        if (originView === "graph")
            url.searchParams.set("view", "graph");
        else
            url.searchParams.delete("view");
        history.pushState(JSON.parse(JSON.stringify(ctx.state)), "", `${url.pathname}${url.search}`);
    }
    ctx.save();
    syncReaderDialogPresentation(ctx);
    void ctx.refreshWorkspace().then(() => {
        ctx.restoreOriginFocus(originSelector, originIid);
    });
}
/** 从右侧预览升级为独立完整页面（保留当前 Issue 导航分组、标签与收起态，推入浏览器历史栈支持后退）。 */
export async function upgradePreviewToFullPage(ctx) {
    const reader = ctx.state.reader;
    if (!reader || reader.mode === "full")
        return;
    const scrollEl = maybeById("readerScroll");
    const navRowsEl = maybeById("issueNavRows");
    if (scrollEl)
        reader.scrollTop = scrollEl.scrollTop;
    if (navRowsEl)
        reader.nav.rowsScrollTop = navRowsEl.scrollTop;
    const leavingState = JSON.parse(JSON.stringify(ctx.state));
    if (typeof history !== "undefined") {
        history.replaceState(leavingState, "");
    }
    reader.mode = "full";
    if (typeof history !== "undefined") {
        const url = new URL(location.href);
        if (ctx.state.projectId != null) {
            url.searchParams.set("project", String(ctx.state.projectId));
        }
        url.searchParams.delete("show");
        url.searchParams.set("issue", String(reader.id));
        history.pushState(JSON.parse(JSON.stringify(ctx.state)), "", `${url.pathname}${url.search}`);
    }
    ctx.save();
    syncReaderDialogPresentation(ctx);
    await renderReader(ctx, { autoSelectInitialGroup: false });
}
function renderHeaderRelationPills(ctx, reader, kind, iids, unknowns) {
    if (iids.length === 0 && unknowns.length === 0)
        return null;
    const wrap = document.createElement("div");
    wrap.className = `reader-rel-strip is-${kind}`;
    wrap.dataset.relStrip = kind;
    const label = document.createElement("span");
    label.className = "reader-rel-verb";
    label.textContent = kind === "blockedBy" ? "blocked by" : "blocks";
    wrap.append(label);
    const isExpanded = kind === "blockedBy" ? reader.nav.expandedHeaderBlockedBy : reader.nav.expandedHeaderBlocks;
    const visibleLimit = !isExpanded && iids.length > 3 ? 2 : iids.length;
    const shown = iids.slice(0, visibleLimit);
    for (const peerIid of shown) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.slot = "button";
        btn.className = `rel-iid-pill is-${kind}`;
        const attrName = kind === "blockedBy" ? "data-header-blocker" : "data-header-blocks";
        btn.setAttribute(attrName, String(peerIid));
        btn.textContent = `#${peerIid}`;
        btn.onclick = () => {
            void openReader(ctx, peerIid, {
                mode: reader.mode,
                pushTrail: true,
                preferredNavGroup: kind === "blockedBy" ? "blocks" : "blockedBy",
                returnFocusSelector: `[${attrName}="${peerIid}"]`,
            });
        };
        wrap.append(btn);
    }
    if (!isExpanded && iids.length > visibleLimit) {
        const moreBtn = document.createElement("button");
        moreBtn.type = "button";
        moreBtn.dataset.slot = "button";
        moreBtn.className = "rel-iid-more";
        const expandAttr = kind === "blockedBy" ? "data-expand-header-blocked-by" : "data-expand-header-blocks";
        moreBtn.setAttribute(expandAttr, "true");
        moreBtn.textContent = `+${iids.length - visibleLimit}`;
        moreBtn.onclick = () => {
            if (kind === "blockedBy")
                reader.nav.expandedHeaderBlockedBy = true;
            else
                reader.nav.expandedHeaderBlocks = true;
            ctx.save();
            void renderReader(ctx, { autoSelectInitialGroup: false }).then(() => {
                const firstNewlyRevealed = iids[visibleLimit];
                const attrName = kind === "blockedBy" ? "data-header-blocker" : "data-header-blocks";
                document.querySelector(`[${attrName}="${firstNewlyRevealed}"]`)?.focus();
            });
        };
        wrap.append(moreBtn);
    }
    for (const unk of unknowns) {
        const badge = document.createElement("span");
        badge.className = "rel-iid-unknown";
        badge.dataset.unknownBlocker = String(unk.displayNumber);
        badge.title = unk.evidence;
        badge.textContent = `#${unk.displayNumber}（未收录 / 状态未知）`;
        wrap.append(badge);
    }
    return wrap;
}
function filterGroupPeersByTag(group, tag) {
    if (!tag) {
        return { open: group.open, closed: group.closed, unknown: group.unknown };
    }
    return {
        open: group.open.filter((p) => p.tags.includes(tag)),
        closed: group.closed.filter((p) => p.tags.includes(tag)),
        unknown: [],
    };
}
function buildIssueNavigationSection(ctx, reader, data) {
    const navDto = data.navigation;
    const navState = reader.nav;
    const section = document.createElement("section");
    section.id = "issueNav";
    section.className = "issue-map-nav";
    section.dataset.testid = "issue-navigation";
    // 1. 父项归属与冲突诊断条
    if (navDto.parent || navDto.diagnostics.length > 0) {
        const topMeta = document.createElement("div");
        topMeta.className = "issue-nav-parent-bar";
        if (navDto.parent) {
            const parentLabel = document.createElement("span");
            parentLabel.className = "small muted";
            parentLabel.textContent = "所属父单：";
            const parentBtn = document.createElement("button");
            parentBtn.type = "button";
            parentBtn.dataset.slot = "button";
            parentBtn.className = "issue-nav-parent-btn";
            parentBtn.dataset.navParent = String(navDto.parent.iid);
            parentBtn.textContent = `${navDto.parent.wayfinderKind === "map" ? "◆ " : ""}#${navDto.parent.iid} ${navDto.parent.title}`;
            parentBtn.onclick = () => {
                void openReader(ctx, navDto.parent.iid, {
                    mode: reader.mode,
                    pushTrail: true,
                    preferredNavGroup: "children",
                    returnFocusSelector: `[data-nav-parent="${navDto.parent.iid}"]`,
                });
            };
            topMeta.append(parentLabel, parentBtn);
        }
        for (const diag of navDto.diagnostics) {
            const conflict = document.createElement("div");
            conflict.className = "issue-nav-conflict";
            conflict.dataset.conflictKind = diag.kind;
            const nativeStr = diag.nativeTargets.map((n) => `#${n}`).join(", ") || "∅";
            const bodyStr = diag.bodyTargets.map((n) => `#${n}`).join(", ") || "∅";
            conflict.textContent = `来源冲突（${diag.kind}）：原生 ${nativeStr} vs 正文约定 ${bodyStr} — ${diag.message}`;
            topMeta.append(conflict);
        }
        section.append(topMeta);
    }
    const totalRelations = navDto.children.total +
        navDto.blockedBy.total +
        navDto.blockedBy.unknown.length +
        navDto.blocks.total +
        navDto.relates.total;
    if (totalRelations === 0 && !navDto.parent) {
        const emptyBar = document.createElement("div");
        emptyBar.className = "issue-nav-head is-empty";
        emptyBar.innerHTML = `<span class="small muted">Issue 导航 · 当前单暂无子单或上下游依赖</span>`;
        section.append(emptyBar);
        return section;
    }
    // 2. 顶部关系维度切换 + 收起按钮
    const head = document.createElement("div");
    head.className = "issue-nav-head";
    const groupTabs = document.createElement("div");
    groupTabs.className = "issue-nav-groups";
    groupTabs.setAttribute("role", "tablist");
    groupTabs.setAttribute("aria-label", "Issue 关系维度");
    const groupDefs = [
        { key: "children", label: "子单", dto: navDto.children },
        { key: "blockedBy", label: "blocked by", dto: navDto.blockedBy },
        { key: "blocks", label: "blocks", dto: navDto.blocks },
        { key: "relates", label: "关联", dto: navDto.relates },
    ];
    const activeGroupDto = navDto[navState.group];
    const filteredPeers = filterGroupPeersByTag(activeGroupDto, navState.tag);
    const matchedTotal = filteredPeers.open.length + filteredPeers.closed.length + filteredPeers.unknown.length;
    for (const g of groupDefs) {
        const gTotal = g.dto.total + g.dto.unknown.length;
        const tabBtn = document.createElement("button");
        tabBtn.type = "button";
        tabBtn.dataset.slot = "button";
        tabBtn.dataset.navGroup = g.key;
        const isCurrent = navState.group === g.key;
        tabBtn.setAttribute("role", "tab");
        tabBtn.setAttribute("aria-selected", String(isCurrent));
        tabBtn.className = `issue-nav-group-tab${isCurrent ? " is-active" : ""}`;
        const countText = isCurrent && navState.tag ? `${matchedTotal}/${gTotal}` : `${gTotal}`;
        tabBtn.textContent = `${g.label} ${countText}`;
        tabBtn.disabled = gTotal === 0 && !isCurrent;
        tabBtn.onclick = () => {
            navState.group = g.key;
            // 切换关系维度时，若原选中标签在新维度下不存在则自动复位标签筛选
            if (navState.tag && !(navState.tag in g.dto.tagCounts)) {
                navState.tag = null;
            }
            navState.status = "all";
            navState.rowsScrollTop = 0;
            navState.collapsed = false;
            ctx.save();
            void renderReader(ctx, { autoSelectInitialGroup: false });
        };
        groupTabs.append(tabBtn);
    }
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.dataset.slot = "button";
    toggleBtn.className = "issue-nav-collapse-btn small quiet";
    toggleBtn.dataset.navCollapse = "true";
    toggleBtn.setAttribute("aria-expanded", String(!navState.collapsed));
    toggleBtn.textContent = navState.collapsed ? "展开导航" : "收起导航";
    toggleBtn.onclick = () => {
        navState.collapsed = !navState.collapsed;
        ctx.save();
        void renderReader(ctx, { autoSelectInitialGroup: false });
    };
    head.append(groupTabs, toggleBtn);
    section.append(head);
    if (navState.collapsed) {
        section.classList.add("is-collapsed");
        return section;
    }
    // 3. 当前关系维度作用域内的标签筛选 + 开启 / 已关闭 / 未收录 状态切换栏
    const filterRow = document.createElement("div");
    filterRow.className = "issue-nav-subbar";
    const statusGroup = document.createElement("div");
    statusGroup.className = "issue-nav-status-tabs";
    const statusButtons = [
        { key: "all", label: "全部", count: matchedTotal },
        { key: "open", label: "开启", count: filteredPeers.open.length },
        { key: "closed", label: "已关闭", count: filteredPeers.closed.length },
    ];
    if (filteredPeers.unknown.length > 0) {
        statusButtons.push({
            key: "unknown",
            label: "未收录",
            count: filteredPeers.unknown.length,
        });
    }
    for (const sb of statusButtons) {
        const b = document.createElement("button");
        b.type = "button";
        b.dataset.slot = "button";
        b.dataset.navStatus = sb.key;
        b.className = `issue-nav-status-btn${navState.status === sb.key ? " is-active" : ""}`;
        b.setAttribute("aria-pressed", String(navState.status === sb.key));
        b.textContent = `${sb.label} ${sb.count}`;
        b.onclick = () => {
            navState.status = sb.key;
            navState.rowsScrollTop = 0;
            ctx.save();
            void renderReader(ctx, { autoSelectInitialGroup: false });
        };
        statusGroup.append(b);
    }
    const tagSelect = document.createElement("select");
    tagSelect.dataset.slot = "select";
    tagSelect.dataset.navTagSelect = "true";
    tagSelect.className = "issue-nav-tag-select";
    tagSelect.setAttribute("aria-label", "按标签筛选关联单");
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = `全部标签 (${activeGroupDto.total})`;
    tagSelect.append(allOpt);
    const tagEntries = Object.entries(activeGroupDto.tagCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    for (const [tagName, tagCount] of tagEntries) {
        const opt = document.createElement("option");
        opt.value = tagName;
        opt.textContent = `${tagName} (${tagCount})`;
        if (navState.tag === tagName)
            opt.selected = true;
        tagSelect.append(opt);
    }
    tagSelect.onchange = () => {
        navState.tag = tagSelect.value || null;
        navState.rowsScrollTop = 0;
        ctx.save();
        void renderReader(ctx, { autoSelectInitialGroup: false });
    };
    filterRow.append(statusGroup, tagSelect);
    section.append(filterRow);
    // 4. 分组行列表（Open / Closed / Unknown 分明，单号独立对齐，包含行内可点 blocked by #N）
    const rowsContainer = document.createElement("div");
    rowsContainer.id = "issueNavRows";
    rowsContainer.className = "issue-nav-rows";
    rowsContainer.addEventListener("scroll", () => {
        navState.rowsScrollTop = rowsContainer.scrollTop;
        ctx.save();
    }, { passive: true });
    const renderPeerGroup = (stateKey, title, list) => {
        if (list.length === 0)
            return;
        if (navState.status !== "all" && navState.status !== stateKey)
            return;
        const grpEl = document.createElement("section");
        grpEl.className = "nav-status-group";
        grpEl.dataset.navState = stateKey;
        const h4 = document.createElement("h4");
        h4.textContent = `${title} · ${list.length}`;
        grpEl.append(h4);
        for (const peer of list) {
            const row = document.createElement("div");
            row.className = "issue-nav-branch";
            row.dataset.navRow = String(peer.iid);
            if (peer.depth > 1 && navState.group === "children") {
                row.style.paddingLeft = `${Math.min(36, (peer.depth - 1) * 14)}px`;
            }
            const mainBtn = document.createElement("button");
            mainBtn.type = "button";
            mainBtn.dataset.slot = "button";
            mainBtn.className = "issue-nav-row-btn";
            mainBtn.dataset.navOpen = String(peer.iid);
            mainBtn.innerHTML = `<small>#${safe(peer.iid)}</small><span class="nav-row-copy"><strong>${safe(peer.title)}</strong></span>`;
            mainBtn.onclick = () => {
                navState.rowsScrollTop = rowsContainer.scrollTop;
                void openReader(ctx, peer.iid, {
                    mode: reader.mode,
                    pushTrail: true,
                    returnFocusSelector: `[data-nav-open="${peer.iid}"]`,
                });
            };
            const metaBar = document.createElement("div");
            metaBar.className = "nav-row-tags";
            for (const t of peer.tags) {
                metaBar.append(createTagBadge(t));
            }
            if (peer.openBlockerIids.length > 0) {
                const blkSpan = document.createElement("span");
                blkSpan.className = "nav-inline-blockers";
                const verb = document.createElement("span");
                verb.className = "nav-blocker-verb";
                verb.textContent = "blocked by";
                blkSpan.append(verb);
                for (const bIid of peer.openBlockerIids) {
                    const bBtn = document.createElement("button");
                    bBtn.type = "button";
                    bBtn.dataset.slot = "button";
                    bBtn.className = "rel-iid-pill is-blockedBy is-compact";
                    bBtn.dataset.navBlocker = String(bIid);
                    bBtn.textContent = `#${bIid}`;
                    bBtn.onclick = (ev) => {
                        ev.stopPropagation();
                        navState.rowsScrollTop = rowsContainer.scrollTop;
                        void openReader(ctx, bIid, {
                            mode: reader.mode,
                            pushTrail: true,
                            preferredNavGroup: "blocks",
                            returnFocusSelector: `[data-nav-row="${peer.iid}"] [data-nav-blocker="${bIid}"]`,
                        });
                    };
                    blkSpan.append(bBtn);
                }
                metaBar.append(blkSpan);
            }
            if (peer.unknownBlockerCount > 0) {
                const unkSpan = document.createElement("span");
                unkSpan.className = "wf-blocker-unknown";
                unkSpan.textContent = `blocked by 未收录/状态未知 ×${peer.unknownBlockerCount}`;
                metaBar.append(unkSpan);
            }
            row.append(mainBtn, metaBar);
            grpEl.append(row);
        }
        rowsContainer.append(grpEl);
    };
    renderPeerGroup("open", "开启", filteredPeers.open);
    renderPeerGroup("closed", "已关闭", filteredPeers.closed);
    if (filteredPeers.unknown.length > 0 &&
        (navState.status === "all" || navState.status === "unknown")) {
        const unkGrp = document.createElement("section");
        unkGrp.className = "nav-status-group";
        unkGrp.dataset.navState = "unknown";
        const h4 = document.createElement("h4");
        h4.textContent = `未收录 / 状态未知 · ${filteredPeers.unknown.length}`;
        unkGrp.append(h4);
        for (const unk of filteredPeers.unknown) {
            const item = document.createElement("div");
            item.className = "issue-nav-unknown-row";
            item.textContent = `blocked by ${unk.projectLocator}#${unk.displayNumber}（未收录 / 状态未知 · ${unk.reason}）`;
            unkGrp.append(item);
        }
        rowsContainer.append(unkGrp);
    }
    if (!rowsContainer.children.length) {
        const emptyP = document.createElement("p");
        emptyP.className = "issue-nav-empty small muted";
        emptyP.textContent = "当前筛选分组下没有关联单。";
        rowsContainer.append(emptyP);
    }
    section.append(rowsContainer);
    // 若存在上级父单上下文，提供同组「上一单 / 下一单」连续跳读
    if (reader.trail.length > 0) {
        const parentEntry = reader.trail[reader.trail.length - 1];
        const parentCached = ctx.readerEnvelopeCache.get(`${ctx.state.projectId}:${parentEntry.id}`);
        if (parentCached) {
            const pGroup = parentCached.data.navigation[parentEntry.nav.group];
            const pFiltered = filterGroupPeersByTag(pGroup, parentEntry.nav.tag);
            const candidates = parentEntry.nav.status === "open"
                ? pFiltered.open
                : parentEntry.nav.status === "closed"
                    ? pFiltered.closed
                    : [...pFiltered.open, ...pFiltered.closed];
            const idx = candidates.findIndex((c) => c.iid === reader.id);
            if (idx !== -1 && candidates.length > 1) {
                const stepper = document.createElement("div");
                stepper.className = "nav-siblings";
                const prevPeer = idx > 0 ? candidates[idx - 1] : null;
                const nextPeer = idx < candidates.length - 1 ? candidates[idx + 1] : null;
                const prevBtn = document.createElement("button");
                prevBtn.type = "button";
                prevBtn.dataset.slot = "button";
                prevBtn.dataset.navSibling = "prev";
                prevBtn.disabled = !prevPeer;
                prevBtn.textContent = prevPeer ? `← 上一单 #${prevPeer.iid}` : "← 已是首单";
                if (prevPeer) {
                    prevBtn.onclick = () => {
                        reader.id = prevPeer.iid;
                        reader.target = prevPeer.iid;
                        reader.scrollTop = 0;
                        parentEntry.returnFocusSelector = `[data-nav-open="${prevPeer.iid}"]`;
                        ctx.save();
                        void renderReader(ctx, { autoSelectInitialGroup: true });
                    };
                }
                const posText = document.createElement("span");
                posText.className = "small muted";
                posText.textContent = `同组 ${idx + 1} / ${candidates.length}`;
                const nextBtn = document.createElement("button");
                nextBtn.type = "button";
                nextBtn.dataset.slot = "button";
                nextBtn.dataset.navSibling = "next";
                nextBtn.disabled = !nextPeer;
                nextBtn.textContent = nextPeer ? `下一单 #${nextPeer.iid} →` : "已是末单 →";
                if (nextPeer) {
                    nextBtn.onclick = () => {
                        reader.id = nextPeer.iid;
                        reader.target = nextPeer.iid;
                        reader.scrollTop = 0;
                        parentEntry.returnFocusSelector = `[data-nav-open="${nextPeer.iid}"]`;
                        ctx.save();
                        void renderReader(ctx, { autoSelectInitialGroup: true });
                    };
                }
                stepper.append(prevBtn, posText, nextBtn);
                section.append(stepper);
            }
        }
    }
    queueMicrotask(() => {
        rowsContainer.scrollTop = navState.rowsScrollTop;
    });
    return section;
}
function capabilityBadgeText(decl) {
    switch (decl.status) {
        case "supported":
            return "支持";
        case "unsupported_by_plan":
            return `当前套餐不支持${decl.reason ? `（${decl.reason}）` : ""}`;
        case "unsupported_by_platform":
            return `平台无此能力${decl.reason ? `（${decl.reason}）` : ""}`;
        case "forbidden":
            return `无写权限${decl.reason ? `（${decl.reason}）` : ""}`;
        case "unimplemented":
            return "尚未实现";
        default:
            return "权限待核验";
    }
}
async function buildPromptSection(ctx, reader, currentData) {
    const panel = document.createElement("section");
    panel.className = "reader-prompt-panel";
    panel.dataset.testid = "reader-prompt-panel";
    let targetData = currentData;
    if (reader.target !== currentData.issue.iid && ctx.state.projectId != null) {
        try {
            const env = await fetchReaderEnvelope(ctx, reader.target);
            targetData = env.data;
        }
        catch {
            targetData = currentData;
        }
    }
    const heading = document.createElement("h3");
    heading.textContent = `交接目标：#${targetData.issue.iid} ${targetData.issue.title}`;
    panel.append(heading);
    if (reader.id !== targetData.issue.iid) {
        const notice = document.createElement("div");
        notice.className = "notice wf-alert wf-alert-amber row between";
        const txt = document.createElement("span");
        txt.textContent = `当前浏览 #${reader.id}，但 Agent 交接目标固定为 #${targetData.issue.iid}（浏览上下游不会静默篡改交接目标）。`;
        const retargetBtn = document.createElement("button");
        retargetBtn.type = "button";
        retargetBtn.dataset.slot = "button";
        retargetBtn.className = "small";
        retargetBtn.textContent = `改为当前 Issue #${reader.id}`;
        retargetBtn.onclick = () => {
            reader.target = reader.id;
            ctx.save();
            void renderReader(ctx, { autoSelectInitialGroup: false });
        };
        notice.append(txt, retargetBtn);
        panel.append(notice);
    }
    const optLabel = document.createElement("label");
    optLabel.className = "row small";
    const optCheck = document.createElement("input");
    optCheck.type = "checkbox";
    optCheck.id = "promptIncludeComments";
    optCheck.checked = Boolean(reader.includeComments);
    optCheck.onchange = () => {
        reader.includeComments = optCheck.checked;
        ctx.save();
        void renderReader(ctx, { autoSelectInitialGroup: false });
    };
    optLabel.append(optCheck, document.createTextNode(" 包含当前 Issue 讨论"));
    panel.append(optLabel);
    const proj = ctx.projects.find((p) => String(p.id) === String(ctx.state.projectId)) ?? null;
    const syncWaterline = ctx.syncedAt ?? targetData.subResources.body.lastCheckedAt ?? "未同步";
    const lines = [
        `项目：${proj?.path ?? String(ctx.state.projectId ?? "")}`,
        `目标：#${targetData.issue.iid} ${targetData.issue.title}`,
        `状态：${targetData.issue.status}`,
        `来源：${targetData.issue.webUrl || proj?.webUrl || "快照"}`,
        `同步时间：${syncWaterline}`,
        "",
        "## 正文",
        targetData.issue.body || "（无正文）",
        "",
        "## 直接关系",
    ];
    if (targetData.navigation.parent) {
        lines.push(`所属Map：#${targetData.navigation.parent.iid} ${targetData.navigation.parent.title}`);
    }
    const blockers = [
        ...targetData.navigation.blockedBy.open.map((p) => `#${p.iid}`),
        ...targetData.navigation.blockedBy.closed.map((p) => `#${p.iid} (closed)`),
        ...targetData.navigation.blockedBy.unknown.map((u) => `#${u.displayNumber} (状态未知)`),
    ];
    for (const b of blockers) {
        lines.push(`被以下Issue阻塞：${b}`);
    }
    const downstream = [
        ...targetData.navigation.blocks.open.map((p) => `#${p.iid}`),
        ...targetData.navigation.blocks.closed.map((p) => `#${p.iid} (closed)`),
    ];
    for (const d of downstream) {
        lines.push(`阻塞下游Issue：${d}`);
    }
    lines.push("关系来源：阻塞来自平台原生依赖或正文 Blocked by 声明；普通关联来自原生 links（无向，不等于阻塞）。");
    if (reader.includeComments) {
        lines.push("", "## 当前Issue讨论");
        if (targetData.comments.length === 0) {
            lines.push("（暂无讨论）");
        }
        else {
            for (const c of targetData.comments) {
                lines.push(`- ${c.author || "匿名"} (${c.createdAt}): ${c.body}`);
            }
        }
    }
    const payload = lines.join("\n");
    const textarea = document.createElement("textarea");
    textarea.className = "prompt-text";
    textarea.readOnly = true;
    textarea.rows = 12;
    textarea.value = payload;
    panel.append(textarea);
    const actionRow = document.createElement("div");
    actionRow.className = "row";
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.dataset.slot = "button";
    copyBtn.className = "primary small";
    copyBtn.textContent = "复制 prompt";
    copyBtn.onclick = async () => {
        try {
            await navigator.clipboard.writeText(payload);
            const statusEl = maybeById("readerStatus");
            if (statusEl)
                statusEl.textContent = "prompt 已复制";
        }
        catch (err) {
            ctx.reportError(err);
        }
    };
    actionRow.append(copyBtn);
    panel.append(actionRow);
    return panel;
}
function buildWritebackSection(ctx, data, operations) {
    const wrap = document.createElement("section");
    wrap.className = "reader-writeback";
    wrap.dataset.testid = "reader-writeback";
    const iid = data.issue.iid;
    const issueOps = operations.filter((op) => op.target.kind !== "new-issue" &&
        (op.target.displayNumber === iid || op.target.stableId === String(iid)));
    const barrierOp = issueOps.find((op) => op.blocksTargetWrites || op.remoteOutcome === "unknown");
    const draftOps = issueOps.filter((op) => op.dispatchState === "draft");
    // 1. Unknown 写入屏障提示与核验入口
    if (barrierOp) {
        const barrierBox = document.createElement("div");
        barrierBox.className = "wf-alert wf-alert-danger";
        barrierBox.dataset.testid = "unknown-write-barrier";
        const msg = document.createElement("p");
        msg.innerHTML = `<strong>结果未决（unknown）写入屏障</strong>：操作 <code>${safe(barrierOp.action)}</code>（<code>${safe(barrierOp.operationId)}</code>）因超时或中断结果未知。为防止覆盖远端状态，本单冲突写入已暂停；其他无关 Issue 仍可正常操作。`;
        const verifyBtn = document.createElement("button");
        verifyBtn.type = "button";
        verifyBtn.dataset.slot = "button";
        verifyBtn.className = "primary small";
        verifyBtn.dataset.verifyUnknown = barrierOp.operationId;
        verifyBtn.textContent = "核验远端状态并解除屏障";
        verifyBtn.onclick = async () => {
            if (ctx.state.projectId == null)
                return;
            verifyBtn.disabled = true;
            try {
                await ctx.api.verifyOperation(ctx.state.projectId, barrierOp.operationId);
                ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
                await ctx.refreshWorkspace();
                await renderReader(ctx, { autoSelectInitialGroup: false });
            }
            catch (err) {
                ctx.reportError(err);
            }
            finally {
                verifyBtn.disabled = false;
            }
        };
        barrierBox.append(msg, verifyBtn);
        wrap.append(barrierBox);
    }
    // 2. 已保存离线草稿 / 冲突保留草稿（人工确认提交，恢复在线绝不自动提交）
    if (draftOps.length > 0) {
        const draftsBox = document.createElement("div");
        draftsBox.className = "wf-alert wf-alert-amber";
        draftsBox.dataset.testid = "saved-drafts-panel";
        for (const draft of draftOps) {
            const row = document.createElement("div");
            row.className = "draft-op-row";
            row.dataset.draftOperationId = draft.operationId;
            const errNote = draft.error ? ` · ${draft.error.code}: ${draft.error.message}` : "";
            const txt = document.createElement("span");
            txt.className = "small";
            txt.textContent = `待提交草稿：${draft.action}（${draft.operationId}）${errNote}`;
            const submitBtn = document.createElement("button");
            submitBtn.type = "button";
            submitBtn.dataset.slot = "button";
            submitBtn.className = "primary small";
            submitBtn.dataset.submitDraft = draft.operationId;
            submitBtn.disabled = Boolean(barrierOp);
            submitBtn.textContent = "人工提交草稿";
            submitBtn.onclick = async () => {
                if (ctx.state.projectId == null)
                    return;
                submitBtn.disabled = true;
                try {
                    const res = await ctx.api.submitDraft(ctx.state.projectId, draft.operationId);
                    ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
                    await ctx.refreshWorkspace();
                    await renderReader(ctx, {
                        autoSelectInitialGroup: false,
                        conflictDiffs: res.conflictDiffs,
                    });
                }
                catch (err) {
                    ctx.reportError(err);
                }
                finally {
                    submitBtn.disabled = false;
                }
            };
            row.append(txt, submitBtn);
            draftsBox.append(row);
        }
        wrap.append(draftsBox);
    }
    // 3. 评论输入框（遵循 commentCrud 能力与 unknown 屏障）
    const commentCap = data.capabilities.commentCrud;
    const commentForm = document.createElement("div");
    commentForm.className = "reader-comment-composer";
    const textarea = document.createElement("textarea");
    textarea.id = "newCommentBody";
    textarea.rows = 3;
    textarea.placeholder =
        commentCap.status === "supported"
            ? "撰写新讨论评论（支持离线保存草稿）…"
            : `当前不可发表评论：${capabilityBadgeText(commentCap)}`;
    textarea.disabled = commentCap.status !== "supported" || Boolean(barrierOp);
    const actionsBar = document.createElement("div");
    actionsBar.className = "row between";
    const draftReqId = makeClientRequestId(`comment-${iid}`);
    const saveDraftBtn = document.createElement("button");
    saveDraftBtn.type = "button";
    saveDraftBtn.dataset.slot = "button";
    saveDraftBtn.className = "small";
    saveDraftBtn.dataset.saveCommentDraft = "true";
    saveDraftBtn.disabled = commentCap.status !== "supported" || Boolean(barrierOp);
    saveDraftBtn.textContent = "存为草稿";
    const postCommentBtn = document.createElement("button");
    postCommentBtn.type = "button";
    postCommentBtn.dataset.slot = "button";
    postCommentBtn.className = "primary small";
    postCommentBtn.dataset.submitComment = "true";
    postCommentBtn.disabled = commentCap.status !== "supported" || Boolean(barrierOp);
    postCommentBtn.textContent = "发表评论";
    const dispatchComment = async (saveAsDraftOnly) => {
        if (ctx.state.projectId == null)
            return;
        const bodyText = textarea.value.trim();
        if (!bodyText) {
            byId("readerStatus").textContent = "请先输入评论内容";
            return;
        }
        postCommentBtn.disabled = true;
        saveDraftBtn.disabled = true;
        try {
            await ctx.api.submitCommand(ctx.state.projectId, {
                clientRequestId: saveAsDraftOnly ? `${draftReqId}-draft` : draftReqId,
                action: "create-comment",
                payload: { iid, body: bodyText },
                saveAsDraftOnly,
            });
            textarea.value = "";
            ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
            await ctx.refreshWorkspace();
            await renderReader(ctx, { autoSelectInitialGroup: false });
            byId("readerStatus").textContent = saveAsDraftOnly
                ? "已存为本地草稿（不会自动提交）"
                : "评论已提交";
        }
        catch (err) {
            ctx.reportError(err);
        }
        finally {
            postCommentBtn.disabled = Boolean(barrierOp);
            saveDraftBtn.disabled = Boolean(barrierOp);
        }
    };
    saveDraftBtn.onclick = () => void dispatchComment(true);
    postCommentBtn.onclick = () => void dispatchComment(false);
    const btnPair = document.createElement("div");
    btnPair.className = "row";
    btnPair.append(saveDraftBtn, postCommentBtn);
    const capHint = document.createElement("span");
    capHint.className = "small muted";
    capHint.textContent =
        data.capabilities.nativeBlocking.status === "unsupported_by_plan"
            ? "免费档说明：阻塞与父子写回自动采用正文规范行 + relates_to"
            : `写回能力：${capabilityBadgeText(data.capabilities.editIssue)}`;
    actionsBar.append(capHint, btnPair);
    commentForm.append(textarea, actionsBar);
    wrap.append(commentForm);
    // 4. 折叠式单据编辑/状态切换/关系写回/永久删除工具栏
    const editDetails = document.createElement("details");
    editDetails.className = "reader-manage-details";
    editDetails.dataset.testid = "issue-manage-panel";
    const summary = document.createElement("summary");
    summary.textContent = "编辑单据 / 状态与关系写回";
    editDetails.append(summary);
    const manageGrid = document.createElement("div");
    manageGrid.className = "reader-manage-body";
    const titleInput = document.createElement("input");
    titleInput.type = "text";
    titleInput.dataset.editTitle = "true";
    titleInput.value = data.issue.title;
    titleInput.disabled = Boolean(barrierOp) || data.capabilities.editIssue.status !== "supported";
    const bodyInput = document.createElement("textarea");
    bodyInput.rows = 4;
    bodyInput.dataset.editBody = "true";
    bodyInput.value = data.issue.body;
    bodyInput.disabled = Boolean(barrierOp) || data.capabilities.editIssue.status !== "supported";
    const editReqId = makeClientRequestId(`edit-${iid}`);
    const saveEditBtn = document.createElement("button");
    saveEditBtn.type = "button";
    saveEditBtn.dataset.slot = "button";
    saveEditBtn.className = "primary small";
    saveEditBtn.dataset.submitEditIssue = "true";
    saveEditBtn.disabled = Boolean(barrierOp) || data.capabilities.editIssue.status !== "supported";
    saveEditBtn.textContent = "保存标题与正文";
    saveEditBtn.onclick = async () => {
        if (ctx.state.projectId == null)
            return;
        saveEditBtn.disabled = true;
        try {
            const res = await ctx.api.submitCommand(ctx.state.projectId, {
                clientRequestId: editReqId,
                action: "edit-issue",
                payload: {
                    iid,
                    title: titleInput.value,
                    body: bodyInput.value,
                    expectedTitle: data.issue.title,
                    expectedBody: data.issue.body,
                },
                baseVersion: data.issue.updatedAt,
            });
            ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
            await ctx.refreshWorkspace();
            await renderReader(ctx, {
                autoSelectInitialGroup: false,
                conflictDiffs: res.conflictDiffs,
            });
        }
        catch (err) {
            ctx.reportError(err);
        }
        finally {
            saveEditBtn.disabled = Boolean(barrierOp);
        }
    };
    const toggleStateBtn = document.createElement("button");
    toggleStateBtn.type = "button";
    toggleStateBtn.dataset.slot = "button";
    toggleStateBtn.className = "small";
    toggleStateBtn.dataset.toggleIssueState = "true";
    toggleStateBtn.disabled =
        Boolean(barrierOp) || data.capabilities.closeReopenIssue.status !== "supported";
    const nextAction = data.issue.status === "open" ? "close-issue" : "reopen-issue";
    toggleStateBtn.textContent = data.issue.status === "open" ? "关闭本单" : "重新开启本单";
    toggleStateBtn.onclick = async () => {
        if (ctx.state.projectId == null)
            return;
        toggleStateBtn.disabled = true;
        try {
            await ctx.api.submitCommand(ctx.state.projectId, {
                clientRequestId: makeClientRequestId(`${nextAction}-${iid}`),
                action: nextAction,
                payload: { iid },
            });
            ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
            await ctx.refreshWorkspace();
            await renderReader(ctx, { autoSelectInitialGroup: false });
        }
        catch (err) {
            ctx.reportError(err);
        }
        finally {
            toggleStateBtn.disabled = Boolean(barrierOp);
        }
    };
    const deleteCap = data.capabilities.deleteIssue;
    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.dataset.slot = "button";
    deleteBtn.className = "small danger-outline";
    deleteBtn.dataset.deleteIssue = "true";
    deleteBtn.disabled = Boolean(barrierOp) || deleteCap.status !== "supported";
    deleteBtn.title = capabilityBadgeText(deleteCap);
    let deleteArmed = false;
    deleteBtn.textContent =
        deleteCap.status === "supported"
            ? "永久删除 Issue"
            : `永久删除不可用（${capabilityBadgeText(deleteCap)}）`;
    deleteBtn.onclick = async () => {
        if (ctx.state.projectId == null)
            return;
        if (!deleteArmed) {
            deleteArmed = true;
            deleteBtn.textContent = `确认永久删除 #${iid}（不可恢复）`;
            return;
        }
        deleteBtn.disabled = true;
        try {
            await ctx.api.submitCommand(ctx.state.projectId, {
                clientRequestId: makeClientRequestId(`delete-${iid}`),
                action: "delete-issue",
                payload: { iid, confirmPermanentDelete: true },
            });
            ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${iid}`);
            returnToWorkspaceFromReader(ctx);
        }
        catch (err) {
            ctx.reportError(err);
            deleteBtn.disabled = false;
        }
    };
    const actionRow = document.createElement("div");
    actionRow.className = "row";
    actionRow.append(saveEditBtn, toggleStateBtn, deleteBtn);
    manageGrid.append(titleInput, bodyInput, actionRow);
    editDetails.append(manageGrid);
    wrap.append(editDetails);
    return wrap;
}
export async function renderReader(ctx, options = {}) {
    const reader = ctx.state.reader;
    if (!reader || ctx.state.projectId == null)
        return;
    syncReaderDialogPresentation(ctx);
    const titleEl = byId("readerTitle");
    const metaEl = byId("readerMeta");
    const bodyEl = byId("readerBody");
    const trailEl = byId("trail");
    const backBtn = byId("readerBack");
    const fullPageBtn = byId("readerFullPage");
    const listReturnBtn = byId("readerReturnList");
    const closeBtn = byId("readerClose");
    const prevEntry = reader.trail.length > 0 ? reader.trail[reader.trail.length - 1] : null;
    backBtn.hidden = !prevEntry;
    if (prevEntry) {
        backBtn.textContent = `← 返回 #${prevEntry.id}`;
    }
    trailEl.textContent = reader.trail.length
        ? `${reader.trail.map((t) => `#${t.id}`).join(" › ")} › #${reader.id}`
        : `#${reader.id}`;
    listReturnBtn.textContent = reader.originView === "graph" ? "← 返回星图" : "← Issue 列表";
    fullPageBtn.hidden = reader.mode === "full";
    closeBtn.hidden = reader.mode === "full";
    closeBtn.setAttribute("aria-label", prevEntry ? `关闭当前单并返回 #${prevEntry.id}` : "关闭阅读预览");
    let envelope;
    let operations = ctx.data?.operations ?? [];
    try {
        const [envRes, opsRes] = await Promise.all([
            fetchReaderEnvelope(ctx, reader.id, { refresh: options.forceRefresh }),
            ctx.api
                .operations(ctx.state.projectId)
                .then((r) => r.operations)
                .catch(() => []),
        ]);
        envelope = envRes;
        operations = opsRes;
        if (ctx.data)
            ctx.data.operations = opsRes;
    }
    catch (err) {
        titleEl.textContent = `#${reader.id}`;
        bodyEl.innerHTML = `<div class="wf-alert wf-alert-danger">${safe(errorText(err))}</div>`;
        return;
    }
    if (!ctx.state.reader || ctx.state.reader.id !== reader.id)
        return;
    const data = envelope.data;
    if (options.autoSelectInitialGroup) {
        reader.nav.group = chooseInitialNavGroup(data.navigation, options.preferredGroup ?? reader.nav.group);
        ctx.save();
    }
    titleEl.innerHTML = `<span class="reader-title-text">${safe(data.issue.title)}</span> <span class="reader-title-iid">#${safe(data.issue.iid)}</span>`;
    // 状态行 + 首屏直接可见可点的 blocked by / blocks 单号条
    let preservedFocusSelector = null;
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (activeEl && activeEl.closest("#reader")) {
        for (const attr of [
            "data-header-blocker",
            "data-header-blocks",
            "data-nav-open",
            "data-nav-blocker",
            "data-md-issue",
            "data-reader-tab",
        ]) {
            const val = activeEl.getAttribute(attr);
            if (val) {
                preservedFocusSelector = `#reader [${attr}="${CSS.escape(val)}"]`;
                break;
            }
        }
    }
    metaEl.replaceChildren();
    const statusPill = document.createElement("span");
    statusPill.className = `wf-status-pill is-${data.issue.status}`;
    statusPill.textContent = data.issue.status === "closed" ? "Closed" : "Open";
    metaEl.append(statusPill);
    if (data.issue.workflowStatus) {
        const wfPill = document.createElement("span");
        wfPill.className = "wf-workflow-pill";
        wfPill.dataset.testid = "issue-workflow-pill";
        wfPill.textContent = data.issue.workflowStatus;
        metaEl.append(wfPill);
    }
    const blockedByStrip = renderHeaderRelationPills(ctx, reader, "blockedBy", data.issue.openBlockerIids, data.issue.unknownBlockers);
    if (blockedByStrip)
        metaEl.append(blockedByStrip);
    const blocksStrip = renderHeaderRelationPills(ctx, reader, "blocks", data.issue.openBlockingIids, []);
    if (blocksStrip)
        metaEl.append(blocksStrip);
    const originalLink = byId("gitlabOriginal");
    originalLink.href = data.issue.webUrl || "#";
    originalLink.textContent = `在 ${labelPlatform(ctx.backendInfo)} 打开原页`;
    if (!reader.updatePending && reader.bodySnapshot === null) {
        reader.bodySnapshot = data.issue.body;
    }
    if (!ctx.syncedAt && data.subResources.body.lastCheckedAt) {
        ctx.syncedAt = data.subResources.body.lastCheckedAt;
    }
    if (envelope.refreshHandle !== null ||
        data.subResources.comments.refreshState === "refreshing" ||
        data.subResources.relations.refreshState === "refreshing") {
        const activeProjectId = ctx.state.projectId;
        const activeIssueIid = reader.id;
        setTimeout(() => {
            if (ctx.state.projectId === activeProjectId &&
                ctx.state.reader &&
                ctx.state.reader.id === activeIssueIid) {
                ctx.readerEnvelopeCache.delete(`${activeProjectId}:${activeIssueIid}`);
                void renderReader(ctx, { autoSelectInitialGroup: false });
            }
        }, 160);
    }
    const updateEl = maybeById("readerUpdate");
    if (updateEl) {
        updateEl.replaceChildren();
        if (reader.updatePending) {
            updateEl.classList.remove("hidden");
            const msg = document.createElement("span");
            msg.textContent = "外部有新版本已同步，当前仍保留你正在阅读的版本 ";
            const reloadBtn = document.createElement("button");
            reloadBtn.type = "button";
            reloadBtn.dataset.slot = "button";
            reloadBtn.className = "small primary";
            reloadBtn.textContent = "查看新版本";
            reloadBtn.onclick = () => {
                reader.updatePending = false;
                reader.bodySnapshot = data.issue.body;
                ctx.save();
                void renderReader(ctx, { autoSelectInitialGroup: false, forceRefresh: true });
            };
            updateEl.append(msg, reloadBtn);
        }
        else {
            updateEl.classList.add("hidden");
        }
    }
    const tabsEl = maybeById("readerTabs");
    if (tabsEl) {
        tabsEl.replaceChildren();
        const tabDefs = [
            { key: "body", label: "阅读与导航" },
            { key: "comments", label: `讨论 · ${data.commentsCount}` },
            { key: "prompt", label: "复制 prompt" },
        ];
        for (const def of tabDefs) {
            const tBtn = document.createElement("button");
            tBtn.type = "button";
            tBtn.dataset.slot = "button";
            tBtn.className = "small quiet";
            tBtn.setAttribute("role", "tab");
            tBtn.dataset.readerTab = def.key;
            tBtn.setAttribute("aria-selected", reader.tab === def.key ? "true" : "false");
            tBtn.textContent = def.label;
            tBtn.onclick = () => {
                const tabScroll = (reader.tabScroll ??= {});
                const scrollEl = maybeById("readerScroll");
                if (scrollEl) {
                    tabScroll[reader.tab] = scrollEl.scrollTop;
                }
                const prevWasPrompt = reader.tab === "prompt";
                reader.tab = def.key;
                ctx.save();
                if (def.key === "prompt" || prevWasPrompt) {
                    void renderReader(ctx, { autoSelectInitialGroup: false }).then(() => {
                        const s = maybeById("readerScroll");
                        if (!s)
                            return;
                        if (def.key === "comments") {
                            const cSec = document.querySelector('[data-testid="issue-comments"]');
                            if (cSec)
                                cSec.scrollIntoView({ block: "start" });
                        }
                        else {
                            s.scrollTop = tabScroll[def.key] ?? 0;
                        }
                    });
                }
                else {
                    tabsEl
                        .querySelectorAll("[data-reader-tab]")
                        .forEach((b) => b.setAttribute("aria-selected", b.dataset.readerTab === def.key ? "true" : "false"));
                    if (scrollEl) {
                        if (def.key === "comments") {
                            const cSec = document.querySelector('[data-testid="issue-comments"]');
                            if (cSec)
                                cSec.scrollIntoView({ block: "start" });
                        }
                        else {
                            scrollEl.scrollTop = tabScroll.body ?? 0;
                        }
                    }
                }
            };
            tabsEl.append(tBtn);
        }
    }
    // 主体装配：复制 prompt 视图 或 统一阅读视图（顶部 Issue 导航 + 正文与讨论 + 属性侧栏）
    const scrollContainer = maybeById("readerScroll");
    const preservedScrollTop = scrollContainer?.scrollTop ?? 0;
    const preservedWinScrollY = typeof window !== "undefined" ? window.scrollY : 0;
    if (reader.tab === "prompt") {
        const promptSection = await buildPromptSection(ctx, reader, data);
        bodyEl.replaceChildren(promptSection);
        return;
    }
    bodyEl.replaceChildren();
    if (options.conflictDiffs && options.conflictDiffs.length > 0) {
        const diffAlert = document.createElement("div");
        diffAlert.className = "wf-alert wf-alert-danger";
        diffAlert.dataset.testid = "conflict-diff-view";
        diffAlert.innerHTML =
            `<strong>检测到同字段并发冲突（草稿已安全保留，未覆盖远端）：</strong>` +
                options.conflictDiffs
                    .map((d) => `<div class="conflict-diff-item"><div>字段：<code>${safe(d.field)}</code></div><div>基准：<code>${safe(d.baseValue ?? "∅")}</code></div><div>我的草稿：<code>${safe(d.draftValue ?? "∅")}</code></div><div>远端最新：<code>${safe(d.remoteValue ?? "∅")}</code></div></div>`)
                    .join("");
        bodyEl.append(diffAlert);
    }
    // 四维 ResourceState 紧凑信息条（证明读路径零阻塞返回 + 子资源各自刷新进度）
    const rsStrip = document.createElement("div");
    rsStrip.className = "resource-state-strip";
    rsStrip.dataset.testid = "resource-state-strip";
    const bodyChip = document.createElement("span");
    bodyChip.className = "rs-chip";
    bodyChip.textContent = formatResourceStateSummary("正文", data.subResources.body);
    const relChip = document.createElement("span");
    relChip.className = "rs-chip";
    relChip.textContent = formatResourceStateSummary("关系", data.subResources.relations);
    const cmtChip = document.createElement("span");
    cmtChip.className = "rs-chip";
    cmtChip.textContent = formatResourceStateSummary("讨论", data.subResources.comments);
    rsStrip.append(bodyChip, relChip, cmtChip);
    bodyEl.append(rsStrip);
    // 顶部 Issue 导航（替代单票局部图）
    bodyEl.append(buildIssueNavigationSection(ctx, reader, data));
    // GitHub 风格正文与属性布局（独立完整页在宽屏展示右侧属性栏，<=900px 含 760px 半屏收进「属性」折叠卡）
    const layoutGrid = document.createElement("div");
    layoutGrid.className = "p-issue-layout";
    const mainCol = document.createElement("div");
    mainCol.className = "p-issue-main";
    // 正文卡片（作者栏贴顶 + 14px/21px Markdown 排版 + 原文对照）
    const bodyCard = document.createElement("article");
    bodyCard.className = "p-body-card";
    const authorName = data.issue.owner || "author";
    const avatarChar = authorName.slice(0, 1).toUpperCase();
    const bodyHeader = document.createElement("header");
    bodyHeader.innerHTML = `<span class="p-avatar" aria-hidden="true">${safe(avatarChar)}</span><strong>${safe(authorName)}</strong><span>更新于 ${safe(timeOrRaw(data.issue.updatedAt) || "快照")}</span><span class="p-owner-badge">${safe(labelPlatform(ctx.backendInfo))}</span>`;
    const displayedBody = reader.updatePending && reader.bodySnapshot !== null ? reader.bodySnapshot : data.issue.body;
    const mdCopy = document.createElement("div");
    mdCopy.className = "p-reader-copy";
    mdCopy.innerHTML = renderSafeMarkdown(displayedBody, ctx.knownIids);
    mdCopy.querySelectorAll("[data-md-issue]").forEach((btn) => {
        btn.onclick = () => {
            const targetIid = Number(btn.dataset.mdIssue);
            if (!Number.isSafeInteger(targetIid) || targetIid <= 0)
                return;
            void openReader(ctx, targetIid, {
                mode: reader.mode,
                pushTrail: true,
                returnFocusSelector: `[data-md-issue="${targetIid}"]`,
            });
        };
    });
    const rawDetails = document.createElement("details");
    rawDetails.className = "p-body-source";
    rawDetails.innerHTML = `<summary>查看原始 Markdown 源码</summary><pre class="md-raw">${safe(displayedBody)}</pre>`;
    bodyCard.append(bodyHeader, mdCopy, rawDetails);
    mainCol.append(bodyCard);
    // 讨论区
    const commentsSec = document.createElement("section");
    commentsSec.className = "p-comments-section";
    commentsSec.dataset.testid = "issue-comments";
    const cmtHead = document.createElement("div");
    cmtHead.className = "row between p-comments-head";
    const cmtTitle = document.createElement("h3");
    cmtTitle.textContent = `讨论 · ${data.commentsCount}`;
    const refreshNotesBtn = document.createElement("button");
    refreshNotesBtn.type = "button";
    refreshNotesBtn.dataset.slot = "button";
    refreshNotesBtn.className = "small quiet";
    refreshNotesBtn.dataset.refreshComments = "true";
    refreshNotesBtn.textContent = "刷新讨论";
    refreshNotesBtn.onclick = async () => {
        await renderReader(ctx, { autoSelectInitialGroup: false, forceRefresh: true });
    };
    cmtHead.append(cmtTitle, refreshNotesBtn);
    commentsSec.append(cmtHead);
    if (data.comments.length === 0) {
        const noCmt = document.createElement("p");
        noCmt.className = "small muted";
        noCmt.textContent =
            data.subResources.comments.coverage === "none"
                ? "本地快照尚未采集讨论评论（可点「刷新讨论」异步读取，不阻塞正文阅读）。"
                : "暂无讨论评论。";
        commentsSec.append(noCmt);
    }
    else {
        for (const cmt of data.comments) {
            const cmtCard = document.createElement("article");
            cmtCard.className = "p-comment";
            cmtCard.dataset.commentId = cmt.id;
            const cHead = document.createElement("header");
            const legacyTag = cmt.legacyUnmapped
                ? `<span class="p-owner-badge" title="旧快照未采集远端评论 ID，仅只读展示">legacy-unmapped</span>`
                : "";
            cHead.innerHTML = `<span class="p-avatar" aria-hidden="true">${safe((cmt.author || "?").slice(0, 1).toUpperCase())}</span><strong>${safe(cmt.author || "匿名")}</strong><span>${safe(timeOrRaw(cmt.createdAt))}</span>${legacyTag}`;
            if (!cmt.legacyUnmapped && data.capabilities.commentCrud.status === "supported") {
                const delCmtBtn = document.createElement("button");
                delCmtBtn.type = "button";
                delCmtBtn.dataset.slot = "button";
                delCmtBtn.className = "quiet small";
                delCmtBtn.dataset.deleteComment = cmt.id;
                delCmtBtn.textContent = "删除";
                delCmtBtn.onclick = async () => {
                    if (ctx.state.projectId == null)
                        return;
                    try {
                        await ctx.api.submitCommand(ctx.state.projectId, {
                            clientRequestId: makeClientRequestId(`delcmt-${data.issue.iid}`),
                            action: "delete-comment",
                            payload: { iid: data.issue.iid, commentId: cmt.id },
                        });
                        ctx.readerEnvelopeCache.delete(`${ctx.state.projectId}:${data.issue.iid}`);
                        await renderReader(ctx, { autoSelectInitialGroup: false });
                    }
                    catch (err) {
                        ctx.reportError(err);
                    }
                };
                cHead.append(delCmtBtn);
            }
            const cBody = document.createElement("div");
            cBody.className = "p-reader-copy";
            cBody.innerHTML = renderSafeMarkdown(cmt.body, ctx.knownIids);
            cmtCard.append(cHead, cBody);
            commentsSec.append(cmtCard);
        }
    }
    mainCol.append(commentsSec, buildWritebackSection(ctx, data, operations));
    // 属性侧栏（桌面宽屏右侧单列，窄屏/760px 半屏自动折叠为 <details class="p-meta-disclosure">「属性」）
    const asideDetails = document.createElement("details");
    asideDetails.className = "p-issue-aside p-meta-disclosure";
    asideDetails.dataset.testid = "issue-attributes";
    if (typeof window !== "undefined" && window.innerWidth > 900 && reader.mode === "full") {
        asideDetails.open = true;
    }
    const asideSummary = document.createElement("summary");
    asideSummary.textContent = "属性（负责人 · 标签 · 平台能力）";
    const asideContent = document.createElement("div");
    asideContent.className = "p-aside-sections";
    const ownerSec = document.createElement("section");
    ownerSec.innerHTML = `<h3>负责人</h3><div>${safe(data.issue.owner || "未分配")}</div>`;
    const tagsSec = document.createElement("section");
    const tagsH3 = document.createElement("h3");
    tagsH3.textContent = "标签";
    tagsSec.append(tagsH3);
    if (data.issue.tags.length === 0) {
        const noneSpan = document.createElement("span");
        noneSpan.className = "muted";
        noneSpan.textContent = "无标签";
        tagsSec.append(noneSpan);
    }
    else {
        const tagWrap = document.createElement("div");
        tagWrap.className = "p-aside-tags";
        for (const t of data.issue.tags)
            tagWrap.append(createTagBadge(t));
        tagsSec.append(tagWrap);
    }
    const capSec = document.createElement("section");
    capSec.innerHTML =
        `<h3>平台能力矩阵</h3>` +
            `<div>原生层级：${safe(capabilityBadgeText(data.capabilities.nativeHierarchy))}</div>` +
            `<div>原生阻塞：${safe(capabilityBadgeText(data.capabilities.nativeBlocking))}</div>` +
            `<div>原生工作流：${safe(capabilityBadgeText(data.capabilities.nativeWorkflow))}</div>`;
    asideContent.append(ownerSec, tagsSec, capSec);
    asideDetails.append(asideSummary, asideContent);
    layoutGrid.append(mainCol, asideDetails);
    bodyEl.append(layoutGrid);
    if (!options.autoSelectInitialGroup) {
        if (scrollContainer && preservedScrollTop > 0) {
            scrollContainer.scrollTop = preservedScrollTop;
        }
        if (typeof window !== "undefined" && preservedWinScrollY > 0) {
            window.scrollTo(0, preservedWinScrollY);
        }
        if (preservedFocusSelector) {
            document.querySelector(preservedFocusSelector)?.focus({ preventScroll: true });
        }
    }
}
/** 兼容旧调用签名 */
export function readerBack(ctx) {
    void popOrCloseReader(ctx);
}
