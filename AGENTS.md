## Agent skills

### Acceptance

本项目只由 AI 自主完成验收。不要邀请真人、安排真人测试或等待他人验证。不得把 AI 判断、浏览器计时或模拟平台结果描述为真人实测或线上实测。没有获授权的真实测试项目时，在正式入口用受控命令行和本机双平台协议完成故障演练，明确标注线上未验证。不得在业务项目试写。当前规则见 [Map #43 验收](docs/product/2026-12-13-wayfinder-99.md)。冻结量表和历史报告保留当时原文，其中的真人条款不再适用。

### Issue tracker

Issues are tracked in this repo's GitHub Issues (`parkth1026/wayfinder-graph`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

This repo is single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Fixtures and test data

Development, regression, functional and UI tests share **one fixture standard and entry point: `fixtures/index.mjs`**. Reuse registered Issue inputs or isolated copies; add missing reusable cases to the fixture registry. Consumers keep fixture references and assertions, rather than a second Issue dataset.

Store **all test inputs in `fixtures/`**, including private inputs and development captures; use metadata and `.gitignore` to control publication. Store only run outputs and disposable working copies in `data/`. Before using/changing fixtures or importing development samples, read `docs/agents/fixtures.md`; preserve frozen truth and run the applicable fixture/golden gates.
