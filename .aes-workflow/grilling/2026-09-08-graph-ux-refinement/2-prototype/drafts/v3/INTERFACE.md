# V3 prototype internal implementation agreement

Scope: user-authorized new prototype only. Do not change products/graph, old v1/v2, original prototype, credentials, git state or manifest.json. Sources live in this directory; parent builds ../v3-mock.html as a single self-contained HTML. Existing data must be reused. GitHub simulated records must be clearly labeled fixtures; real GitLab snapshots remain labeled captured, not live.

## Ownership

- Data/model worker: data.json, model.js, data-notes.md. May read enrichment.json produced by parent in .aes-agents/graph-data-inventory-20260909.
- Graph worker: graph.js, graph.css. No app/model edits.
- App worker: template.html, app.js, app.css. No model/graph edits.
- Parent: build-v3.mjs, integration fixes after coordination, enrichment, preview, Browser QA, evidence and workflow records.

## Normalized dataset

`data.json`: {version:3, capturedAt, repos:Repo[], issues:Issue[], edges:Edge[], legacy:{...optional provenance}}

Repo: {key:string, platform:'gitlab'|'github', host, id:string, path, name, sourceKind:'snapshot'|'fixture', capturedAt, member:boolean, availability:'ready'|'denied', description?:string}

Issue: {key:string, repoKey:string, iid:number, title, bodyMd, state:'opened'|'closed', labels:string[], assignees:string[], updatedAt, sourceUrl, comments:null|Comment[], commentsComplete:boolean, kind:string}

Comment: {author, body, createdAt}

Edge: {id, from:string, to:string, kind:'parent'|'blocks'|'relates', origin:'native'|'description', parentKind?:'native'|'map', sourceText:string}. `from` is parent or blocker, `to` is child or blocked. Cross-repo endpoint key must retain repo identity; absent target is permitted and must be returned as an unavailable stub by relationships/graph, never silently aliased.

Keys: `${platform}|${host}|${repositoryId}` and `${repoKey}#${iid}`. Fixture repository keys use host fixture.gitlab.test or github.com with unambiguously fixture sourceKind. Native GitHub fixture IDs distinct from real project IDs.

## Model global

`window.V3Model` with:
- `data`, `repos`, `getRepo(key)`, `getIssue(key)`.
- `query(repoKey, filters={q:'',state:'all',owner:'all',kind:'all',tags:[],tagMatch:'all',blockedOnly:false,sort:'updated'})` => Issue[]. Match title, iid, labels, assignees; issue-count result spans full dataset. case-insensitive. `sort` is updated|iid|title.
- `relationships(issueKey)` => [{edge, issue:Issue|null, key:string, direction:'in'|'out', label:string}]. Null issue is explicit inaccessible/unknown target.
- `tree(repoKey, {matchKeys:string[], parentKind:'all'|'native'|'map'})` => flat rows {issue,depth:number,context:boolean,cycle:boolean,parentKey:string|null}; retain ancestors without counting them as hits; unparented issues remain reachable; cycle traversal bounded.
- `graph(repoKey, {focusKey:string|null, mode:'scope'|'neighbors'|'upstream'|'downstream', depth:number, relationKinds:string[], matchKeys:string[], limit:number})` => {nodes:Issue[],edges:Edge[],focusKey,matchKeys:string[],totalNodes:number,omitted:number,unknownCount:number}. Focus neighborhood is computed from data, includes necessary closed predecessors and known cross-repo endpoints. `scope` with no focus uses current repo matches and necessary context. It must not copy fixed nodes or fake membership/relationships. limit default 500, omitted explicit.
- Data parsed from `<script id="v3-data" type="application/json">` at load. Pure functions except data initialization; app owns mutations/revisions/window state.

## Graph component global

`window.V3Graph` class:
- constructor(container, {onOpen(key), onFocus(key), onViewportChange({x,y,k})})
- `setData(result, {selectedKey?:string, viewport?:{x,y,k}, preserveViewport?:boolean})` where result is model.graph return above. setData must position actual data and differentiate focus/hits/context; labels distinguish relation types and unavailable context.
- `fit()`, `reset()`, `zoomBy(factor)`, `getViewport()`, `destroy()`.
- wheel zoom anchored to pointer; blank/space/middle drag pan; selectable nodes keyboard-focusable with Enter open, Escape exit local focus, arrow keys move focus and bring it into view; double-click can invoke onFocus but do not preempt ordinary read action.
- persistent container, resize safe; app toolbar can call fit/reset/zoomBy. Render 500-node fixture meaningfully without continuous repaint. No external requests/CDN, no mutation upstream.

## App/template

template.html has `<div id="v3-root"></div>` and markers `<!--V3_DATA-->`, `<!--V3_STYLES-->`, `<!--V3_SCRIPTS-->`. Source app.js loaded after model.js and graph.js.

Use same aes-agent visual language grounded in docs/uiux/design/graph-prototype and apps/web/src/index.css: neutral dark backgrounds, subtle borders, blue actions, small readable type, genuine Lucide icons if available (parent can inline). Responsive 480/640/930 widths at 100%, centered reader; shared scale applies dialogs too.

Core: connection picker (platform/host/identity clear), actual repo picker and query, coherent list/tree/focus graph, filter draft/apply/cancel/chips/tag AND/OR/sort, distinct issue Markdown+comments with provenance/unknown coverage, A->B->back A position and target stability, canonical original link, exact handoff preview/copy with original body/relations/time/platform/comments option; per-window per-repo state and URL deeplink/reload, independent new-window action, per-window observed revision against shared simulated updates.

Review controls outside product UI: choose real-snapshot/legacy/scale/GitHub fixture; inject update/offline/rate/denied/partial and restore. These must change an explicit scenario state and propagate consistently. Do not claim real auth, real updates, real backend lifecycle or all comments/links captured.

Important: no token input/auth changes, no manual user-required port/path; zero-credential mode gives explicit supported external setup path and retry (simulated), not a fake success. No static generic body or fixed graph. Default open a rich real snapshot/Map, not a blank page. Reference old 20 behavior obligations and productization-gap-report.md.

## Build and communication

Workers may run syntax/pure-model checks appropriate to ownership, but only parent controls Browser. Report concrete readiness and interface issues early. Do not overwrite others' files. No fake PASS or claims of production acceptance. Comment unimplemented boundaries; report any gaps before handing off. Do not ask user for implementation details.
