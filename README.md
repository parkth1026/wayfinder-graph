# Wayfinder Graph

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Wayfinder Graph is a local Windows x64 web UI and Node.js 24 backend for reading GitHub and self-hosted GitLab issues. The backend runs with zero runtime npm dependencies.

A local Hub combines your selected repositories in one browser tab. You can view blocker chains across repositories, compare newly unblocked issues against total downstream impact, and spot unindexed or cross-repository blockers. Dry-run mode tests what unblocks if an issue finishes without editing remote issues. The issue reader follows parent, blocker, and downstream links, and switches between rendered Markdown and raw source. Navigating back restores your scroll position and keyboard focus history. You can also copy plain-text handoff notes with issue links and blocker details.

## Requirements

You need Windows 10 or Windows 11 on `x64`, plus a GitHub or GitLab login saved in Windows Credential Manager. Authenticate beforehand with `gh auth login` for GitHub or `glab auth login --hostname <host>` for self-hosted GitLab.

The release ZIP bundles `runtime/node.exe` for Node.js 24, so you do not need a global Node.js installation to run a release. Running from source uses Node.js `>=24` and `npm`.

## Install and run on Windows

1. Download `wayfinder-graph-windows-x64.zip` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/parkth1026/wayfinder-graph/releases/latest).
2. Check the archive SHA-256 hash against `SHA256SUMS.txt` with `Get-FileHash`, and stop if the hash does not match.
3. If Windows SmartScreen blocks the downloaded ZIP, unblock the file with `Unblock-File` after the hash check passes.
4. Extract the ZIP into a new folder, run `.\WayfinderGraph.cmd --verify`, and launch `.\WayfinderGraph.cmd`.
5. Run `.\Stop-WayfinderGraph.cmd` to stop the Hub and all managed backends cleanly.

```powershell
Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256
Unblock-File .\wayfinder-graph-windows-x64.zip

# Extract to a new folder, cd into it, then verify and start:
.\WayfinderGraph.cmd --verify
.\WayfinderGraph.cmd

# Stop the Hub and all managed backends:
.\Stop-WayfinderGraph.cmd
```

`WayfinderGraph.cmd` accepts four optional flags:

- `--pick` prompts you in the console to pick a saved login from Windows Credential Manager.
- `--diagnose` writes a redacted diagnostic archive to `diagnostics/*.zip` without starting the server.
- `--import-from "<old-package-dir>"` copies settings from an older package folder into `%LOCALAPPDATA%\AES\wayfinder-graph\`.
- `--verify` checks `MANIFEST.json` and bundled runtime SHA-256 hashes offline and exits.

## Run from source with mock servers

You can run the web UI and backend against local mock GitHub and GitLab servers without touching real repositories or saved credentials:

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

Open the printed `portfolio` URL in your browser. Pass `--test-writes` to `node scripts/review-product.mjs` to test mock issue and comment creation against the temporary mock server. Press `Ctrl+C` to stop the process.

## Security and local storage

The Hub and all backend processes listen only on `127.0.0.1`. Backends read tokens from Windows Credential Manager, never write plaintext tokens to disk, and redact tokens and auth headers from logs and diagnostic archives.

Per-identity cache, configuration, and daily rolling logs live under `%LOCALAPPDATA%\AES\wayfinder-graph\`, so replacing the release directory preserves your local data:

- `identities\{platform}-{host}-{identityId}\` holds the local snapshot cache for one account and supports offline read-only browsing.
- `logs\backend-YYYY-MM-DD.log` holds daily rolling backend logs.

Remote writes are off by default. A backend only creates remote issues or comments when `WAYFINDER_REMOTE_WRITES=1` is set on its process. Read [SECURITY.md](SECURITY.md) to report a security vulnerability.

## Development and directory layout

Run typechecking, public fixture checks, and domain tests from a source checkout:

```powershell
npm ci
npm test
npm run build:web
git diff --exit-code -- web
```

Build and verify the reproducible Windows x64 release ZIP locally:

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

The codebase splits into these main directories:

- `server/` holds the zero-dependency TypeScript backend that Node.js 24 runs directly. It contains the domain kernel, HTTP API, upstream gateway, rate limiter, poller, logger, and diagnostics.
- `hub/` holds the local connection manager that starts per-account backends, shares host rate-limit budgets, and combines repository views.
- `launcher/` holds the Windows CLI entry point for `--open`, `--pick`, `--verify`, `--diagnose`, and `--import-from`.
- `shared/` holds TypeScript types shared across `server/`, `hub/`, and `web-src/`.
- `web-src/` holds the frontend TypeScript source and React, Tailwind, and shadcn components compiled into `web/` by `npm run build:web`.
- `web/` holds the pre-built static frontend assets and [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt).
- `fixtures/` holds the shared test fixture registry and single entry point at `fixtures/index.mjs`.
- `acceptance/` holds automated domain, protocol, and Playwright browser test suites.
- `release/` holds the Windows x64 archive builder at `release/build.mjs` and the isolated package verifier at `release/verify-windows.mjs`.

Design decisions live in [ADR 0001 on the project star map](docs/adr/0001-graph-is-project-star-map.md), [ADR 0002 on the layered Node.js architecture](docs/adr/0002-layered-node-architecture-and-domain-kernel.md), and [ADR 0003 on workspace and issue reading](docs/adr/0003-workspace-and-issue-reading.md).

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidelines, [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community standards, and [CHANGELOG.md](CHANGELOG.md) for release notes.

Wayfinder Graph is released under the [MIT License](LICENSE). Third-party frontend notices are in [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt), and the Windows release ZIP bundles the Node.js runtime license at `runtime/LICENSE.txt`.
