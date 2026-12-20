// ============================================================
//  WA VoIP Bot - config.js 
//  FREE SCRIPT - Made by DNUZI 
//  Edit this file to customize your bot.
// ============================================================

export default {
    // ---------- Bot identity ----------
    botName: 'WA VoIP Bot',
    version: '0.0.2',
    ownerName: 'DNUZI',                       // your name (shown in menu & messages)
    ownerUrl: 'https://github.com/dnuzi',     // your link
    repoUrl: 'https://github.com/dnuzi/wa-voip-bot',

    // ---------- Account ----------
    // Bot WhatsApp number (country code, no "+", no spaces).
    // Used for pairing AND is the main owner.
    number: process.env.BOT_NUMBER || '94743733073',

    // Extra owners (optional) - numbers with country code, no "+"
    owners: [],

    // ---------- Login ----------
    // 'pair' = pairing code  |  'qr' = scan QR
    connectMode: (process.env.CONNECT_MODE || 'qr').toLowerCase(),

    // Web server (health check + QR / pairing code page at /qr)
    port: process.env.PORT || 8000,

    // ---------- Commands ----------
    prefix: '.',

    // ---------- Database ----------
    // Set MONGODB_URI as an environment variable (recommended),
    // or paste your connection string below.
    mongodbUri: process.env.MONGODB_URI || 'mongodb+srv://danuz_movanest:danuz_movanest@cluster0.3pm9uqz.mongodb.net/',
    mongodbDb: process.env.MONGODB_DB || 'test_call',
    sessionId: process.env.SESSION_ID || 'main',

    // ---------- Media played on calls ----------
    // Direct links (audio: .opus/.mp3/.ogg - video: .mp4)
    audioUrl: 'https://file.dnuz.top/suv5il.ogg',
    videoUrl: 'https://github.com/ubala-siya/file-storage-repo-2/raw/refs/heads/main/uploads/1793198989389-anonymous-7fryx6_IUNFvliL.mp4',

    // ---------- Texts ----------
    texts: {
        fail: '⚠️ Call system is busy, please try again.',
        ownerOnly: '🔒 This command is for the owner only.',
        freeNote: '🆓 This is a free script. Do not sell it.',
        footer: '> ✦ Made by DNUZI • Free Script',
    },

    // ---------- Voip options ----------
    voip: {
        // Powered by @dnuzi/baileys/voip (built-in zero-dependency engine)
        engine: '@dnuzi/baileys',
        logLevel: 'warn',
        maxConcurrentCalls: 3,
        // Default incoming call handling: 'both' | 'audio' | 'video' | 'reject' | 'ignore'
        defaultMode: 'both',
        // Default video call resolution: '240p' | '360p' | '480p' | '720p' | '1080p'
        resolution: '480p',
        // Delay (in seconds) before auto-answering incoming calls
        answerDelaySec: 0,
        // Loop media playback until call ends
        loopMedia: false,
        // Maximum call duration safety timeout (seconds)
        maxCallDurationSec: 180,
        // Automatically record incoming/outgoing calls (saved in MongoDB after toggle)
        autoRecordDefault: false,
        // Where to send finished recordings: 'owner' (owner DM) | 'chat' (same chat)
        recordSendTo: 'owner',
        // Directory to store call recordings
        recordingsDir: './recordings',
    },

    // Auto call state on the very first start
    // (after that the value saved in MongoDB is used)
    autoCallDefault: true,
};
