<div align="center">

# 📞 WA VoIP Bot

**Advanced WhatsApp Audio & Video Calling Bot powered by [`@dnuzi/baileys`](https://www.npmjs.com/package/@dnuzi/baileys).**

Answer calls automatically, place multi-calls, record audio (MP3) & video (H.264 MP4), manage blocklists, and control everything from WhatsApp — 24/7.

[![Version](https://img.shields.io/badge/version-v0.0.2-black?style=flat-square)](https://github.com/dnuzi/wa-voip-bot/releases/tag/v0.0.2)
[![@dnuzi/baileys](https://img.shields.io/badge/%40dnuzi%2Fbaileys-v0.2.3-00B4D8?style=flat-square)](https://www.npmjs.com/package/@dnuzi/baileys)
[![Node](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![MongoDB](https://img.shields.io/badge/MongoDB-Atlas%20%7C%20Local-47A248?style=flat-square&logo=mongodb&logoColor=white)](https://www.mongodb.com)
[![License](https://img.shields.io/badge/license-MIT-orange?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/dnuzi/wa-voip-bot/ci.yml?style=flat-square&label=CI)](https://github.com/dnuzi/wa-voip-bot/actions)

[![Stars](https://img.shields.io/github/stars/dnuzi/wa-voip-bot?style=social)](https://github.com/dnuzi/wa-voip-bot/stargazers)
[![Forks](https://img.shields.io/github/forks/dnuzi/wa-voip-bot?style=social)](https://github.com/dnuzi/wa-voip-bot/network/members)
[![Sponsor](https://img.shields.io/badge/Sponsor-%E2%9D%A4-pink?style=flat-square&logo=github-sponsors)](https://github.com/sponsors/dnuzi)

[Highlights](#-highlights) · [Quick Start](#-quick-start) · [Commands](#-commands) · [Configuration](#-configuration) · [Architecture](#-architecture) · [Deploy](#-deployment) · [Troubleshooting](#-troubleshooting)

</div>

---

> **v0.0.2 Update:** Migrated 100% to **`@dnuzi/baileys@^0.2.3`** (zero-dependency built-in VoIP engine with relay port `3478 → 3480` DTLS/SCTP fix, ACK `439` fix, and LID JID support). Removed `baileys`, `baileys-voip`, `@zapo-js/voip`, `node-datachannel`, `jimp`, and `sharp`. Added **`.call-many`**, **`.silent`**, **`.upgrade-video`**, **`.share-screen`**, **`.call-res`**, and **`ignore` mode**.

## ✨ Highlights

| | Feature | Description |
|---|---|---|
| 📞 | **Auto-Answer Engine** | Picks up incoming audio and/or video calls automatically via `VoipController` |
| 🎙️ | **Voice & Video Playback** | Streams custom audio (`.mp3`, `.ogg`, `.opus`) and video (`.mp4`) into live calls |
| 🔴 | **Call Recorder** | Built-in recording to **MP3** (16 kHz PCM) or **MP4** (H.264 Annex-B + AAC `+faststart`) |
| 🔀 | **Multi-Call Dialer** | Call multiple numbers simultaneously with `.call-many` |
| 🎛️ | **Live Call Controls** | Mute, unmute, silence, upgrade to video, share screen, raise hand & emoji reactions |
| 🎚️ | **Smart Modes & Delay** | `both`, `audio`, `video`, `reject`, or `ignore` + configurable answer delay (0–30s) |
| 🎥 | **Resolution Presets** | Switch video resolution dynamically: `240p`, `360p`, `480p`, `720p`, `1080p` |
| 🚫 | **Caller Blocklist** | Auto-reject blocked numbers (persisted in MongoDB) |
| 📊 | **History & Analytics** | Persistent MongoDB call logs + live session statistics |
| 🔑 | **QR & Pairing Login** | Terminal QR, pairing code, and built-in `/qr` web page |
| 💾 | **Cloud Session Storage** | Session & settings stored in MongoDB — redeploy anywhere without re-linking |
| 🔢 | **Numbered Reply Menus** | Fast interactive text menus — just reply with a number |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A[Incoming / Outgoing Call] --> B["@dnuzi/baileys/voip (DTLS/SCTP port 3480)"]
    B --> C[VoipController]
    C -->|Blocked / Reject mode| D[Auto-Reject]
    C -->|Auto-Answer ON| E[Media Playback]
    C -->|Auto-Record ON| F[CallRecorder]
    E --> G[Audio / Video Stream]
    F --> H["MP3 / H.264 MP4 -> Owner DM or Chat"]
    C --> I[(MongoDB Settings, Session & Logs)]
```

---

## 📂 Project Structure

```text
wa-voip-bot/
├── index.js            # Main bot, VoIP controller wiring, commands & /qr web server
├── config.js           # Default configuration (env-friendly)
├── ui.js               # Numbered UI helpers, TTLCache & message extractor
├── package.json        # Powered by @dnuzi/baileys@^0.2.3
├── .github/            # CI workflow, Funding, Issue/PR templates, Dependabot
├── CHANGELOG.md
├── CONTRIBUTING.md
├── CODE_OF_CONDUCT.md
├── SECURITY.md
└── LICENSE
```

---

## 🚀 Quick Start

### Prerequisites
- **Node.js 18+** (Node 20/22 recommended)
- A **MongoDB** URI (free [MongoDB Atlas](https://www.mongodb.com/atlas) cluster works great)
- A WhatsApp number to link
- `ffmpeg-static` & `ffprobe-static` are installed automatically via `npm install`

### Install & Run

```bash
# 1. Clone the repository
git clone https://github.com/dnuzi/wa-voip-bot.git
cd wa-voip-bot

# 2. Install dependencies
npm install

# 3. Configure environment variables
export MONGODB_URI="mongodb+srv://USER:PASSWORD@cluster.mongodb.net/dbname"
export CONNECT_MODE="qr"        # or "pair"
export BOT_NUMBER="947XXXXXXXX" # required when CONNECT_MODE=pair
export PORT="8000"

# 4. Start the bot
npm start
```

> **Verify syntax anytime:** `npm run check`

---

## 🔑 Login Methods

| Mode | `CONNECT_MODE` | How to Link |
|---|---|---|
| **QR Code** | `qr` | Scan in terminal or open `http://localhost:8000/qr` → **Linked Devices → Link a Device** |
| **Pairing Code** | `pair` | Read 8-digit code in console or `/qr` → **Linked Devices → Link with phone number instead** |

Sessions are automatically backed up to MongoDB, so restarts and redeploys reconnect seamlessly.

---

## ⚙️ Configuration

Edit **`config.js`** or override using environment variables:

| Env Variable | `config.js` Key | Default | Description |
|---|---|---|---|
| `MONGODB_URI` | `mongodbUri` | — | MongoDB connection string **(recommended via env)** |
| `MONGODB_DB` | `mongodbDb` | `test_call` | MongoDB database name |
| `SESSION_ID` | `sessionId` | `main` | Unique session key in MongoDB |
| `BOT_NUMBER` | `number` | — | Bot number (country code, no `+`) |
| `CONNECT_MODE` | `connectMode` | `qr` | `qr` or `pair` |
| `PORT` | `port` | `8000` | Web server port for `/` (status JSON) & `/qr` |

Key `voip` defaults inside `config.js`:

| Option | Default | Description |
|---|---|---|
| `maxConcurrentCalls` | `3` | Maximum simultaneous calls |
| `defaultMode` | `'both'` | `'both' \| 'audio' \| 'video' \| 'reject' \| 'ignore'` |
| `resolution` | `'480p'` | `'240p' \| '360p' \| '480p' \| '720p' \| '1080p'` |
| `answerDelaySec` | `0` | Seconds to wait before auto-answering (0–30) |
| `loopMedia` | `false` | Loop audio/video until call ends |
| `maxCallDurationSec` | `180` | Safety hangup timeout (seconds) |
| `autoRecordDefault` | `false` | Auto-record calls on first start |
| `recordSendTo` | `'owner'` | `'owner'` (bot DM) or `'chat'` (same chat) |

> 🔒 **Security Tip:** Never commit your real `MONGODB_URI` or `session/` folder to GitHub.

---

## 🧾 Commands

> All commands are **owner only**. Default prefix is `.`

### Outbound Voice & Video
| Command | Aliases | Description |
|---|---|---|
| `.vcall <num>` | `.voicecall`, `.acall` | Place a voice/audio call (reply/mention supported) |
| `.videocall <num>` | `.vidcall`, `.vc` | Place a video call at current resolution |
| `.vcall-play <num> <url>` | — | Voice call with a custom audio URL |
| `.vidcall-play <num> <url>` | — | Video call with a custom video URL |
| `.call-many <n1,n2,...> [url]` | `.callmany` | Dial multiple numbers simultaneously |
| `.call-link [audio\|video]` | — | Generate a WhatsApp call link |

### Active Call Controls
| Command | Aliases | Description |
|---|---|---|
| `.calls` | `.active-calls` | List active & ringing calls with quick reply actions |
| `.accept [id]` | `.answer` | Answer a ringing call |
| `.reject [id]` | `.decline` | Reject a ringing call |
| `.hangup [id\|all]` | `.endcall` | Hang up one call, latest call, or all calls |
| `.mute [id]` / `.unmute [id]` | — | Toggle microphone |
| `.silent [id] [on\|off]` | — | Silence or resume call audio & video |
| `.upgrade-video [id]` | — | Upgrade an active audio call to video |
| `.share-screen [id] <on\|off>` | — | Toggle screen-share signaling |
| `.play-audio [id] <url>` | — | Load/swap audio into an active call |
| `.play-video [id] <url>` | — | Load/swap video into an active call |
| `.raise-hand [id] <on\|off>` | — | Raise or lower hand |
| `.react-call [id] <emoji>` | — | Send an in-call emoji reaction |

### Call Recording
| Command | Aliases | Description |
|---|---|---|
| `.record [id]` | `.rec` | Start recording an active call (MP3 / H.264 MP4) |
| `.stoprec [id]` | `.rec-stop` | Stop, finalize & send the recording to WhatsApp |
| `.autorec <on\|off>` | — | Toggle automatic call recording |
| `.rec-to <owner\|chat>` | — | Set destination for finished recordings |
| `.recs [limit]` | `.recordings` | List saved recordings on disk |

### Settings, Media, Stats & Blocklist
| Command | Description |
|---|---|
| `.call [on\|off]` / `.call-status` | View status or toggle auto-answer |
| `.call-mode <both\|audio\|video\|reject\|ignore>` | Choose incoming call handling mode |
| `.call-res <240p\|360p\|480p\|720p\|1080p>` | Set default video call resolution |
| `.call-loop <on\|off>` | Loop media playback |
| `.call-delay <0-30>` | Set auto-answer delay in seconds |
| `.set-audio <url>` / `.set-video <url>` | Set & preload default media URLs |
| `.call-media` | Show active media URLs & cache status |
| `.call-block <num>` / `.call-unblock <num>` | Block or unblock a caller |
| `.call-blocklist` | Show all blocked numbers |
| `.call-stats` / `.call-log [limit]` | View call statistics & recent history |
| `.call-menu` / `.call-list` / `.c-ping` | Interactive menu, full command list & speed check |

---

## 🌐 HTTP Endpoints

| Route | Response |
|---|---|
| `GET /` | JSON status (`connected`, `autoCall`, `callMode`, `resolution`, `activeCalls`, `ringingCalls`, `uptime`) |
| `GET /qr` | Auto-refreshing QR code or pairing code page |

---

## ☁️ Deployment

- **VPS (PM2):** `pm2 start index.js --name wa-voip-bot`
- **Railway / Render / Koyeb:** Set `MONGODB_URI`, start command `npm start`, open `/qr`
- **Pterodactyl Panel:** Node.js 18+ egg, startup file `index.js`

---

## 🛠️ Troubleshooting

| Problem | Fix |
|---|---|
| `MONGODB_URI is missing` | Set `MONGODB_URI` env var or update `config.js` |
| No sound or video on call | Make sure `@dnuzi/baileys` is **`>= 0.2.3`** (`npm install @dnuzi/baileys@latest`) |
| Recording shows "unavailable" | Ensure `ffmpeg-static` is installed and the call stayed connected for a few seconds |
| Pairing code not showing | Set `CONNECT_MODE=pair` and a valid `BOT_NUMBER` (country code, no `+`) |
| Logged out | Session is cleared automatically — restart and link again |

---

## 🤝 Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).  
For security vulnerabilities, see [SECURITY.md](SECURITY.md).

## ⚠️ Disclaimer

Not affiliated with WhatsApp or Meta. Provided for educational purposes only — automated accounts may be restricted by WhatsApp. Use responsibly.

## 📄 License

MIT © **[DNUZI](https://github.com/dnuzi)** — See [LICENSE](LICENSE).

<div align="center">

If this project helps you, give it a ⭐ on [GitHub](https://github.com/dnuzi/wa-voip-bot) and check out [`@dnuzi/baileys`](https://github.com/dnuzi/baileys)!

</div>
