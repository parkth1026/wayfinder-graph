# Changelog

All notable changes to `wayfinder-graph` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Windows builds include `wayfinder.cmd open` for repository directories and issue links. The Hub can prompt for an account on the target host. You can clear the target or decline to add a project.
- The optional Orca plugin adds a status bar action and three commands with no default shortcuts. `wayfinder.cmd setup orca` and its `--uninstall` option print instructions only.

### Changed
- When remote writes are enabled, the first prompt explains that the platform checks permission on submission. Field hints and enabled controls do not establish write access.
- Unsaved comment text stays on the current page. Reloading, leaving the page, or losing authorization clears it. A saved draft stays local. A pending submission has no confirmed outcome. Check the platform before resubmitting.
- Backend write protection covers processes of the same version on one machine that use the same physical data directory. It does not coordinate older builds or other machines.
- Diagnostics summarize up to 20 recent sync records per identity by default. Wayfinder omits raw logs and projects whose access it cannot verify. Offline diagnostics skip system credentials. A missing summary does not mean that no sync ran.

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
