# Contributing to wayfinder-graph

Thank you for your interest in contributing to `wayfinder-graph`.

## Environment Requirements

- **OS**: Windows 10 / 11 (`win32`, `x64`)
- **Runtime**: Node.js `>=24` (matches `engines.node` in `package.json`)
- **Package Manager**: `npm` (use `npm ci` to match `package-lock.json`)

## Development Workflow

1. Fork and clone the repository.
2. Install dependencies:
   ```powershell
   npm ci
   ```
3. Run type checking and public fixture gates:
   ```powershell
   npm run typecheck
   npm run test:fixtures
   ```
4. If you edit files in `web-src/`, rebuild `web/` before committing:
   ```powershell
   npm run build:web
   git diff --exit-code -- web
   ```
   Committed `web/` build artifacts must match `web-src/` deterministically.
5. Try the isolated dual-platform review workspace (uses mock GitHub/GitLab servers and never contacts real repositories):
   ```powershell
   node scripts/review-product.mjs
   ```

## Testing & Fixtures Rules

- **Single fixture entry point**: All tests share `fixtures/index.mjs`. Do not create duplicate issue datasets outside `fixtures/`.
- **No private data or internal hosts**: Never commit personal tokens, private repository captures, real user handles, or internal hostnames. Use RFC 2606 example domains (for example, `https://gitlab.example.com`) in tests and documentation.
- **Keep `data/` untracked**: Store temporary run outputs and working copies under `data/` (ignored by `.gitignore`).

## Pull Request Checklist

- [ ] `npm run typecheck` passes with 0 errors.
- [ ] `npm run test:fixtures` passes.
- [ ] `npm run build:web` was run and `web/` changes are committed when `web-src/` changed.
- [ ] Relevant `acceptance/` or `release/` tests pass.
- [ ] No private credentials, internal URLs, or local absolute paths were introduced.
- [ ] Documentation (`README.md`, `GLOSSARY.md`, or ADRs) is updated if user-facing behavior or domain terms changed.
