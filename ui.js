// ============================================================
//  Fast UI & Interactive Buttons Helper
//  Native Flow quick_reply buttons, dropdown lists, TTLCache
// ============================================================

import { generateWAMessageFromContent, proto, getContentType } from '@dnuzi/baileys';

// Exact native_flow biz node for WhatsApp interactive buttons
export const UI_NODES = [{
    tag: 'biz',
    attrs: {},
    content: [{
        tag: 'interactive',
        attrs: { type: 'native_flow', v: '1' },
        content: [{ tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }],
    }],
}];

// Bounded Map-based cache with TTL expiry (fast duplicate guard, zero leaks)
export class TTLCache {
    constructor(ttlMs = 300_000, max = 1000) {
        this.ttl = ttlMs;
        this.max = max;
        this.m = new Map();
    }
    get(k) {
        const e = this.m.get(k);
        if (!e) return undefined;
        if (e.exp < Date.now()) {
            this.m.delete(k);
            return undefined;
        }
        return e.v;
    }
    set(k, v) {
        if (this.max <= 0) return true;
        this.m.delete(k);
        while (this.m.size >= this.max) {
            this.m.delete(this.m.keys().next().value);
        }
        this.m.set(k, { v, exp: Date.now() + this.ttl });
        return true;
    }
    has(k) {
        return this.get(k) !== undefined;
    }
    delete(k) {
        return this.m.delete(k);
    }
    clear() {
        this.m.clear();
    }
    get size() {
        return this.m.size;
    }
}

export function withTimeout(promise, ms = 12_000) {
    let t;
    return Promise.race([
        promise,
        new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`timed out after ${ms}ms`)), ms); }),
    ]).finally(() => clearTimeout(t));
}

// Styled rounded frame (fast, zero regex bloat)
export const frame = (lines) =>
    lines.map((l, i) => `${i === lines.length - 1 ? '╰' : i === 0 ? '╭' : '┊'}  ▸  ${l}`).join('\n');

export const spaced = (t) =>
    t.length <= 24 && /^[\x20-\x7e]+$/.test(t)
        ? t.toUpperCase().split(/\s+/).map((w) => [...w].join(' ')).join('  ')
        : t;

export function uiBox(title, sections, footer = '') {
    const blocks = sections.filter(Boolean).map((sec) => {
        if (typeof sec === 'string') return sec;
        const head = sec.title ? `> _${sec.title}_\n` : '';
        return head + frame(sec.lines.filter(Boolean));
    });
    return [
        title && `〹  *${spaced(title)}*`,
        ...blocks,
        footer && `> _${footer}_`,
    ].filter(Boolean).join('\n\n');
}

// Extract text OR interactive button / list reply ID from any WhatsApp message
export function getBody(m) {
    const msg = m?.message;
    if (!msg) return '';
    const mtype = getContentType(msg);
    switch (mtype) {
        case 'conversation':
            return msg.conversation || '';
        case 'extendedTextMessage':
            return msg.extendedTextMessage?.text || '';
        case 'imageMessage':
            return msg.imageMessage?.caption || '';
        case 'videoMessage':
            return msg.videoMessage?.caption || '';
        case 'documentMessage':
            return msg.documentMessage?.caption || '';
        case 'interactiveResponseMessage':
            try {
                const params = JSON.parse(msg.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson || '{}');
                return params?.id || '';
            } catch {
                return '';
            }
        case 'templateButtonReplyMessage':
            return msg.templateButtonReplyMessage?.selectedId || '';
        case 'buttonsResponseMessage':
            return msg.buttonsResponseMessage?.selectedButtonId || '';
        case 'listResponseMessage':
            return msg.listResponseMessage?.singleSelectReply?.selectedRowId || '';
        case 'messageContextInfo':
            return (
                msg.buttonsResponseMessage?.selectedButtonId ||
                msg.listResponseMessage?.singleSelectReply?.selectedRowId ||
                ''
            );
        case 'viewOnceMessage':
        case 'viewOnceMessageV2':
        case 'ephemeralMessage': {
            const inner = msg[mtype]?.message;
            const t = inner && getContentType(inner);
            return t ? (inner[t]?.caption || inner[t]?.text || (t === 'conversation' ? inner.conversation : '')) : '';
        }
        default:
            return '';
    }
}

function buildNativeButton(btn) {
    const display_text = String(btn.label || btn.text || '').slice(0, 40);
    if (btn.url) {
        return {
            name: 'cta_url',
            buttonParamsJson: JSON.stringify({ display_text, url: btn.url, merchant_url: btn.url }),
        };
    }
    if (btn.copy) {
        return {
            name: 'cta_copy',
            buttonParamsJson: JSON.stringify({ display_text, copy_code: String(btn.copy) }),
        };
    }
    return {
        name: 'quick_reply',
        buttonParamsJson: JSON.stringify({ display_text, id: String(btn.id) }),
    };
}

/**
 * Send 1–3 interactive nativeFlow buttons (quick_reply / cta_url / cta_copy).
 * Falls back gracefully to plain text if relay fails.
 */
export async function sendButtons(sock, chat, { body, footer = '', buttons = [], quoted } = {}) {
    try {
        const msg = generateWAMessageFromContent(
            chat,
            proto.Message.fromObject({
                interactiveMessage: {
                    body: { text: body },
                    footer: { text: footer },
                    nativeFlowMessage: {
                        buttons: buttons.slice(0, 3).map(buildNativeButton),
                        messageParamsJson: '',
                    },
                },
            }),
            { userJid: sock.user?.id, ...(quoted && { quoted }) }
        );
        await withTimeout(sock.relayMessage(chat, msg.message, { messageId: msg.key.id, additionalNodes: UI_NODES }), 12_000);
        return msg;
    } catch (e) {
        console.log('⚠️ sendButtons fallback to text:', e.message);
        const hint = buttons.filter((b) => b.id).map((b) => `• ${b.label}: \`${b.id}\``).join('\n');
        return sock.sendMessage(chat, { text: [body, hint, footer && `> _${footer}_`].filter(Boolean).join('\n\n') }, quoted ? { quoted } : undefined);
    }
}

/**
 * Send an interactive nativeFlow single_select dropdown list (works on WhatsApp
 * mobile + Web/Desktop, matching sendButtons transport).
 * Falls back gracefully to plain text if relay fails.
 */
export async function sendList(sock, chat, { title = '', body = '', buttonText = '〹 Select Option', footer = '', sections = [], quoted } = {}) {
    try {
        const selectParams = {
            title: String(buttonText || '〹 Select Option').slice(0, 40),
            sections: sections.map((s) => ({
                title: `〹  ${s.title}`.slice(0, 60),
                rows: (s.rows || []).map((r) => ({
                    header: r.header ? String(r.header).slice(0, 40) : '',
                    title: `▸  ${r.title}`.slice(0, 70),
                    description: String(r.description || '').slice(0, 72),
                    id: String(r.id),
                })),
            })),
        };

        const interactiveMessage = {
            body: { text: body },
            footer: { text: footer },
            nativeFlowMessage: {
                buttons: [{
                    name: 'single_select',
                    buttonParamsJson: JSON.stringify(selectParams),
                }],
                messageParamsJson: '',
            },
        };
        if (title) {
            interactiveMessage.header = {
                title: `〹  ${title}`.slice(0, 60),
                hasMediaAttachment: false,
            };
        }

        const msg = generateWAMessageFromContent(
            chat,
            proto.Message.fromObject({ interactiveMessage }),
            { userJid: sock.user?.id, ...(quoted && { quoted }) }
        );
        await withTimeout(sock.relayMessage(chat, msg.message, { messageId: msg.key.id, additionalNodes: UI_NODES }), 12_000);
        return msg;
    } catch (e) {
        console.log('⚠️ sendList fallback to text:', e.message);
        const listText = sections
            .map((s) => `*${s.title}*\n` + (s.rows || []).map((r) => `• ${r.title}: \`${r.id}\``).join('\n'))
            .join('\n\n');
        return sock.sendMessage(
            chat,
            { text: [body, listText, footer && `> _${footer}_`].filter(Boolean).join('\n\n') },
            quoted ? { quoted } : undefined
        );
    }
}
