# Layout and verification investigation

- Date: 2026-09-08; checkout: G:/GIT/AI_WorkFlow/aes-agent-manual; branch: aes-agent-manual; observed HEAD: 2ed041b160b578c4786205fe2106ba1e8a9b6d74.
- Scope: read-only source investigation. No browser actions, builds, tests, product edits, or manifest edits performed. This is source evidence, not visual acceptance.
- Paths below are relative to repository root. Line numbers reflect this investigation.

## Confirmed source facts

### Narrow pane

1. LIVE explicitly passes `graphOnlyLocked` in `src/GraphIntegrationPrototypePage.tsx:267-282`; debug layout options expose only `仅 Graph（LIVE 固定）` at lines 624-631. This disables the simulated split shell; it does not establish responsive support for a real embedded narrow viewport.
2. Server `server/liveGitlab.ts:343-362` calculates width as `max(640, peak lane count * SLOT_W + 2 * PADDING)`. Constants at 295-299 make each slot 216 px, padding 16 px, and lane pitch 110 px. Nodes in each lane sort by issue iid rather than edge order.
3. `src/PrototypeGraphCanvas.tsx:59-75` uses fixed pixel width/height and CSS transform scale inside overflow-auto. It does not measure container width. Nodes remain absolute 192 x 82 px cards at lines 120-129. The canvas model is fixed coordinates with overflow scrolling, not responsive graph layout.
4. LIVE zoom starts at 1 (`GraphIntegrationPrototypePage.tsx:989`) and its controls clamp to 1..1.28 (`1235-1246`). Thus a canvas wider than a half-width viewport cannot zoom out to fit. Graph content also has 16 px side margins (`1253`). Shared canvas has no pan gesture, fit-to-view, minimap, viewport culling, or graph routing engine.
5. SIM integrated shell reserves 56% for the Agent (`GraphIntegrationPrototypePage.tsx:748`) and 44% for Graph via remainder. This provides a historical split carrier, but LIVE has a separate render branch and cannot use it.

Judgment: Narrow-screen failure is structurally credible from minimum graph width, fixed coordinates, and 100% minimum zoom. Browser evidence is needed to quantify clipping, scroll reachability, and controls at actual embedded viewport widths. A half-width requirement must use measured CSS width and height rather than assume that half of every monitor equals a fixed size.

### Edge direction and routes

1. `PrototypeGraphCanvas.tsx:11-17` routes every edge from source bottom-center to target top-center: `M x1 y1 V mid H x2 V y2`. It does not select ports from relative positions or edge semantics.
2. The terminal marker is unconditional for every relation kind (`84-95`, `111-112`), including `relates`.
3. `server/liveGitlab.ts:403-411` correctly constructs blocker -> blocked for `blocks`, but constructs child -> map for `derived`, while map is placed in top lane (`474-477`). Child-to-map paths therefore go from below the map to its top border; the final segment travels upward through the target card before ending at its top anchor. SVG renders before cards (`PrototypeGraphCanvas.tsx:78-119`), so the segment under the card can be hidden.
4. Same-lane `relates` edges also always use bottom -> top, causing a return upward into the card. Symmetric relates are visually presented with a one-way arrow despite README defining them as weak relates links (`README.md:46-48`).

Judgment: Two decisions are mixed: semantic relation direction and geometric attachment. Changing all arrows to top-down would silently change child -> map semantics. First agree the meaning/visual encoding of membership, blocking, and undirected relates; then choose attachment ports and routes. Current code proves all targets use top-center; it does not alone establish the user's intended edge convention.

### Details panel

1. Clicking a LIVE node stores the inspector node (`GraphIntegrationPrototypePage.tsx:1260-1263`) and renders shared `NodeInspector` (`1273-1282`).
2. Inspector unconditionally uses `<SheetPopup showCloseButton={false}>` (`900-901`) and displays title/status, reason, next action, metadata, and GitLab link (`909-935`). It is not a centered Dialog.
3. Shared Sheet defaults `side="right"` (`apps/web/src/components/ui/sheet.tsx:61-67`), aligns to the right (`45-52`), and constrains width to viewport minus 48 px with max-w-md (`89-90`).
4. There already is a fixed full-viewport backdrop with blur (`sheet.tsx:22-31`, `77-79`). The missing behavior is centered placement and suitably larger dimensions, not absence of an overlay.

Judgment: User-facing change should be a centered, large detail modal scoped to the browser's available viewport. Keyboard close, focus return, overflow and external GitLab navigation need acceptance. Editing the shared Sheet primitive would affect unrelated production consumers; a prototype-local composition or existing Dialog primitive can preserve scope.

## Verification baseline and gaps

- Prototype is an independent package: README.md:80-82; root workspace `pnpm-workspace.yaml:1-8` does not include docs/uiux/design/graph-prototype.
- Its package.json:6-10 defines only dev, build, preview. Build is `tsgo --noEmit && vite build`. No test script or test runner dependency is declared (lines 11-27).
- `rg --files docs/uiux/design/graph-prototype` found no test or spec files. Searches of scripts/apps/.github for graph-prototype or uniqueClosureMemberIids found no matches. This is scoped search evidence, not a claim that no external harness exists.
- Root `.github/workflows/ci.yml:49-53,93-97` runs vp check, typecheck, and root test. Root `package.json:19,23,27` operates on root workspaces. These do not establish prototype build/test coverage. No root .gitlab-ci.yml was present in the inspected checkout.
- Existing `apps/web/tests/graph/graph-workbench.browser.test.tsx` and `apps/server/integration/graphCarrier.test.ts` target production Graph surfaces; presence alone is not prototype coverage.
- Historical `design-qa.md:263-305` reports in-app acceptance at 1280x720, SIM with a real Map #73 snapshot, side Sheet, and historical build success. It predates current LIVE map #89 and does not verify today's half-width LIVE layout or today's SHA.
- Current investigation status: source findings CONFIRMED; current build NOT_RUN; current automated behavior tests NOT_RUN; screenshot/layout acceptance delegated to main investigator.

## Candidate acceptance surfaces for later interview

- Real browser at agreed narrow CSS widths and heights, LIVE map #89 plus a wider graph, graph-only carrier embedded in a visible half-width panel.
- Fit-to-view or agreed navigation model, legible labels, all nodes reachable, stable viewport through refresh and selection, toolbar and detail content operable.
- Distinguish membership, directed blocking, undirected relates; route above/below/same-lane and cyclic/crossing examples without going through target cards or conveying false direction.
- Centered detail modal: large useful area, narrow viewport support, scrollable long content, Escape/close/focus restoration, GitLab link.
- Separate deterministic graph/layout tests from real GitLab transport, cache, performance and visible UI evidence. Define volume and latency budgets before claiming product readiness.
