## Agent skills

### Issue tracker

Issues are tracked in this repo's GitHub Issues (`parkth1026/wayfinder-graph`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five canonical triage roles use their default label strings. See `docs/agents/triage-labels.md`.

### Domain docs

This repo is single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Fixtures and test data

Development, regression, functional and UI tests share **one fixture standard and entry point: `fixtures/index.mjs`**. Reuse registered Issue inputs or isolated copies; add missing reusable cases to the fixture registry. Consumers keep fixture references and assertions, rather than a second Issue dataset.

Store **all test inputs in `fixtures/`**, including private inputs and development captures; use metadata and `.gitignore` to control publication. Store only run outputs and disposable working copies in `data/`. Before using/changing fixtures or importing development samples, read `docs/agents/fixtures.md`; preserve frozen truth and run the applicable fixture/golden gates.
