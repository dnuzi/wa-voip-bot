# Changelog

All notable changes to **WA VoIP Bot** are documented in this file.

## [0.0.2] - 2026-12-20

### Changed
- Migrated fully to **`@dnuzi/baileys@^0.2.3`** (zero-dependency built-in VoIP engine, relay port `3478` → `3480` DTLS/SCTP fix, ACK `439` fix, and LID JID preservation).
- Removed redundant heavy dependencies (`baileys`, `baileys-voip`, `@zapo-js/voip`, `node-datachannel`, `jimp`, `sharp`).
- Switched `index.js` to use `Voip` and `voip.createController(...)` with live settings sync from MongoDB.
- Switched call recording to the built-in `@dnuzi/baileys/voip` recorder (`startRecording`, `stopAndSendRecording`, `listRecordings`).

### Added
- **Multi-call command**: `.call-many <num1,num2,...> [audioUrl]`
- **Silent mode**: `.silent [id] [on|off]`
- **Mid-call video upgrade**: `.upgrade-video [id]`
- **Screen share toggle**: `.share-screen [id] <on|off>`
- **Video resolution selector**: `.call-res <240p|360p|480p|720p|1080p>`
- **Ignore mode**: `.call-mode ignore`
- Full community & CI suite: `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, `CHANGELOG.md`, Issue/PR templates, Dependabot, `.gitignore`, and GitHub Actions CI.

## [0.0.1] - 2026-12-01

### Added
- Initial release with QR + pairing code login, MongoDB session storage, auto-answer, audio/video playback, call recording, blocklist, stats, and numbered reply menu.
