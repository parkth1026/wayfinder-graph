# Browser repair and real visual inspection — 2026-09-08

## Repair

- Original failure: runtime could not import browser/26.901.51231/scripts/browser-service.mjs.
- Installed Codex Appx: OpenAI.Codex 26.901.6511.0. Codex.exe Authenticode signature Valid, OpenAI OpCo, LLC.
- Registered/materialized Browser was 26.825.51511; app-bundled Browser is 26.901.51231. Current-version cache was absent.
- Backed up config and previous materialized Browser under C:/Users/parking/.codex/repairs/20260908-browser-26901.
- Restored official Browser bytes into the existing materialized marketplace. Source/destination SHA-256 equal for 382 files.
- Official app-matched CLI `plugin add browser@openai-bundled --json` installed 26.901.51231. `plugin list` confirms installed=true and enabled=true at current C-drive Home.
- Verified all 382 installed-cache files against source hashes: zero mismatches.
- Initial retry retained the failed import. Reset only the failed JavaScript kernel; current Browser client then initialized and selected the in-app Browser.
- Did not restart Codex or the prototype server; did not change security policy or product code.

## Evidence ladder

| Layer | Verdict | Evidence |
| --- | --- | --- |
| Original missing-module failure | PASS, resolved | Current client successfully selected iab and accessed existing tab |
| Discovery | PASS | Official plugin list, version 26.901.51231 installed and enabled |
| Registration/cache | PASS | Current Home paths, current version, 382 equal hashes |
| Browser runtime | PASS | Existing Graph tab listed, AX state and screenshot obtained |
| Original UI journey | PASS for control | Viewed Map #129, navigated Map #89, clicked #90, captured detail and clicked close |
| Codex Settings UI | NOT_RUN | No Settings unavailable symptom was inspected; runtime success is not a Settings verification |
| Graph usability | FAIL against requested behavior | Real screenshot shows horizontal clipping and right-side detail drawer |
| Performance benchmark | NOT_RUN | Navigation completed but no instrumented cold/warm latency or request count was captured |

## Visual observations

- Actual in-app content viewport: 930 × 1066 CSS pixels, no viewport override. This is the user's current right-side panel, not a simulated full-width screenshot.
- map129-current.png: graph extends beyond visible right edge; Map card receives a vertical line through its content.
- map89-current.png: visible horizontal scrollbar, nodes beyond right edge, 100% zoom with shrink disabled, membership line crosses Map card to its top arrow.
- map89-inspector.png: clicking #90 opens a backdrop plus roughly 448px drawer attached to right edge. It is not centered in the current panel.
- Actual click/close performed via accessibility controls. Browser left visible on Map #89.

This resolves the earlier Browser blocker in context.md. Additional narrower viewport testing, complete visual acceptance, and performance measurements remain outstanding.
