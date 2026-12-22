# Wayfinder Graph

**English** | [简体中文](README.zh-CN.md)

[![CI](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/parkth1026/wayfinder-graph/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/parkth1026/wayfinder-graph)](https://github.com/parkth1026/wayfinder-graph/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Which issue should you finish first?** Wayfinder Graph brings GitHub and self-hosted GitLab issues into one local workspace. Compare what each issue would unblock, then hand off the next task with its dependencies and links.

[Download for Windows x64](https://github.com/parkth1026/wayfinder-graph/releases/latest) · [Try without signing in](#try-without-signing-in)

![Four Wayfinder views show the work overview across two repositories, the issues under Launch search, the dependencies that determine what can start, and the filter issue with its requirements and handoff links.](docs/assets/wayfinder-graph.webp)

*Windows 10 and 11 x64. Read-only by default. The illustration uses English labels and fictional issues. The app's interface is in Chinese.*

1. **Compare priorities.** Both issues affect three tasks. Finishing the search API lets two start. Finishing the invoice rules lets one start.
2. **Explore a goal.** Expand a parent issue to see its subtasks. In the example, the search bar, filters, API, and tests all belong to the same launch.
3. **Trace dependencies.** Simulate closing the API issue. The search bar and filters could start in parallel, but testing would still depend on the filters. Wayfinder flags unverified blockers and keeps simulations local.
4. **Read and hand off.** Follow related issues without losing your place. Switch between rendered Markdown and source, then copy a plain-text handoff with links and blocker details.

## Try without signing in

Use Node.js 24 or later on Windows x64. Run these commands in PowerShell. The repository includes the built web app.

```powershell
git clone https://github.com/parkth1026/wayfinder-graph.git
cd wayfinder-graph
node scripts/demo.mjs
```

Open the printed URL. Choose **管理仓库范围** (Manage repositories), then **加入 gitlab** (Add GitLab). The overview now shows ten open issues across two simulated repositories. The demo uses no saved credentials.

Choose **推演** (Simulate) on **Define the search API**. Tasks `#3` and `#4` can start. Testing still needs `#4`. [Try a second change and copy the handoff](docs/demo.md). Press Enter in PowerShell to stop the demo.

## Install on Windows

The [Windows x64 release](https://github.com/parkth1026/wayfinder-graph/releases/latest) bundles Node.js 24. You only need a login for the service you use. The launcher reads saved logins from Windows Credential Manager.

| Service | Sign in before connecting |
| --- | --- |
| GitHub.com | `gh auth login` |
| Self-managed GitLab | `glab auth login --hostname gitlab.example.com` with your host name |

GitHub Enterprise Server is not supported. The demo runs from source. The release ZIP connects to your own repositories.

1. Download the [Windows ZIP](https://github.com/parkth1026/wayfinder-graph/releases/latest/download/wayfinder-graph-windows-x64.zip) and [SHA256SUMS.txt](https://github.com/parkth1026/wayfinder-graph/releases/latest/download/SHA256SUMS.txt) from the same release.
2. Run `Get-FileHash .\wayfinder-graph-windows-x64.zip -Algorithm SHA256` in PowerShell. **Stop if the hash differs** from the one in `SHA256SUMS.txt`.
3. If Windows blocks the verified ZIP, run `Unblock-File .\wayfinder-graph-windows-x64.zip`. Extract it into a new folder.
4. Open PowerShell in the extracted `wayfinder-graph-windows` folder. Run `.\WayfinderGraph.cmd --verify`. If verification passes, run `.\WayfinderGraph.cmd`.
5. Choose your connection. Open **管理仓库范围** (Manage repositories) and select a repository. After sync, open **工作概览** (Overview) to compare issues.
6. Run `.\Stop-WayfinderGraph.cmd` to stop the Hub and the backends it manages.

<details>
<summary>Switch accounts, diagnose a problem, or import settings</summary>

- `--pick` lets you choose a saved login in the console.
- `--diagnose` creates a redacted archive without starting the server. Check the output path and review the archive for private project details before sharing it.
- `--import-from "<old-package-dir>"` imports settings from an older package.
- `--verify` checks the package manifest and runtime hashes offline.

Pass each option to `WayfinderGraph.cmd`.

</details>

## Open a project or issue on Windows (unreleased)

These commands require a Windows build that contains `wayfinder.cmd`. Earlier downloads still use `WayfinderGraph.cmd`. The existing launcher flags, backend and stop scripts, numeric project links, and `dataset=live` links remain available.

1. In PowerShell, go to the extracted package folder. Run `.\wayfinder.cmd open "<repository directory or issue URL>"` with your own path or link. Use `--target browser` to choose your browser.
2. If the Hub asks for an account, check the host and project. Choose a matching account or select **清除目标** to clear the target.
3. If the project is missing from that account, select **加入并打开** to add it locally. Select **暂不加入** or press Esc to cancel. Adding a project does not grant permission to post issues or comments.

For the optional [Orca plugin](integrations/orca-wayfinder/README.md), run `.\wayfinder.cmd setup orca` for installation instructions. Append `--uninstall` for removal instructions. Both commands only display guidance. Neither installs, authorizes, nor removes the plugin. The status bar opens the current issue or workspace. If the target is unclear, choose a target. The workspace command keeps the platform page open. The plugin sets no default shortcuts.

## Common questions

**Why is a task still blocked?** The overview compares candidates across repositories. Each simulation uses the loaded relationships in one project. An unverified blocker stays unknown. An open subtask or pending decision can also prevent work from starting.

**Can a simulation close my issues?** No. Remote writes are off by default. Creating issues or posting comments requires an explicit opt-in with `WAYFINDER_REMOTE_WRITES=1`. A simulation never writes to the platform.

**When can I post in the development build?** The platform checks permission when you submit. A list of supported fields or an enabled button does not prove access. Unsaved comment text stays on the current page. Save a local draft before you reload or leave. If a submission has no confirmed result, check the platform before you try again.

**Where is my data?** The Hub and backends listen on `127.0.0.1`. They contact your selected hosts for sync. Settings, per-account snapshots, and rotating logs live in `%LOCALAPPDATA%\AES\wayfinder-graph\`. You can read cached issues offline. See the [security policy](SECURITY.md) for credential handling and private reporting.

## Help and development

[Report a bug or request a feature](https://github.com/parkth1026/wayfinder-graph/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md)

<details>
<summary>Development setup, tests, and source directories</summary>

### Run the development workspace

For the larger test workspace, use Node.js 24 or later and npm. It runs mock GitHub and GitLab servers. It can load local issue archives. Use the [public demo](docs/demo.md) for screenshots.

```powershell
npm ci
npm run build:web
node scripts/review-product.mjs
```

Open the printed `portfolio` URL in your browser. Pass `--test-writes` to `node scripts/review-product.mjs` to test mock issue and comment creation against the temporary mock server. Press `Ctrl+C` to stop the process.

### Build and test

The full test suite requires local Orca plugin validation and inspection. Use an isolated Windows x64 environment with ports 17600 through 17609 free. The desktop tests need the Git baseline named by `BEFORE_DESKTOP_OPEN` and build a local package. Without Orca, use `npm run test:desktop-open:portable` for the desktop subset. It excludes five host checks.

```powershell
npm ci
npm test
npm run build:web
git diff --exit-code -- web
```

Build and verify the reproducible Windows x64 release ZIP locally.

```powershell
npm run release
$env:GRAPH_RELEASE_ZIP = (Resolve-Path dist-release/wayfinder-graph-windows-x64.zip).Path
Get-FileHash $env:GRAPH_RELEASE_ZIP -Algorithm SHA256
node --test release/verify-windows.mjs
```

### Source directories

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

</details>

## License

Wayfinder Graph is released under the [MIT License](LICENSE). Third-party frontend notices are in [web/THIRD-PARTY-NOTICES.txt](web/THIRD-PARTY-NOTICES.txt), and the Windows release ZIP bundles the Node.js runtime license at `runtime/LICENSE.txt`.
