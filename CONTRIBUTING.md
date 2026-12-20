# Contributing to WA VoIP Bot

Thank you for contributing to **WA VoIP Bot**! Bug reports, feature requests, documentation updates, and pull requests are all welcome.

## Prerequisites
- **Node.js** `>= 18.0.0` (Node 20+ recommended)
- **MongoDB** (Atlas or local instance)
- **Git**

## Local Setup

```bash
git clone https://github.com/dnuzi/wa-voip-bot.git
cd wa-voip-bot
npm install
```

Set your environment variables (never commit credentials or session files!):

```bash
export MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster.mongodb.net/dbname"
export CONNECT_MODE="qr" # or "pair"
export BOT_NUMBER="947XXXXXXXX"
```

## Making Changes

1. Fork the repo and create a branch from `main`:
   ```bash
   git checkout -b feat/your-feature
   ```
2. Keep changes focused and clean using ES module syntax.
3. Verify syntax before opening a pull request:
   ```bash
   npm run check
   ```
4. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `chore:`).

## Reporting Bugs & Suggesting Features

- Use the [Bug Report](https://github.com/dnuzi/wa-voip-bot/issues/new?template=bug_report.yml) or [Feature Request](https://github.com/dnuzi/wa-voip-bot/issues/new?template=feature_request.yml) templates.
- Always remove MongoDB URIs, tokens, and session keys from logs before posting.
