# Changelog

All notable changes to `wayfinder-graph` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2026-12-15

### Added
- Multi-repository portfolio overview ("工作概览") with impact comparison ("新增可开工" vs "共影响") and dry-run dependency simulation ("推演").
- Focused reading mode, Markdown/rendered view toggle, and React + shadcn/ui studio components bundled into `web/` with generated `web/THIRD-PARTY-NOTICES.txt`.
- MIT `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, and GitHub Issue/PR templates.
- GitHub Actions CI (`ci.yml`), Windows x64 Release (`release.yml` with `SHA256SUMS.txt` and build provenance attestation), and Dependabot (`dependabot.yml`).
- Bundled project `LICENSE` and Node.js runtime `runtime/LICENSE.txt` inside the Windows x64 release archive.

### Changed
- Sanitized internal hostname and legacy repository references from runtime error messages and web entry code.
- Updated `package.json` metadata (`license`, `os`, `cpu`, `repository`, `homepage`, `bugs`, `keywords`) and `README.md` for public open-source distribution.

### Fixed
- Hub lifecycle supervision: stopping state handling, stale backend handoff, and Windows config lock retry (`EPERM`/`EBUSY`).
- Star map path separation, layer comparison, filter preservation on search clear, per-project draft isolation, and deep-link cleanup on return.

### Removed
- Removed internal `.aes-workflow/` planning and interview records from the repository tree.
