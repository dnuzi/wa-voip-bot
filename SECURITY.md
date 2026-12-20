# Security Policy

## Supported Versions

| Version | Supported |
| ------- | --------- |
| `0.0.2` (latest) | :white_check_mark: |
| `< 0.0.2` | :x: |

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for security vulnerabilities.

Instead, report them privately via:
- **GitHub Security Advisories:** [Report a vulnerability](https://github.com/dnuzi/wa-voip-bot/security/advisories/new)
- **Email:** `danuz.dev@gmail.com`

## Security Best Practices

- Always set `MONGODB_URI` via environment variables instead of committing it to `config.js`.
- Never commit `session/`, `recordings/`, or `.env` files to Git.
- Keep `@dnuzi/baileys` updated to the latest release (`npm install @dnuzi/baileys@latest`).
