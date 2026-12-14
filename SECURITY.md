# Security Policy

## Supported Versions

Only the latest release line receives security fixes:

| Version | Supported |
| --- | --- |
| 1.4.x | Yes |
| < 1.4.0 | No |

## Security Architecture & Boundaries

- **Loopback only**: Hub and backend servers bind strictly to `127.0.0.1` and never expose a LAN or public network listener.
- **No plaintext token storage**: Credentials are read from Windows Credential Manager (`gh` / `glab` native entries). Logs and diagnostic bundles redact tokens and authorization headers.
- **Read-only by default**: Remote writes are disabled unless `WAYFINDER_REMOTE_WRITES=1` is explicitly set for an authorized backend process.
- **Zero runtime npm dependencies**: Production server, hub, and launcher code run directly on Node.js 24 built-in modules.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

1. Use GitHub's **Private Vulnerability Reporting** feature on the repository's **Security** tab (`https://github.com/parkth1026/wayfinder-graph/security/advisories/new`).
2. Include the affected version, reproduction steps, impact scope, and any relevant redacted diagnostic logs.
3. We aim to acknowledge reports within 72 hours and provide a remediation plan or status update within 7 days.
