# Wayfinder Graph

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0078D6.svg)](#requirements)
[![Node.js >= 24](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](#development)

**Local-first Windows x64 issue reader, multi-repository portfolio overview, and dependency star map for GitHub and GitLab.**

Wayfinder Graph runs with **zero runtime npm dependencies**. Each local backend binds to one platform instance (`github.com` or self-hosted GitLab) and one OS-managed credential slot. A local Hub aggregates selected repositories in one browser window so you can compare blocker impact, simulate unblocking chains, read issues and comments continuously, and copy verifiable handoff summaries. All servers bind strictly to `127.0.0.1` with no third-party relay.

---

## Screenshots

### Portfolio Overview & Impact Comparison
![Portfolio Overview](docs/assets/portfolio-overview.png)

### Dependency Star Map & Dry-Run Simulation
![Dependency Star Map](docs/assets/star-map.png)

### Continuous Issue Reader & Handoff
![Issue Reader](docs/assets/issue-reader.png)

---

## Key Capabilities

- **Multi-Repository Portfolio ("Work Overview")**: Compare *Newly Unblocked* vs. *Total Downstream Impact* across selected repositories, inspect blocking reasons, and run dry-run dependency simulations without mutating remote issues.
- **Dependency Star Map**: Trace upstream blockers and downstream impact paths, compare items by layer, and isolate unknown or cross-repository dependencies.
- **Continuous Issue Reading**: Jump across parent, blocker, and downstream links, switch between rendered Markdown and raw source, toggle focused reading mode, preserve scroll/focus on back navigation, and copy structured handoff summaries.
- **Local-First & Read-Only by Default**: Reads credentials directly from Windows Credential Manager (`gh` / `glab`), caches per-identity snapshots locally with offline shell support, and keeps remote writes disabled unless explicitly enabled (`WAYFINDER_REMOTE_WRITES=1`).

Design trade-offs are documented in [ADR-0001](docs/adr/0001-graph-is-project-star-map.md), [ADR-0002](docs/adr/0002-layered-node-architecture-and-domain-kernel.md), and [ADR-0003](docs/adr/0003-workspace-and-issue-reading.md).

---

## Requirements

| Item | Requirement |
| --- | --- |
| Operating System | Windows 10 / 11 (`win32`, `x64`) |
| Release Archive Runtime | Bundled Node.js 24 (`runtime/node.exe`); no global Node.js required |
| Platform Authentication | Authenticated via `gh auth login` (GitHub) or `glab auth login --hostname <host>` (GitLab) in Windows Credential Manager |
| Source Development | Node.js `>=24`, `npm` |

---

## Quick Start (Windows x64 Release)

1. Download `wayfinder-graph-windows-x64.zip` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/parkth1026/wayfinder-graph/releases/latest).
2. Verify the archive hash before extracting:
   ```powershell
   Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256
   ```
3. If Windows marks the downloaded archive with `Mark-of-the-Web` (SmartScreen warning), unblock it after verifying the hash:
   ```powershell
   Unblock-File .\wayfinder-graph-windows-x64.zip
   ```
4. Extract the full archive to a new folder, verify integrity offline, and launch:
   ```powershell
   .\WayfinderGraph.cmd --verify
   .\WayfinderGraph.cmd
   ```
5. To stop the Hub and all managed backends cleanly:
   ```powershell
   .\Stop-WayfinderGraph.cmd
   ```

Useful launcher flags:
- `--pick`: interactively choose an OS credential slot in the console.
- `--diagnose`: generate a redacted diagnostic archive (`diagnostics/*.zip`) without starting the server.
- `--import-from "<old-package-dir>"`: import legacy package configuration into `%LOCALAPPDATA%\AES\wayfinder-graph\`.
- `--verify`: verify `MANIFEST.json` SHA-256 hashes offline.

---

## Try Locally from Source (Isolated Sandbox)

Try the full UI and local backend against deterministic mock GitHub/GitLab servers without touching real repositories or credentials:

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

Open the printed `portfolio` URL in your browser. Pass `--test-writes` to rehearse issue creation and commenting against the temporary mock upstream. Press `Ctrl+C` to stop.

---

## Security & Data Storage

- **Loopback only**: Hub and backends bind strictly to `127.0.0.1`.
- **No plaintext token persistence**: Credentials are read from Windows Credential Manager; logs and diagnostic bundles redact tokens automatically.
- **Persistent local data root**: `%LOCALAPPDATA%\AES\wayfinder-graph\` (preserved across package upgrades).
  - Per-identity cache: `identities\{platform}-{host}-{identityId}\`
  - Daily rolling logs: `logs\backend-YYYY-MM-DD.log`
- **Read-only by default**: Remote writes remain disabled unless `WAYFINDER_REMOTE_WRITES=1` is set on an authorized backend process.

See [SECURITY.md](SECURITY.md) for the vulnerability disclosure policy.

---

## Repository Structure

- `server/` — Zero-dependency TypeScript backend (run directly via Node 24 type stripping): domain kernel, HTTP API, upstream gateway, rate-limit outlet, scheduler, logger, and diagnostics.
- `hub/` — Local connection manager supervising per-identity backends, shared rate-limit admission, and multi-repository aggregation.
- `launcher/` — Windows entry CLI (`--open`, `--pick`, `--verify`, `--diagnose`, `--import-from`).
- `shared/` — Shared TypeScript types across server, hub, and web.
- `web-src/` — Frontend TypeScript source and React + shadcn/ui studio components (`npm run build:web` compiles into `web/`).
- `web/` — Deterministic pre-built static assets and `THIRD-PARTY-NOTICES.txt`.
- `fixtures/` — Single fixture standard and entry point (`fixtures/index.mjs`) shared by all test suites.
- `acceptance/` — Automated domain, protocol, and Playwright browser acceptance suites.
- `release/` — Reproducible Windows x64 archive builder (`release/build.mjs`) and isolated package verification (`release/verify-windows.mjs`).

---

## Development & Verification

```powershell
npm ci
npm test                 # Typecheck + public fixture gates + core domain tests
npm run build:web        # Rebuild web/ from web-src/
git diff --exit-code -- web
```

### Build & Verify Windows x64 Archive

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

---

## Contributing & License

- **Contributing**: See [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).
- **Changelog**: See [CHANGELOG.md](CHANGELOG.md).
- **License**: [MIT License](LICENSE). Third-party frontend notices are listed in [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt); the Windows release archive also bundles the Node.js runtime license in `runtime/LICENSE.txt`.
