// ============================================================
//  WA VoIP Bot v0.0.2 - Full Audio & Video Calling Bot
//  Powered by @dnuzi/baileys v0.2.3 (zero-dep VoIP engine)
//  Made by DNUZI  |  https://github.com/dnuzi/wa-voip-bot
// ============================================================

import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore,
} from '@dnuzi/baileys';
import Voip, {
    startRecording,
    stopAndSendRecording,
    isRecording,
    getActiveRecordingIds,
    listRecordings,
    CallMediaType,
} from '@dnuzi/baileys/voip';
import { TTLCache, getBody, uiBox, withTimeout } from './ui.js';
import pino from 'pino';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import express from 'express';
import QRCode from 'qrcode';
import qrTerminal from 'qrcode-terminal';
import config from './config.js';

// ================= SETTINGS & CONSTANTS =================
const { prefix, texts } = config;
const clean = (n) => String(n || '').replace(/[^0-9]/g, '');
const NUMBER = clean(config.number);
const OWNERS = [NUMBER, ...config.owners.map(clean)].filter(Boolean);
const MONGODB_URI = config.mongodbUri;
const MONGODB_DB = config.mongodbDb || 'test_call';
const SESSION_ID = config.sessionId;
const USE_PAIR = config.connectMode !== 'qr';
const STARTED_AT = Date.now();
const FOOTER = (texts.footer || '').replace(/^>\s*/, '');
const seenIds = new TTLCache(5 * 60_000, 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VALID_MODES = ['both', 'audio', 'video', 'reject', 'ignore'];
const VALID_RES = ['240p', '360p', '480p', '720p', '1080p'];

if (!MONGODB_URI) {
    console.log('❌ MONGODB_URI is missing. Set it as an environment variable or in config.js');
    process.exit(1);
}
if (USE_PAIR && (!NUMBER || NUMBER.includes('X'))) {
    console.log('❌ Set your number in config.js (number) for pairing code login');
    process.exit(1);
}

// Make bundled ffmpeg/ffprobe visible to @dnuzi/baileys/voip
let FFPROBE = 'ffprobe';
try {
    const m = await import('ffprobe-static');
    FFPROBE = m.default?.path || m.path || 'ffprobe';
} catch { }

let FFMPEG = 'ffmpeg';
try {
    const m = await import('ffmpeg-static');
    FFMPEG = m.default || FFMPEG;
} catch { }

if (FFMPEG && FFMPEG !== 'ffmpeg') {
    process.env.FFMPEG_PATH = path.resolve(FFMPEG);
}
for (const bin of [FFMPEG, FFPROBE]) {
    if (bin && bin.includes(path.sep)) {
        process.env.PATH = path.dirname(path.resolve(bin)) + path.delimiter + process.env.PATH;
    }
}

// ================= DATABASE MODELS =================
const Setting = mongoose.model('Setting', new mongoose.Schema({
    key: { type: String, unique: true },
    value: mongoose.Schema.Types.Mixed,
}));

const Session = mongoose.model('Session', new mongoose.Schema({
    sessionId: { type: String, unique: true },
    data: { type: Object, default: {} },
}, { minimize: false }));

const CallLog = mongoose.model('CallLog', new mongoose.Schema({
    callId: { type: String, index: true },
    direction: String,      // 'incoming' | 'outgoing'
    peerJid: String,
    isVideo: Boolean,
    status: String,         // 'answered' | 'rejected' | 'ended' | 'failed'
    durationSec: { type: Number, default: 0 },
    endReason: String,
    engine: { type: String, default: '@dnuzi/baileys' },
    createdAt: { type: Date, default: Date.now },
}));

// ================= RUNTIME STATE =================
const state = {
    autoCall: !!config.autoCallDefault,
    callMode: VALID_MODES.includes(config.voip.defaultMode) ? config.voip.defaultMode : 'both',
    resolution: VALID_RES.includes(config.voip.resolution) ? config.voip.resolution : '480p',
    answerDelaySec: Number(config.voip.answerDelaySec) || 0,
    loopMedia: !!config.voip.loopMedia,
    autoRecord: !!config.voip.autoRecordDefault,
    recordSendTo: config.voip.recordSendTo === 'chat' ? 'chat' : 'owner',
    audioUrl: config.audioUrl,
    videoUrl: config.videoUrl,
    blocklist: new Set(),
};

let voip = null;             // @dnuzi/baileys/voip Voip instance
let controller = null;       // VoipController instance
let activeSock = null;       // current Baileys socket
const callMeta = new Map();  // callId -> { startedAt, isVideo, direction, peerJid, recordTargetJid }

async function saveSetting(key, value) {
    await Setting.findOneAndUpdate({ key }, { value }, { upsert: true });
}

function syncController() {
    if (!controller) return;
    controller.configure({
        autoCall: state.autoCall,
        mode: state.callMode,
        resolution: state.resolution,
        answerDelaySec: state.answerDelaySec,
        loopMedia: state.loopMedia,
        autoRecord: state.autoRecord,
        recordSendTo: state.recordSendTo,
        audioSource: state.audioUrl,
        videoSource: state.videoUrl,
        recordingsDir: config.voip.recordingsDir || './recordings',
        ffmpegPath: FFMPEG,
        footer: FOOTER,
    });
}

async function loadSettings() {
    const docs = await Setting.find({});
    for (const d of docs) {
        switch (d.key) {
            case 'autoCall': state.autoCall = !!d.value; break;
            case 'callMode': if (VALID_MODES.includes(d.value)) state.callMode = d.value; break;
            case 'resolution': if (VALID_RES.includes(d.value)) state.resolution = d.value; break;
            case 'answerDelaySec': state.answerDelaySec = Math.max(0, Math.min(30, Number(d.value) || 0)); break;
            case 'loopMedia': state.loopMedia = !!d.value; break;
            case 'autoRecord': state.autoRecord = !!d.value; break;
            case 'recordSendTo': if (['owner', 'chat'].includes(d.value)) state.recordSendTo = d.value; break;
            case 'audioUrl': if (d.value) state.audioUrl = String(d.value); break;
            case 'videoUrl': if (d.value) state.videoUrl = String(d.value); break;
            case 'blocklist': if (Array.isArray(d.value)) state.blocklist = new Set(d.value.map(clean).filter(Boolean)); break;
        }
    }
    console.log(`📞 Settings loaded | autoCall=${state.autoCall ? 'ON' : 'OFF'} | mode=${state.callMode} | res=${state.resolution} | loop=${state.loopMedia ? 'ON' : 'OFF'} | rec=${state.autoRecord ? 'ON' : 'OFF'} (${state.recordSendTo}) | delay=${state.answerDelaySec}s`);
}

// ================= MEDIA CACHE =================
const fileCache = new Map();
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function downloadFile(url, file) {
    const direct = url.startsWith('https://github.com/')
        ? url.replace('https://github.com/', 'https://raw.githubusercontent.com/').replace('/raw/refs/heads/', '/refs/heads/')
        : url;

    let lastErr;
    for (const u of new Set([url, direct])) {
        for (let i = 1; i <= 3; i++) {
            try {
                const res = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': UA, Accept: '*/*' } });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
                return;
            } catch (e) {
                lastErr = e;
                console.log(`⚠️ Download try ${i} failed (${u.slice(0, 60)}...): ${e.message}`);
                await sleep(1200 * i);
            }
        }
    }
    throw new Error('download failed: ' + lastErr.message);
}

async function resolveMediaPath(urlOrPath) {
    if (!urlOrPath) throw new Error('Media URL is empty');
    if (fileCache.has(urlOrPath) && fs.existsSync(fileCache.get(urlOrPath))) {
        return fileCache.get(urlOrPath);
    }
    fs.mkdirSync('./tmp', { recursive: true });

    let file;
    if (/^https?:\/\//i.test(urlOrPath)) {
        const ext = path.extname(new URL(urlOrPath).pathname) || '.bin';
        const hash = Buffer.from(urlOrPath).toString('hex').slice(-16);
        file = path.resolve('./tmp', `media_${hash}${ext}`);
        if (!fs.existsSync(file) || fs.statSync(file).size === 0) {
            await downloadFile(urlOrPath, file);
        }
        console.log(`⬇️ Media ready: ${path.basename(file)} (${fs.statSync(file).size} bytes)`);
    } else {
        file = path.resolve(urlOrPath);
        if (!fs.existsSync(file)) throw new Error('Local file not found: ' + file);
        console.log('📁 Using local file:', file);
    }

    fileCache.set(urlOrPath, file);
    return file;
}

// ================= HELPERS =================
function formatUptime() {
    const s = Math.floor((Date.now() - STARTED_AT) / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return `${h}h ${m}m ${sec}s`;
}

function jidToNumber(jid) {
    return clean(String(jid || '').split('@')[0].split(':')[0]);
}

function isUrl(s) {
    return /^https?:\/\/\S+$/i.test(String(s || '').trim());
}

function resolveTargetJid(m, rawArg) {
    const ctx = m.message?.extendedTextMessage?.contextInfo;
    const cleanId = (s) => String(s || '').trim();
    if (rawArg) {
        if (rawArg.includes('@')) return cleanId(rawArg);
        const num = clean(rawArg);
        if (num.length >= 6) return `${num}@s.whatsapp.net`;
    }
    if (ctx?.mentionedJid?.[0]) return cleanId(ctx.mentionedJid[0]);
    if (ctx?.participant) return cleanId(ctx.participant);
    if (m.key.remoteJid && !m.key.remoteJid.endsWith('@g.us')) return cleanId(m.key.remoteJid);
    return null;
}

function resolveActiveCall(idArg) {
    if (!voip) return null;
    const list = voip.calls;
    if (idArg) {
        return list.find((c) => c.callId && (c.callId === idArg || c.callId.startsWith(idArg))) || null;
    }
    return list[list.length - 1] || null;
}

function resolveRingingCall(idArg) {
    if (!voip) return null;
    const list = voip.incoming;
    if (idArg) {
        return list.find((c) => c.callId === idArg || c.callId.startsWith(idArg)) || null;
    }
    return list[list.length - 1] || null;
}

function getRecordingTargetJid(peerJid, overrideJid) {
    if (overrideJid) return overrideJid;
    if (state.recordSendTo === 'chat' && peerJid) return peerJid;
    const rawId = activeSock?.user?.id || '';
    const botNum = clean(rawId.split(':')[0].split('@')[0]) || NUMBER;
    return botNum ? `${botNum}@s.whatsapp.net` : peerJid;
}

async function logCall(entry) {
    try {
        await CallLog.create({ ...entry, engine: '@dnuzi/baileys' });
    } catch (e) {
        console.log('CallLog error:', e.message);
    }
}

function trackCall(call, meta) {
    const id = call.callId;
    if (!id) return;
    callMeta.set(id, {
        startedAt: Date.now(),
        isVideo: !!meta.isVideo,
        direction: meta.direction || 'outgoing',
        peerJid: meta.peerJid || call.target,
        recordTargetJid: meta.recordTargetJid || null,
    });
    call.once('ended', () => {
        callMeta.delete(id);
    });
}

// ================= VOIP SETUP (@dnuzi/baileys/voip) =================
async function setupVoip(sock) {
    if (controller) {
        try { controller.stop(); } catch { }
        controller = null;
    }
    if (voip) {
        try { await voip.end(true); } catch { }
        voip = null;
    }

    voip = new Voip(sock, {
        ffprobePath: FFPROBE,
        voipLogLevel: config.voip.logLevel || 'warn',
        maxConcurrentCalls: config.voip.maxConcurrentCalls || 3,
        tmpDir: './tmp',
    });

    controller = voip.createController({
        autoCall: state.autoCall,
        mode: state.callMode,
        resolution: state.resolution,
        answerDelaySec: state.answerDelaySec,
        maxCallDurationSec: Number(config.voip.maxCallDurationSec) || 180,
        loopMedia: state.loopMedia,
        autoRecord: state.autoRecord,
        recordSendTo: state.recordSendTo,
        recordingsDir: config.voip.recordingsDir || './recordings',
        ffmpegPath: FFMPEG,
        audioSource: state.audioUrl,
        videoSource: state.videoUrl,
        blocklist: [...state.blocklist],
        footer: FOOTER,
    });

    controller.on('incoming', (info) => {
        console.log(`📞 INCOMING ${info.isVideo ? 'VIDEO' : 'AUDIO'} call | from=${info.jid} | id=${info.callId}`);
    });
    controller.on('answered', ({ call, callId, jid, isVideo }) => {
        console.log(`✅ Answered ${isVideo ? 'video' : 'audio'} call ${callId} from ${jid}`);
        trackCall(call, { isVideo, direction: 'incoming', peerJid: jid });
    });
    controller.on('rejected', ({ callId, jid, isVideo, reason }) => {
        console.log(`🚫 Rejected call ${callId} from ${jid} (${reason})`);
        logCall({ callId, direction: 'incoming', peerJid: jid, isVideo, status: 'rejected', endReason: reason });
    });
    controller.on('call_finished', ({ callId, direction, peerJid, isVideo, durationSec, reason }) => {
        console.log(`📴 Call ended ${callId} (${direction}, ${durationSec}s, ${reason})`);
        logCall({ callId, direction, peerJid, isVideo, status: 'ended', durationSec, endReason: String(reason ?? 'ended') });
    });
    controller.on('error', (err) => {
        console.log('❌ VoIP controller error:', err?.message || err);
    });

    await controller.start();
    console.log('📡 VoIP ready (@dnuzi/baileys/voip)');

    // Preload media in background
    resolveMediaPath(state.audioUrl).catch((e) => console.log('⚠️ Preload audio failed:', e.message));
    resolveMediaPath(state.videoUrl).catch((e) => console.log('⚠️ Preload video failed:', e.message));
}

// ================= SESSION STORAGE =================
const SESSION_DIR = './session';

async function restoreSession() {
    const s = await Session.findOne({ sessionId: SESSION_ID });
    if (!s) return false;
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    fs.mkdirSync(SESSION_DIR, { recursive: true });
    for (const f in s.data) fs.writeFileSync(path.join(SESSION_DIR, f), s.data[f]);
    console.log('✅ Session restored from MongoDB');
    return true;
}

async function saveSession() {
    try {
        if (!fs.existsSync(SESSION_DIR)) return;
        const data = {};
        for (const f of fs.readdirSync(SESSION_DIR)) {
            data[f] = fs.readFileSync(path.join(SESSION_DIR, f), 'utf-8');
        }
        await Session.findOneAndUpdate({ sessionId: SESSION_ID }, { data }, { upsert: true });
        console.log('💾 Session saved');
    } catch (e) {
        console.log('Save error:', e.message);
    }
}

let saveTimer;
const debouncedSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveSession, 5000);
};

// ================= NUMBER REPLY SYSTEM =================
const pendingMenus = new TTLCache(3 * 60_000, 200);

async function sendNumbered(sock, jid, { body = '', footer = FOOTER, options = [], sections = [], quoted } = {}) {
    const groups = [...(options.length ? [{ options }] : []), ...sections];
    const map = [];
    const blocks = groups.map((g) => {
        const lines = g.options.map((o) => {
            map.push(o.cmd);
            return `*${map.length}.* ${o.label}${o.description ? `\n      _${o.description}_` : ''}`;
        });
        return (g.title ? `> _${g.title}_\n` : '') + lines.join('\n');
    });
    pendingMenus.set(jid, map);
    const text = [
        body,
        ...blocks,
        map.length && `↩️ _Reply with a number (1-${map.length})_`,
        footer && `> _${footer}_`,
    ].filter(Boolean).join('\n\n');
    return sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
}

// ================= COMMAND HANDLER =================
const KNOWN_CMDS = new Set([
    'call-menu', 'cmenu', 'callhelp',
    'call-list', 'clist', 'call-cmds',
    'call', 'call-status',
    'c-ping', 'cping',
    'vcall', 'voicecall', 'acall',
    'videocall', 'vidcall', 'vc',
    'vcall-play', 'vidcall-play',
    'call-many', 'callmany',
    'call-link',
    'calls', 'active-calls',
    'accept', 'answer',
    'reject', 'decline',
    'hangup', 'endcall',
    'mute', 'unmute', 'silent',
    'upgrade-video', 'share-screen',
    'record', 'rec', 'stoprec', 'rec-stop',
    'autorec', 'rec-to', 'recs', 'recordings',
    'play-audio', 'play-video',
    'raise-hand', 'react-call',
    'call-mode', 'call-loop', 'call-delay', 'call-res',
    'set-audio', 'set-video', 'call-media',
    'call-stats', 'call-log',
    'call-block', 'call-unblock', 'call-blocklist',
]);

async function handleCommand(sock, m, t0 = performance.now(), overrideBody) {
    const body = overrideBody ?? getBody(m);
    const raw = body.trim();

    if (overrideBody === undefined && /^\d{1,2}$/.test(raw)) {
        const chat = m.key.remoteJid;
        const menu = pendingMenus.get(chat);
        if (!menu) return;
        const who = jidToNumber(m.key.participant || chat);
        if (!(m.key.fromMe || OWNERS.includes(who))) return;
        const picked = menu[Number(raw) - 1];
        if (!picked) return;
        return handleCommand(sock, m, t0, picked);
    }

    if (!raw.startsWith(prefix)) return;

    const parts = raw.slice(prefix.length).trim().split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    if (!KNOWN_CMDS.has(cmd)) return;

    const args = parts.slice(1);
    const arg1 = args[0];
    const arg2 = args[1];
    const jid = m.key.remoteJid;

    const reply = (text) => sock.sendMessage(jid, { text }, { quoted: m });
    const react = (emoji) => sock.sendMessage(jid, { react: { text: emoji, key: m.key } }).catch(() => { });

    const sender = jidToNumber(m.key.participant || jid);
    const isOwner = m.key.fromMe || OWNERS.includes(sender);
    if (!isOwner) {
        react('⛔');
        return reply(`${texts.ownerOnly}\n\n${texts.footer}`);
    }

    const activeCount = voip?.calls?.length || 0;
    const ringingCount = voip?.incoming?.length || 0;

    // ---- Menu ----
    if (cmd === 'call-menu' || cmd === 'cmenu' || cmd === 'callhelp') {
        react('📞');
        const bodyText = uiBox(config.botName, [
            {
                title: 'Status',
                lines: [
                    `Auto Call : ${state.autoCall ? '🟢 ON' : '🔴 OFF'}`,
                    `Mode : \`${state.callMode}\` | Res : \`${state.resolution}\``,
                    `Loop : ${state.loopMedia ? 'ON' : 'OFF'} | Delay : ${state.answerDelaySec}s`,
                    `Auto Rec : ${state.autoRecord ? '🔴 ON' : 'OFF'} (${state.recordSendTo})`,
                    `Engine : \`@dnuzi/baileys\` v0.2.3`,
                    `Active : ${activeCount} | Ringing : ${ringingCount}`,
                ],
            },
            {
                title: 'Voice & Video Commands',
                lines: [
                    `${prefix}vcall <num> — voice call`,
                    `${prefix}videocall <num> — video call`,
                    `${prefix}call-many <n1,n2> — multi-call`,
                    `${prefix}call-link [audio|video] — call link`,
                    `${prefix}record / ${prefix}stoprec — call recorder`,
                ],
            },
        ]);

        return sendNumbered(sock, jid, {
            body: bodyText,
            footer: FOOTER,
            quoted: m,
            sections: [
                {
                    title: 'Auto Call Controls',
                    options: [
                        { label: 'Auto Call ON', description: 'Answer incoming audio & video calls', cmd: `${prefix}call on` },
                        { label: 'Auto Call OFF', description: 'Ignore auto-answer until enabled', cmd: `${prefix}call off` },
                        { label: 'Call Status', description: 'Show current bot call status', cmd: `${prefix}call` },
                        { label: 'Live Calls', description: 'View active & ringing calls', cmd: `${prefix}calls` },
                        { label: 'All Commands List', description: 'Full list of commands with usage', cmd: `${prefix}call-list` },
                    ],
                },
                {
                    title: 'Call Modes',
                    options: [
                        { label: 'Mode: Both', description: 'Answer audio & video calls', cmd: `${prefix}call-mode both` },
                        { label: 'Mode: Audio Only', description: 'Answer voice calls only', cmd: `${prefix}call-mode audio` },
                        { label: 'Mode: Video Only', description: 'Answer video calls only', cmd: `${prefix}call-mode video` },
                        { label: 'Mode: Reject All', description: 'Auto-reject incoming calls', cmd: `${prefix}call-mode reject` },
                    ],
                },
                {
                    title: 'Quick Actions',
                    options: [
                        { label: 'Create Audio Link', description: 'Generate a WhatsApp voice call link', cmd: `${prefix}call-link audio` },
                        { label: 'Create Video Link', description: 'Generate a WhatsApp video call link', cmd: `${prefix}call-link video` },
                        { label: 'Hangup All Calls', description: 'End every active call', cmd: `${prefix}hangup all` },
                        { label: 'Ping / Speed', description: 'Check bot speed & uptime', cmd: `${prefix}c-ping` },
                    ],
                },
                {
                    title: 'Media, Recording & Logs',
                    options: [
                        { label: 'Call Media', description: 'View current audio & video URLs', cmd: `${prefix}call-media` },
                        { label: 'Auto Record ON', description: 'Record all calls & send after end', cmd: `${prefix}autorec on` },
                        { label: 'Auto Record OFF', description: 'Disable automatic call recording', cmd: `${prefix}autorec off` },
                        { label: 'Saved Recordings', description: 'View recent recorded files', cmd: `${prefix}recs` },
                        { label: 'Call Stats', description: 'View total call statistics', cmd: `${prefix}call-stats` },
                        { label: 'Call Logs', description: 'Recent call history', cmd: `${prefix}call-log 8` },
                        { label: 'Blocklist', description: 'Show blocked numbers', cmd: `${prefix}call-blocklist` },
                    ],
                },
            ],
        });
    }

    // ---- Full Command List ----
    if (cmd === 'call-list' || cmd === 'clist' || cmd === 'call-cmds') {
        react('📋');
        const listBody = uiBox('All Call Commands', [
            {
                title: 'Outbound Voice & Video',
                lines: [
                    `*${prefix}vcall <number>* — Place a voice/audio call`,
                    `*${prefix}videocall <number>* — Place a video call`,
                    `*${prefix}vcall-play <num> <url>* — Voice call with custom audio URL`,
                    `*${prefix}vidcall-play <num> <url>* — Video call with custom video URL`,
                    `*${prefix}call-many <n1,n2,...> [url]* — Dial multiple numbers at once`,
                    `*${prefix}call-link [audio|video]* — Create a WhatsApp call link`,
                ],
            },
            {
                title: 'Active Call Controls',
                lines: [
                    `*${prefix}calls* — List active & ringing calls`,
                    `*${prefix}accept [id]* / *${prefix}reject [id]* — Answer or decline`,
                    `*${prefix}hangup [id|all]* — End one, latest, or all calls`,
                    `*${prefix}mute [id]* / *${prefix}unmute [id]* — Toggle mic`,
                    `*${prefix}silent [id] [on|off]* — Silence/resume call audio & video`,
                    `*${prefix}upgrade-video [id]* — Upgrade audio call to video`,
                    `*${prefix}share-screen [id] <on|off>* — Toggle screen share flag`,
                    `*${prefix}play-audio [id] <url>* — Swap audio in active call`,
                    `*${prefix}play-video [id] <url>* — Swap video in active call`,
                    `*${prefix}raise-hand [id] <on|off>* — Raise/lower hand`,
                    `*${prefix}react-call [id] <emoji>* — Send in-call emoji reaction`,
                ],
            },
            {
                title: 'Recording & Settings',
                lines: [
                    `*${prefix}record [id]* / *${prefix}stoprec [id]* — Manual record & send`,
                    `*${prefix}autorec <on|off>* — Auto-record calls`,
                    `*${prefix}rec-to <owner|chat>* — Where recordings are sent`,
                    `*${prefix}recs [limit]* — List saved recordings`,
                    `*${prefix}call [on|off]* — Toggle auto-answer`,
                    `*${prefix}call-mode <both|audio|video|reject|ignore>*`,
                    `*${prefix}call-res <240p|360p|480p|720p|1080p>*`,
                    `*${prefix}call-loop <on|off>* — Loop playback`,
                    `*${prefix}call-delay <0-30>* — Delay before auto-answer`,
                ],
            },
            {
                title: 'Media, Stats & Blocklist',
                lines: [
                    `*${prefix}set-audio <url>* / *${prefix}set-video <url>*`,
                    `*${prefix}call-media* — Current media URLs & cache`,
                    `*${prefix}call-stats* / *${prefix}call-log [limit]*`,
                    `*${prefix}call-block <num>* / *${prefix}call-unblock <num>* / *${prefix}call-blocklist*`,
                    `*${prefix}c-ping* — Processing speed, uptime & DB`,
                ],
            },
        ]);
        return sendNumbered(sock, jid, {
            body: listBody,
            footer: FOOTER,
            quoted: m,
            options: [
                { label: '〹 Menu', cmd: `${prefix}call-menu` },
                { label: '📞 Status', cmd: `${prefix}call` },
                { label: '📡 Live Calls', cmd: `${prefix}calls` },
            ],
        });
    }

    // ---- Ping ----
    if (cmd === 'c-ping' || cmd === 'cping') {
        react('🏓');
        const procMs = (performance.now() - t0).toFixed(1);
        const bodyText = uiBox('Pong', [
            {
                lines: [
                    `Bot processing : *${procMs} ms*`,
                    `Uptime : *${formatUptime()}*`,
                    `DB : ${MONGODB_DB} (${mongoose.connection.readyState === 1 ? 'connected' : 'offline'})`,
                    `Calls : ${activeCount} active / ${ringingCount} ringing`,
                ],
            },
        ]);
        return sendNumbered(sock, jid, {
            body: bodyText,
            footer: FOOTER,
            quoted: m,
            options: [
                { label: '⚡ Ping Again', cmd: `${prefix}c-ping` },
                { label: '📞 Status', cmd: `${prefix}call` },
                { label: '〹 Menu', cmd: `${prefix}call-menu` },
            ],
        });
    }

    // ---- Auto-call status & ON/OFF ----
    if (cmd === 'call' || cmd === 'call-status') {
        const sub = (arg1 || '').toLowerCase();
        if (sub === 'on' || sub === 'off') {
            state.autoCall = sub === 'on';
            syncController();
            saveSetting('autoCall', state.autoCall).catch(() => { });
            react(state.autoCall ? '🟢' : '🔴');
        } else {
            react('📞');
        }
        const bodyText = uiBox('Call Status', [
            {
                lines: [
                    `Auto Call : ${state.autoCall ? '🟢 ON' : '🔴 OFF'}`,
                    `Mode : *${state.callMode}* | Res : *${state.resolution}*`,
                    `Loop Media : *${state.loopMedia ? 'ON' : 'OFF'}*`,
                    `Answer Delay : *${state.answerDelaySec}s*`,
                    `Auto Record : *${state.autoRecord ? 'ON' : 'OFF'}* (${state.recordSendTo})`,
                    `Active : ${activeCount} | Ringing : ${ringingCount}`,
                    `Blocked : ${state.blocklist.size} number(s)`,
                ],
            },
        ]);
        return sendNumbered(sock, jid, {
            body: bodyText,
            footer: FOOTER,
            quoted: m,
            options: [
                { label: '🟢 Auto ON', cmd: `${prefix}call on` },
                { label: '🔴 Auto OFF', cmd: `${prefix}call off` },
                { label: '〹 Menu', cmd: `${prefix}call-menu` },
            ],
        });
    }

    // ---- Settings ----
    if (cmd === 'call-mode') {
        const mode = (arg1 || '').toLowerCase();
        if (!VALID_MODES.includes(mode)) {
            return sendNumbered(sock, jid, {
                body: uiBox('Call Mode', [{ lines: [`Current : *${state.callMode}*`, 'Pick how incoming calls are handled.'] }]),
                footer: FOOTER,
                quoted: m,
                sections: [{
                    title: 'Available Modes',
                    options: [
                        { label: 'Both (Audio & Video)', description: 'Answer all incoming calls', cmd: `${prefix}call-mode both` },
                        { label: 'Audio Only', description: 'Answer voice calls only', cmd: `${prefix}call-mode audio` },
                        { label: 'Video Only', description: 'Answer video calls only', cmd: `${prefix}call-mode video` },
                        { label: 'Reject All', description: 'Decline incoming calls automatically', cmd: `${prefix}call-mode reject` },
                        { label: 'Ignore', description: 'Leave incoming calls ringing', cmd: `${prefix}call-mode ignore` },
                    ],
                }],
            });
        }
        state.callMode = mode;
        syncController();
        await saveSetting('callMode', mode);
        return reply(`✅ Call mode set to \`${mode}\`\n\n${texts.footer}`);
    }

    if (cmd === 'call-res') {
        const res = (arg1 || '').toLowerCase();
        if (!VALID_RES.includes(res)) {
            return reply(`Usage: \`${prefix}call-res <${VALID_RES.join('|')}>\`\nCurrent: *${state.resolution}*`);
        }
        state.resolution = res;
        syncController();
        await saveSetting('resolution', res);
        return reply(`🎥 Default video resolution set to *${res}*\n\n${texts.footer}`);
    }

    if (cmd === 'call-loop') {
        const sub = (arg1 || '').toLowerCase();
        if (!['on', 'off'].includes(sub)) {
            return reply(`Usage: \`${prefix}call-loop <on|off>\`\nCurrent: *${state.loopMedia ? 'ON' : 'OFF'}*`);
        }
        state.loopMedia = sub === 'on';
        syncController();
        await saveSetting('loopMedia', state.loopMedia);
        return reply(`🔁 Loop media: *${state.loopMedia ? 'ON' : 'OFF'}*\n\n${texts.footer}`);
    }

    if (cmd === 'autorec') {
        const sub = (arg1 || '').toLowerCase();
        if (!['on', 'off'].includes(sub)) {
            return sendNumbered(sock, jid, {
                body: uiBox('Auto Call Recording', [{
                    lines: [
                        `Status : ${state.autoRecord ? '🔴 ON' : 'OFF'}`,
                        `Send To : *${state.recordSendTo}*`,
                        `Active Recordings : ${getActiveRecordingIds().length}`,
                    ],
                }]),
                footer: FOOTER,
                quoted: m,
                options: [
                    { label: '🔴 Auto Record ON', cmd: `${prefix}autorec on` },
                    { label: '⏹️ Auto Record OFF', cmd: `${prefix}autorec off` },
                    { label: '📤 Send to Owner DM', cmd: `${prefix}rec-to owner` },
                    { label: '💬 Send to Same Chat', cmd: `${prefix}rec-to chat` },
                ],
            });
        }
        state.autoRecord = sub === 'on';
        syncController();
        await saveSetting('autoRecord', state.autoRecord);
        react(state.autoRecord ? '🔴' : '⏹️');
        return reply(`🎙️ Auto call recording: *${state.autoRecord ? 'ON' : 'OFF'}*\n📤 Finished recordings will be sent to: *${state.recordSendTo}*\n\n${texts.footer}`);
    }

    if (cmd === 'rec-to') {
        const target = (arg1 || '').toLowerCase();
        if (!['owner', 'chat'].includes(target)) {
            return reply(`Usage: \`${prefix}rec-to <owner|chat>\`\nCurrent: *${state.recordSendTo}*\n\n${texts.footer}`);
        }
        state.recordSendTo = target;
        syncController();
        await saveSetting('recordSendTo', target);
        return reply(`📤 Call recordings will be sent to: *${target === 'owner' ? 'Owner DM' : 'Same Chat'}*\n\n${texts.footer}`);
    }

    if (cmd === 'recs' || cmd === 'recordings') {
        const limit = Math.max(1, Math.min(20, Number(arg1) || 8));
        const files = listRecordings(config.voip.recordingsDir || './recordings', limit);
        if (!files.length) return reply(`_No saved call recordings yet._\n\nUse \`${prefix}autorec on\` or \`${prefix}record\` during a call.\n\n${texts.footer}`);
        const lines = files.map((f, i) => {
            const kind = f.name.endsWith('.mp4') ? '🎥' : '🎙️';
            return `${i + 1}. ${kind} ${f.name} (${(f.sizeBytes / 1024).toFixed(1)} KB)`;
        });
        return reply(`🎙️ *Saved Recordings (${files.length})*\n\n${lines.join('\n')}\n\n${texts.footer}`);
    }

    if (cmd === 'call-delay') {
        const sec = Number(arg1);
        if (Number.isNaN(sec) || sec < 0 || sec > 30) {
            return reply(`Usage: \`${prefix}call-delay <0-30>\`\nCurrent: *${state.answerDelaySec}s*`);
        }
        state.answerDelaySec = Math.round(sec);
        syncController();
        await saveSetting('answerDelaySec', state.answerDelaySec);
        return reply(`⏳ Auto-answer delay set to *${state.answerDelaySec}s*\n\n${texts.footer}`);
    }

    // ---- Media ----
    if (cmd === 'set-audio') {
        if (!arg1 || !isUrl(arg1)) return reply(`Usage: \`${prefix}set-audio <https://...>\``);
        state.audioUrl = arg1;
        syncController();
        await saveSetting('audioUrl', arg1);
        fileCache.delete(arg1);
        await reply('⏳ Downloading & verifying audio...');
        try {
            await resolveMediaPath(arg1);
            return reply(`✅ Default audio updated & cached!\n🔗 ${arg1}\n\n${texts.footer}`);
        } catch (e) {
            return reply(`⚠️ Saved URL, but preload failed: ${e.message}\n\n${texts.footer}`);
        }
    }

    if (cmd === 'set-video') {
        if (!arg1 || !isUrl(arg1)) return reply(`Usage: \`${prefix}set-video <https://...>\``);
        state.videoUrl = arg1;
        syncController();
        await saveSetting('videoUrl', arg1);
        fileCache.delete(arg1);
        await reply('⏳ Downloading & verifying video...');
        try {
            await resolveMediaPath(arg1);
            return reply(`✅ Default video updated & cached!\n🔗 ${arg1}\n\n${texts.footer}`);
        } catch (e) {
            return reply(`⚠️ Saved URL, but preload failed: ${e.message}\n\n${texts.footer}`);
        }
    }

    if (cmd === 'call-media') {
        return reply(
            `🎵 *Call Media*\n\n` +
            `*Audio:* ${state.audioUrl}\nCached: ${fileCache.has(state.audioUrl) ? '✅' : '❌'}\n\n` +
            `*Video:* ${state.videoUrl}\nCached: ${fileCache.has(state.videoUrl) ? '✅' : '❌'}\n\n` +
            `🔁 Loop: *${state.loopMedia ? 'ON' : 'OFF'}* | 🎥 Res: *${state.resolution}*\n\n${texts.footer}`
        );
    }

    // ---- Blocklist ----
    if (cmd === 'call-block') {
        const target = resolveTargetJid(m, arg1);
        const num = jidToNumber(target);
        if (!num) return reply(`Usage: \`${prefix}call-block <number>\` (or reply/mention)`);
        state.blocklist.add(num);
        controller?.block(num);
        await saveSetting('blocklist', [...state.blocklist]);
        return reply(`🚫 Blocked \`${num}\` from calling.\n\n${texts.footer}`);
    }

    if (cmd === 'call-unblock') {
        const target = resolveTargetJid(m, arg1);
        const num = jidToNumber(target);
        if (!num) return reply(`Usage: \`${prefix}call-unblock <number>\``);
        state.blocklist.delete(num);
        controller?.unblock(num);
        await saveSetting('blocklist', [...state.blocklist]);
        return reply(`✅ Unblocked \`${num}\`.\n\n${texts.footer}`);
    }

    if (cmd === 'call-blocklist') {
        const list = [...state.blocklist];
        return reply(
            `🚫 *Blocked Numbers (${list.length})*\n\n` +
            (list.length ? list.map((n, i) => `${i + 1}. \`${n}\``).join('\n') : '_No blocked numbers._') +
            `\n\n${texts.footer}`
        );
    }

    // ---- Stats & Logs ----
    if (cmd === 'call-stats') {
        const [total, incoming, outgoing, video, audio, rejected] = await Promise.all([
            CallLog.countDocuments(),
            CallLog.countDocuments({ direction: 'incoming' }),
            CallLog.countDocuments({ direction: 'outgoing' }),
            CallLog.countDocuments({ isVideo: true }),
            CallLog.countDocuments({ isVideo: false }),
            CallLog.countDocuments({ status: 'rejected' }),
        ]);
        const mem = controller?.getStats();
        return reply(
            `📊 *Call Statistics*\n\n` +
            `📞 Total logged: *${total}*\n` +
            `📥 Incoming: *${incoming}* | 📤 Outgoing: *${outgoing}*\n` +
            `🎙️ Audio: *${audio}* | 🎥 Video: *${video}*\n` +
            `🚫 Rejected: *${rejected}*\n` +
            `⚡ This session: *${mem?.total || 0}* calls (${mem?.totalDurationSec || 0}s)\n` +
            `🗄️ DB: \`${MONGODB_DB}\`\n\n${texts.footer}`
        );
    }

    if (cmd === 'call-log') {
        const limit = Math.max(1, Math.min(20, Number(arg1) || 8));
        const logs = await CallLog.find().sort({ createdAt: -1 }).limit(limit);
        if (!logs.length) return reply(`_No call logs yet._\n\n${texts.footer}`);
        const lines = logs.map((l, i) => {
            const icon = l.direction === 'outgoing' ? '📤' : '📥';
            const type = l.isVideo ? '🎥' : '🎙️';
            const num = jidToNumber(l.peerJid) || l.peerJid;
            return `${i + 1}. ${icon}${type} \`${num}\` — ${l.status} (${l.durationSec || 0}s)`;
        });
        return reply(`🧾 *Recent Calls (${logs.length})*\n\n${lines.join('\n')}\n\n${texts.footer}`);
    }

    // ---- Call Link ----
    if (cmd === 'call-link') {
        const media = (arg1 || 'audio').toLowerCase() === 'video' ? 'video' : 'audio';
        try {
            const token = await sock.createCallLink(media);
            const url = media === 'video'
                ? `https://call.whatsapp.com/video/${token}`
                : `https://call.whatsapp.com/voice/${token}`;
            return sendNumbered(sock, jid, {
                body: uiBox(`${media.toUpperCase()} Call Link`, [
                    { lines: [`Link : ${url}`, `Media : *${media}*`] },
                ]),
                footer: FOOTER,
                quoted: m,
                options: [{ label: '〹 Menu', cmd: `${prefix}call-menu` }],
            });
        } catch (e) {
            return reply(`❌ Create call link failed: ${e.message}\n\n${texts.footer}`);
        }
    }

    // ---- Ensure Voip is ready ----
    if (!voip || !controller) {
        return reply(`⚠️ VoIP engine is still initializing. Try again in a moment.\n\n${texts.footer}`);
    }

    // ---- Outbound Voice & Video Calls ----
    if (cmd === 'vcall' || cmd === 'voicecall' || cmd === 'acall' || cmd === 'vcall-play') {
        const target = resolveTargetJid(m, arg1);
        if (!target) return reply(`Usage: \`${prefix}${cmd} <number>${cmd === 'vcall-play' ? ' <audioUrl>' : ''}\``);
        const customUrl = cmd === 'vcall-play' ? (isUrl(arg2) ? arg2 : isUrl(arg1) ? arg1 : null) : null;
        if (cmd === 'vcall-play' && !customUrl) return reply(`Usage: \`${prefix}vcall-play <number> <audioUrl>\``);

        await reply(`📞 Placing *voice call* to \`${jidToNumber(target)}\`...`);
        try {
            const call = await controller.place(target, { audio: customUrl || state.audioUrl }, state.resolution, {
                loop: state.loopMedia,
            });
            trackCall(call, { isVideo: false, direction: 'outgoing', peerJid: target });
            return reply(`✅ Voice call ringing!\n🆔 ID: \`${(call.callId || '').slice(0, 12)}\`\nUse \`${prefix}hangup ${(call.callId || '').slice(0, 8)}\` to end.`);
        } catch (e) {
            return reply(`❌ Failed to place voice call: ${e.message}\n\n${texts.footer}`);
        }
    }

    if (cmd === 'videocall' || cmd === 'vidcall' || cmd === 'vc' || cmd === 'vidcall-play') {
        const target = resolveTargetJid(m, arg1);
        if (!target) return reply(`Usage: \`${prefix}${cmd} <number>${cmd === 'vidcall-play' ? ' <videoUrl>' : ''}\``);
        const customUrl = cmd === 'vidcall-play' ? (isUrl(arg2) ? arg2 : isUrl(arg1) ? arg1 : null) : null;
        if (cmd === 'vidcall-play' && !customUrl) return reply(`Usage: \`${prefix}vidcall-play <number> <videoUrl>\``);

        await reply(`🎥 Placing *video call* (${state.resolution}) to \`${jidToNumber(target)}\`...`);
        try {
            const call = await controller.place(target, { video: customUrl || state.videoUrl }, state.resolution, {
                loop: state.loopMedia,
            });
            trackCall(call, { isVideo: true, direction: 'outgoing', peerJid: target });
            return reply(`✅ Video call ringing!\n🆔 ID: \`${(call.callId || '').slice(0, 12)}\`\nUse \`${prefix}hangup ${(call.callId || '').slice(0, 8)}\` to end.`);
        } catch (e) {
            return reply(`❌ Failed to place video call: ${e.message}\n\n${texts.footer}`);
        }
    }

    if (cmd === 'call-many' || cmd === 'callmany') {
        if (!arg1) return reply(`Usage: \`${prefix}call-many <num1,num2,...> [audioUrl]\``);
        const targets = arg1.split(',').map(clean).filter((n) => n.length >= 6);
        if (!targets.length) return reply('Provide at least one valid phone number separated by commas.');
        const media = isUrl(arg2) ? { audio: arg2 } : { audio: state.audioUrl };
        await reply(`📞 Dialing *${targets.length}* number(s)...`);
        const results = await voip.callMany(targets, media, state.resolution, { loop: state.loopMedia });
        const lines = results.map((r) => {
            if (r.error) return `❌ \`${r.jid}\` — ${r.error.message}`;
            trackCall(r.call, { isVideo: false, direction: 'outgoing', peerJid: `${r.jid}@s.whatsapp.net` });
            return `✅ \`${r.jid}\` — ID \`${(r.call.callId || '').slice(0, 8)}\``;
        });
        return reply(`📞 *Multi-Call Results*\n\n${lines.join('\n')}\n\n${texts.footer}`);
    }

    // ---- Active & Ringing Calls ----
    if (cmd === 'calls' || cmd === 'active-calls') {
        const activeList = voip.calls.map((c) => {
            const mInfo = callMeta.get(c.callId);
            const dur = mInfo?.startedAt ? Math.round((Date.now() - mInfo.startedAt) / 1000) : 0;
            const rec = c.isRecording ? ' [REC]' : '';
            const sil = c.isSilenced ? ' [SILENT]' : '';
            return `\`${(c.callId || '').slice(0, 10)}\` | ${mInfo?.isVideo ? '🎥' : '🎙️'} \`${jidToNumber(c.target)}\` (${dur}s)${rec}${sil}`;
        });
        const ringList = voip.incoming.map((o) =>
            `\`${o.callId.slice(0, 10)}\` | ${o.mediaType === CallMediaType.Video ? '🎥' : '🎙️'} \`${jidToNumber(o.peerJid)}\` | ringing`
        );
        const bodyText = uiBox('Live Calls', [
            { title: `Active (${activeList.length})`, lines: activeList.length ? activeList : ['No active calls'] },
            { title: `Ringing (${ringList.length})`, lines: ringList.length ? ringList : ['No ringing calls'] },
        ]);
        const options = ringList.length
            ? [
                { label: '✅ Accept', cmd: `${prefix}accept` },
                { label: '🚫 Reject', cmd: `${prefix}reject` },
                { label: '🔄 Refresh', cmd: `${prefix}calls` },
            ]
            : activeList.length
            ? [
                { label: '🔴 Record', cmd: `${prefix}record` },
                { label: '🔇 Mute', cmd: `${prefix}mute` },
                { label: '📴 Hangup All', cmd: `${prefix}hangup all` },
            ]
            : [
                { label: '🔄 Refresh', cmd: `${prefix}calls` },
                { label: '📞 Status', cmd: `${prefix}call` },
                { label: '〹 Menu', cmd: `${prefix}call-menu` },
            ];
        return sendNumbered(sock, jid, { body: bodyText, footer: FOOTER, quoted: m, options });
    }

    if (cmd === 'accept' || cmd === 'answer') {
        const offer = resolveRingingCall(arg1);
        if (!offer) return reply(`ℹ️ No ringing call found.\n\n${texts.footer}`);
        const isVideo = offer.mediaType === CallMediaType.Video;
        try {
            const media = isVideo ? { video: state.videoUrl } : { audio: state.audioUrl };
            const call = await voip.accept(offer.callId, media, state.resolution, { loop: state.loopMedia });
            trackCall(call, { isVideo, direction: 'incoming', peerJid: offer.peerJid });
            return reply(`✅ Accepted ${isVideo ? 'video' : 'audio'} call \`${offer.callId.slice(0, 10)}\``);
        } catch (e) {
            return reply(`❌ Accept error: ${e.message}`);
        }
    }

    if (cmd === 'reject' || cmd === 'decline') {
        const offer = resolveRingingCall(arg1);
        if (!offer) return reply(`ℹ️ No ringing call found.\n\n${texts.footer}`);
        try {
            await voip.reject(offer.callId);
            logCall({ callId: offer.callId, direction: 'incoming', peerJid: offer.peerJid, isVideo: offer.mediaType === CallMediaType.Video, status: 'rejected', endReason: 'manual' });
            return reply(`🚫 Rejected call \`${offer.callId.slice(0, 10)}\``);
        } catch (e) {
            return reply(`❌ Reject error: ${e.message}`);
        }
    }

    if (cmd === 'hangup' || cmd === 'endcall') {
        if ((arg1 || '').toLowerCase() === 'all') {
            const count = voip.calls.length;
            await voip.end();
            return reply(`📴 Hung up ${count} call(s).\n\n${texts.footer}`);
        }
        const call = resolveActiveCall(arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        await call.hangup().catch(() => { });
        return reply(`📴 Hung up call \`${(call.callId || '').slice(0, 10)}\``);
    }

    if (cmd === 'mute' || cmd === 'unmute') {
        const call = resolveActiveCall(arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        const shouldMute = cmd === 'mute';
        call.mute(shouldMute);
        return reply(`${shouldMute ? '🔇 Muted' : '🔊 Unmuted'} call \`${(call.callId || '').slice(0, 10)}\``);
    }

    if (cmd === 'silent') {
        const isToggleArg = ['on', 'off'].includes((arg1 || '').toLowerCase());
        const call = resolveActiveCall(isToggleArg ? undefined : arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        const nextVal = isToggleArg ? arg1.toLowerCase() === 'on' : (arg2 ? arg2.toLowerCase() === 'on' : undefined);
        const result = await call.silent(nextVal);
        return reply(`${result ? '🔕 Silenced' : '🔊 Resumed'} call \`${(call.callId || '').slice(0, 10)}\``);
    }

    if (cmd === 'upgrade-video') {
        const call = resolveActiveCall(arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        try {
            await call.upgradeToVideo();
            return reply(`🎥 Upgraded call \`${(call.callId || '').slice(0, 10)}\` to video.`);
        } catch (e) {
            return reply(`❌ Upgrade failed: ${e.message}`);
        }
    }

    if (cmd === 'share-screen') {
        const isToggleArg = ['on', 'off'].includes((arg1 || '').toLowerCase());
        const call = resolveActiveCall(isToggleArg ? undefined : arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        const on = isToggleArg ? arg1.toLowerCase() === 'on' : (arg2 || 'on').toLowerCase() !== 'off';
        await call.shareScreen(on);
        return reply(`🖥️ Screen share *${on ? 'ON' : 'OFF'}* on \`${(call.callId || '').slice(0, 10)}\``);
    }

    if (cmd === 'record' || cmd === 'rec') {
        const call = resolveActiveCall(arg1);
        if (!call) return reply(`ℹ️ No active call found to record.\n\n${texts.footer}`);
        if (isRecording(call.callId)) {
            return reply(`🔴 Already recording \`${call.callId.slice(0, 10)}\`. Use \`${prefix}stoprec\` to stop & send.\n\n${texts.footer}`);
        }
        const meta = callMeta.get(call.callId) || {};
        const targetJid = getRecordingTargetJid(meta.peerJid || call.target, jid);
        startRecording(call, {
            isVideo: !!meta.isVideo,
            direction: meta.direction || 'outgoing',
            peerJid: meta.peerJid || call.target,
            targetJid,
            sock,
            dir: config.voip.recordingsDir || './recordings',
            ffmpegPath: FFMPEG,
            footer: FOOTER,
        });
        meta.recordTargetJid = targetJid;
        callMeta.set(call.callId, meta);
        react('🔴');
        return reply(`🔴 *Recording started* on \`${call.callId.slice(0, 10)}\` (${meta.isVideo ? 'VIDEO+AUDIO' : 'AUDIO'})\n📤 Will send here when stopped or when the call ends.\n\n${texts.footer}`);
    }

    if (cmd === 'stoprec' || cmd === 'rec-stop') {
        const call = resolveActiveCall(arg1);
        const recId = call?.callId || getActiveRecordingIds().find((id) => !arg1 || id.startsWith(arg1));
        if (!recId || !isRecording(recId)) {
            return reply(`ℹ️ No active recording found.\n\n${texts.footer}`);
        }
        await reply(`⏳ Stopping & processing recording for \`${recId.slice(0, 10)}\`...`);
        const meta = callMeta.get(recId);
        const targetJid = getRecordingTargetJid(meta?.peerJid, meta?.recordTargetJid || jid);
        const result = await stopAndSendRecording(recId, { sock, targetJid, footer: FOOTER });
        if (!result?.filePath) {
            return reply(`⚠️ ${result?.errorReason || 'No media captured (call was silent or too short).'}\n\n${texts.footer}`);
        }
        return reply(`✅ Recording sent (${result.kind.toUpperCase()}, ${(result.sizeBytes / 1024).toFixed(1)} KB).\n\n${texts.footer}`);
    }

    if (cmd === 'play-audio') {
        const url = isUrl(arg1) ? arg1 : isUrl(arg2) ? arg2 : null;
        const call = resolveActiveCall(isUrl(arg1) ? undefined : arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        if (!url) return reply(`Usage: \`${prefix}play-audio [callId] <audioUrl>\``);
        await reply(`▶️ Loading & playing audio on \`${call.callId.slice(0, 10)}\`...`);
        try {
            const file = await resolveMediaPath(url);
            await voip.loadAudio(call.callId, file);
        } catch (e) {
            return reply(`❌ Audio load failed: ${e.message}`);
        }
        return;
    }

    if (cmd === 'play-video') {
        const url = isUrl(arg1) ? arg1 : isUrl(arg2) ? arg2 : null;
        const call = resolveActiveCall(isUrl(arg1) ? undefined : arg1);
        if (!call) return reply(`ℹ️ No active call found.\n\n${texts.footer}`);
        if (!url) return reply(`Usage: \`${prefix}play-video [callId] <videoUrl>\``);
        await reply(`🎥 Loading & playing video on \`${call.callId.slice(0, 10)}\`...`);
        try {
            const file = await resolveMediaPath(url);
            await voip.loadVideo(call.callId, file);
        } catch (e) {
            return reply(`❌ Video load failed: ${e.message}`);
        }
        return;
    }

    if (cmd === 'raise-hand') {
        const isToggleArg = ['on', 'off'].includes((arg1 || '').toLowerCase());
        const call = resolveActiveCall(isToggleArg ? undefined : arg1);
        if (!call) return reply('ℹ️ No active call found.');
        const on = isToggleArg ? arg1.toLowerCase() === 'on' : (arg2 || 'on').toLowerCase() !== 'off';
        await call.raiseHand(on);
        return reply(`✋ Hand ${on ? 'raised' : 'lowered'} on \`${call.callId.slice(0, 10)}\``);
    }

    if (cmd === 'react-call') {
        const emoji = arg2 || arg1;
        const callIdArg = arg2 ? arg1 : undefined;
        const call = resolveActiveCall(callIdArg);
        if (!call) return reply('ℹ️ No active call found.');
        if (!emoji) return reply(`Usage: \`${prefix}react-call [callId] <emoji>\``);
        const ok = call.react(emoji);
        return reply(ok ? `Sent reaction ${emoji} on \`${call.callId.slice(0, 10)}\`` : '⚠️ Reaction not available until call connects.');
    }
}

// ================= WEB SERVER (QR / PAIR CODE) =================
let latestQR = null;
let latestPairCode = null;
let isConnected = false;
let pairRequested = false;
let connectedMsgSent = false;

async function sendConnectedMessage(sock) {
    if (connectedMsgSent) return;
    connectedMsgSent = true;

    const rawId = sock.user?.id || '';
    const botNum = clean(rawId.split(':')[0].split('@')[0]) || NUMBER;
    if (!botNum) {
        connectedMsgSent = false;
        return;
    }
    const pnJid = `${botNum}@s.whatsapp.net`;
    const lidJid = sock.user?.lid ? `${clean(String(sock.user.lid).split(':')[0].split('@')[0])}@lid` : null;

    const text = uiBox('Connected', [
        {
            lines: [
                `Bot : *${config.botName}* v${config.version}`,
                `Engine : *@dnuzi/baileys* v0.2.3`,
                `Number : ${botNum}`,
                `Auto Call : ${state.autoCall ? '🟢 ON' : '🔴 OFF'}`,
                `Mode : \`${state.callMode}\` | Res : \`${state.resolution}\``,
                `DB : ${MONGODB_DB} (${mongoose.connection.readyState === 1 ? 'connected' : 'offline'})`,
                `Time : ${new Date().toLocaleString()}`,
            ],
        },
        '✅ Successfully connected to WhatsApp.\nSend *.call-menu* to see all commands.',
    ], FOOTER);

    await sleep(5000);

    for (let attempt = 1; attempt <= 4; attempt++) {
        if (activeSock !== sock || !isConnected) {
            connectedMsgSent = false;
            return;
        }
        for (const target of [pnJid, lidJid].filter(Boolean)) {
            try {
                await withTimeout(sock.sendMessage(target, { text }), 15_000);
                console.log(`📨 Connected message sent to ${target}`);
                return;
            } catch (e) {
                console.log(`⚠️ Connected message attempt ${attempt} failed (${target}):`, e.message);
            }
        }
        await sleep(4000);
    }
    connectedMsgSent = false;
}

function startServer() {
    const app = express();
    const page = (body, refresh) => `<!doctype html>${refresh ? `<meta http-equiv="refresh" content="${refresh}">` : ''}
<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="display:grid;place-items:center;height:100vh;margin:0;font-family:sans-serif;background:#0d1117;color:#fff">
<div style="text-align:center"><h2>📞 ${config.botName}</h2>${body}
<p style="opacity:.6">Engine: @dnuzi/baileys v0.2.3 • by ${config.ownerName}</p></div></body>`;

    app.get('/', (req, res) => res.json({
        name: config.botName,
        version: config.version,
        engine: '@dnuzi/baileys',
        connected: isConnected,
        autoCall: state.autoCall,
        callMode: state.callMode,
        resolution: state.resolution,
        activeCalls: voip?.calls?.length || 0,
        ringingCalls: voip?.incoming?.length || 0,
        uptime: formatUptime(),
    }));

    app.get('/qr', async (req, res) => {
        if (isConnected) return res.send(page('<h3>✅ Bot is already connected</h3>'));
        if (USE_PAIR) {
            if (!latestPairCode) return res.send(page('<h3>⏳ Waiting for pairing code...</h3>', 3));
            return res.send(page(
                `<h1 style="letter-spacing:6px">${latestPairCode}</h1>
                 <p>WhatsApp → Linked Devices → Link with phone number instead</p>`, 10));
        }
        if (!latestQR) return res.send(page('<h3>⏳ Waiting for QR...</h3>', 3));
        const img = await QRCode.toDataURL(latestQR, { margin: 2, width: 320 });
        res.send(page(`<img src="${img}" style="border-radius:12px">
                       <p>WhatsApp → Linked Devices → Link a Device</p>`, 20));
    });

    app.listen(config.port, () => console.log(`🌐 Server: http://localhost:${config.port}/qr`));
}

// ================= START BOT =================
async function start() {
    const { state: authState, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
    const { version } = await fetchLatestBaileysVersion();
    const logger = pino({ level: 'silent' });

    const sock = makeWASocket({
        version,
        logger,
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        auth: {
            creds: authState.creds,
            keys: makeCacheableSignalKeyStore(authState.keys, logger),
        },
    });
    activeSock = sock;

    if (USE_PAIR && !sock.authState.creds.registered && !pairRequested) {
        pairRequested = true;
        await sleep(3000);
        try {
            const code = await sock.requestPairingCode(NUMBER);
            latestPairCode = code?.match(/.{1,4}/g)?.join('-') || code;
            console.log('\n🔑 PAIRING CODE: ' + latestPairCode);
            console.log('→ WhatsApp → Linked Devices → Link with phone number instead\n');
        } catch (e) {
            pairRequested = false;
            console.log('Pairing code error:', e.message);
        }
    }

    sock.ev.on('creds.update', async () => {
        await saveCreds();
        debouncedSave();
    });

    sock.ev.on('messages.upsert', ({ messages }) => {
        const t0 = performance.now();
        for (const m of messages || []) {
            if (!m?.message || m.key.remoteJid === 'status@broadcast') continue;
            const id = m.key.id;
            if (id) {
                if (seenIds.has(id)) continue;
                seenIds.set(id, true);
            }
            handleCommand(sock, m, t0).catch((e) => console.log('cmd error:', e.message));
        }
    });

    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
        if (qr && !USE_PAIR) {
            latestQR = qr;
            console.log('📷 Scan this QR (or open /qr in your browser):');
            qrTerminal.generate(qr, { small: true });
        }

        if (connection === 'open') {
            isConnected = true;
            latestQR = null;
            latestPairCode = null;
            pairRequested = false;
            console.log('✅ Connected:', sock.user?.id);
            await saveSession();
            sendConnectedMessage(sock).catch(() => { });
            try {
                await setupVoip(sock);
            } catch (e) {
                console.log('❌ VoIP setup error:', e.message);
            }
        }

        if (connection === 'close') {
            isConnected = false;
            const code = lastDisconnect?.error?.output?.statusCode;
            if (code === DisconnectReason.loggedOut) {
                console.log('❌ Logged out. Deleting session...');
                pairRequested = false;
                await Session.deleteOne({ sessionId: SESSION_ID });
                fs.rmSync(SESSION_DIR, { recursive: true, force: true });
                process.exit(1);
            }
            console.log('🔄 Reconnecting...');
            setTimeout(start, 3000);
        }
    });
}

process.on('uncaughtException', (e) => console.log('Uncaught exception:', e?.message ?? e));
process.on('unhandledRejection', (e) => console.log('Unhandled rejection:', e?.message ?? e));

console.log(`🚀 ${config.botName} v${config.version} | engine: @dnuzi/baileys | login: ${USE_PAIR ? 'PAIR' : 'QR'} | db: ${MONGODB_DB}`);

await mongoose.connect(MONGODB_URI, { dbName: MONGODB_DB });
console.log(`✅ MongoDB connected (db: ${MONGODB_DB})`);
await restoreSession();
await loadSettings();
startServer();
start();
