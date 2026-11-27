# Phase 1 Prototype Reference

> Status: reference pointer, not a newly confirmed prototype artifact.

## Authoritative visual and interaction source

`docs/uiux/design/graph-prototype/`

The Phase 1 product UI must reuse this prototype's AES-native design language and its Agent + Graph shell, Graph canvas, phase treatment, Inspector, status badges, search/filter/zoom controls, Graph focus state, responsive behavior and simulation-truth discipline.

## Phase 1 adaptations still to confirm

- Replace debug dataset selection with the product journey `Workspace → Root Issue List → Graph View`.
- Connect Root Issue List and Graph View to real Host/SDK Issue Graph projections rather than prototype JSON.
- Add Change Summary, last-sync/connection state, loading, empty, permission, relation-mismatch and Unavailable Node states.
- Preserve active Graph context during incremental refresh and Graph switching.
- Keep formal product UI free of prototype dataset/scenario/theme debug chrome.

## Scope boundary

This reference does not pull the parent's later interaction states into Phase 1. Dispatch, Agent/Skill selection, native-session takeover/hand-back, record overturn, ratification, conflict adjudication, Stopwait exits, contract gate, Delivery wave, backflow and Story convergence remain later phases of the parent Workbench.

## Upstream requirements

- Parent workflow: `../2026-08-30-aesagent-workflow-workbench/` relative to the grilling root.
- Parent product artifacts: `.aes-workflow/grilling/2026-08-30-aesagent-workflow-workbench/2-prototype/`.
- Parent architecture boundary: [AesAgent 扩展边界：Graph Host、业务 Workflow 与开发态如何分工](http://git.51vr.local/neon/TWE/aes-agent/-/issues/78).
- Parent visual artifact decision: [Story Work Graph 对照物：探索到执行的双图旅程与关键状态](http://git.51vr.local/neon/TWE/aes-agent/-/issues/79).
