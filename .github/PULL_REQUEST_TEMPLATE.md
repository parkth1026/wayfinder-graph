## Summary

- What changed and why:
- Related issue(s): Closes #

## Verification

- [ ] `npm run typecheck`
- [ ] `npm run test:fixtures`
- [ ] `npm run build:web` and `git diff --exit-code -- web` (required when `web-src/` changed)
- [ ] Relevant acceptance / release tests run and passed

## Compliance & Hygiene

- [ ] No real tokens, private issue exports, or internal hostnames committed
- [ ] Test inputs reuse `fixtures/index.mjs` rather than adding duplicate datasets
- [ ] Documentation updated (`README.md`, `GLOSSARY.md`, `CHANGELOG.md`, or ADR) if applicable
