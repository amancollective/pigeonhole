// Made from src/ by scripts/build.mjs. Don't edit this copy; run "npm run build".
(function () {
'use strict';
var mods = {};
mods.mime = (function () {
// Reading and writing email messages (MIME, RFC 5322 and friends).
// parse() turns a raw message into headers, text, HTML and attachments; build() makes
// a message to send. Both work in Node and in the browser.

const enc = new TextEncoder();

/** Bytes from a string (as UTF-8), or the same bytes. */
function bytes(x) {
  if (x instanceof Uint8Array) return x;
  if (typeof x === 'string') return enc.encode(x);
  if (x && x.buffer) return new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
  throw new Error('Expected text or bytes.');
}

/** Bytes as a "binary" string, one char per byte, so byte offsets stay put. */
function latin(b) {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192));
  return s;
}
const fromLatin = (s) => { const b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i) & 255; return b; };

function decodeText(b, charset = 'utf-8') {
  let cs = String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  if (cs === 'us-ascii' || cs === 'ascii') cs = 'utf-8';
  try { return new TextDecoder(cs).decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}

function b64decode(s) {
  const clean = String(s).replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.replace(/=+$/, '');
  const bin = atob(pad + '==='.slice((pad.length + 3) % 4));
  return fromLatin(bin);
}
function b64encode(b, { url = false } = {}) {
  const s = btoa(latin(bytes(b)));
  return url ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
}

function qpDecode(s) {
  const out = [];
  const t = String(s).replace(/=\r?\n/g, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; } else out.push(t.charCodeAt(i) & 255);
  }
  return new Uint8Array(out);
}

/** Decodes =?charset?B?...?= and =?charset?Q?...?= words in a header. */
function decodeWords(s) {
  return String(s ?? '')
    .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([bBqQ])\?([^?]*)\?=/g, (_, cs, kind, text) => {
      const b = kind.toUpperCase() === 'B' ? b64decode(text) : qpDecode(text.replace(/_/g, ' '));
      return decodeText(b, cs);
    });
}

/** Headers as a list of [name, value], unfolded. */
function parseHeaders(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1][1] += ' ' + line.trim();
    else { const i = line.indexOf(':'); if (i > 0) out.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]); }
  }
  return out;
}
const header = (list, name) => list.find((h) => h[0] === name)?.[1] ?? '';

/** "text/plain; charset=utf-8; name=\"a.txt\"" gives { value: 'text/plain', params: { charset, name } }. */
function parseParams(v) {
  const parts = [];
  let cur = '', q = false;
  for (const ch of String(v ?? '')) {
    if (ch === '"') q = !q;
    if (ch === ';' && !q) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  const params = {};
  const star = {};
  for (const p of parts.slice(1)) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    let k = p.slice(0, i).trim().toLowerCase();
    let val = p.slice(i + 1).trim().replace(/^"|"$/g, '').replace(/\\(.)/g, '$1');
    // RFC 2231: name*=utf-8''r%C3%A9sum%C3%A9.pdf, and name*0*=..., name*1*=...
    const m = k.match(/^([^*]+)\*(\d+)?(\*)?$/);
    if (m) { (star[m[1]] ??= []).push({ n: Number(m[2] ?? 0), val, encoded: Boolean(m[3]) || (m[2] === undefined) }); continue; }
    params[k] = decodeWords(val);
  }
  for (const [k, list] of Object.entries(star)) {
    list.sort((a, b) => a.n - b.n);
    let cs = 'utf-8';
    const bytesOut = [];
    list.forEach((p, i) => {
      let v = p.val;
      if (i === 0 && p.encoded && /^[^']*'[^']*'/.test(v)) { cs = v.split("'")[0] || 'utf-8'; v = v.split("'").slice(2).join("'"); }
      if (p.encoded) { for (let j = 0; j < v.length; j++) { if (v[j] === '%' && /^[0-9A-Fa-f]{2}$/.test(v.slice(j + 1, j + 3))) { bytesOut.push(parseInt(v.slice(j + 1, j + 3), 16)); j += 2; } else bytesOut.push(v.charCodeAt(j) & 255); } } else for (const c of enc.encode(v)) bytesOut.push(c);
    });
    params[k] = decodeText(new Uint8Array(bytesOut), cs);
  }
  return { value: parts[0].trim().toLowerCase(), params };
}

/** Addresses in a header: [{ name, address }]. */
function parseAddresses(v) {
  const text = decodeWords(v);
  const out = [];
  let cur = '', q = false, angle = 0;
  const push = () => {
    const s = cur.trim();
    cur = '';
    if (!s) return;
    const m = s.match(/^(.*?)<\s*([^>]*)\s*>\s*$/);
    if (m) out.push({ name: m[1].trim().replace(/^"|"$/g, '').replace(/\\(.)/g, '$1').trim(), address: m[2].trim().toLowerCase() });
    else if (s.includes('@')) out.push({ name: '', address: s.replace(/\(.*?\)/g, '').trim().toLowerCase() });
  };
  for (const ch of text) {
    if (ch === '"') q = !q;
    if (!q && ch === '<') angle++;
    if (!q && ch === '>') angle--;
    if (ch === ',' && !q && angle <= 0) push(); else if (ch === ':' && !q && angle <= 0 && !cur.includes('@')) cur = ''; else if (ch === ';' && !q && angle <= 0) push(); else cur += ch;
  }
  push();
  return out;
}

function decodeBody(raw, cte) {
  const t = String(cte ?? '').toLowerCase();
  if (t === 'base64') return b64decode(latin(raw));
  if (t === 'quoted-printable') return qpDecode(latin(raw));
  return raw;
}

function splitHead(b) {
  const s = latin(b);
  let i = s.indexOf('\r\n\r\n'), skip = 4;
  const j = s.indexOf('\n\n');
  if (i < 0 || (j >= 0 && j < i)) { i = j; skip = 2; }
  if (i < 0) return { head: s, body: new Uint8Array(0) };
  return { head: s.slice(0, i), body: b.subarray(i + skip) };
}

/** Parses a raw message. Attachments come without their bytes unless withContent is set. */
function parse(raw, { withContent = false } = {}) {
  const b = bytes(raw);
  const msg = { headers: [], text: '', html: '', attachments: [], parts: [] };
  const walk = (part, path) => {
    const { head, body } = splitHead(part);
    const headers = parseHeaders(head);
    if (!path) msg.headers = headers;
    const ct = parseParams(header(headers, 'content-type') || 'text/plain');
    const disp = parseParams(header(headers, 'content-disposition'));
    if (ct.value.startsWith('multipart/') && ct.params.boundary) {
      const parts = splitMultipart(body, ct.params.boundary);
      if (ct.value === 'multipart/report') msg.report = ct.params['report-type'] ?? '';
      parts.forEach((p, i) => walk(p, path ? `${path}.${i + 1}` : String(i + 1)));
      return;
    }
    const id = path || '1';
    const data = decodeBody(body, header(headers, 'content-transfer-encoding'));
    const filename = disp.params.filename || ct.params.name || '';
    const isAttachment = disp.value === 'attachment' || (filename && !ct.value.startsWith('text/')) || (!ct.value.startsWith('text/') && ct.value !== 'message/delivery-status' && ct.value !== 'message/rfc822' && !ct.value.startsWith('multipart/'));
    msg.parts.push({ id, type: ct.value });
    if (ct.value === 'message/delivery-status') { msg.deliveryStatus = decodeText(data, 'utf-8'); return; }
    if (!isAttachment && ct.value === 'text/plain' && !msg.text) { msg.text = decodeText(data, ct.params.charset); return; }
    if (!isAttachment && ct.value === 'text/html' && !msg.html) { msg.html = decodeText(data, ct.params.charset); return; }
    if (!isAttachment && ct.value.startsWith('text/')) return;
    const a = { id, filename: filename || `part-${id}`, contentType: ct.value, size: data.length, inline: disp.value === 'inline', contentId: header(headers, 'content-id').replace(/^<|>$/g, '') || undefined };
    if (withContent) a.content = data;
    msg.attachments.push(a);
  };
  walk(b, '');
  const h = (n) => header(msg.headers, n);
  msg.subject = decodeWords(h('subject'));
  msg.from = parseAddresses(h('from'))[0] ?? null;
  msg.to = parseAddresses(h('to'));
  msg.cc = parseAddresses(h('cc'));
  msg.replyTo = parseAddresses(h('reply-to'));
  const when = Date.parse(h('date'));
  msg.date = Number.isNaN(when) ? null : new Date(when).toISOString();
  msg.messageId = h('message-id').replace(/[<>\s]/g, '') || null;
  msg.inReplyTo = (h('in-reply-to').match(/<([^>]+)>/) ?? [])[1] ?? (h('in-reply-to').trim() || null);
  msg.references = [...h('references').matchAll(/<([^>]+)>/g)].map((m) => m[1]);
  msg.text = msg.text.replace(/\r\n/g, '\n');
  if (!msg.text && msg.html) msg.text = htmlToText(msg.html);
  return msg;
}

function splitMultipart(body, boundary) {
  const s = latin(body);
  const dash = `--${boundary}`;
  const out = [];
  let i = s.indexOf(dash);
  while (i >= 0) {
    let start = i + dash.length;
    if (s.startsWith('--', start)) break;
    if (s[start] === '\r') start++;
    if (s[start] === '\n') start++;
    let end = s.indexOf(`\n${dash}`, start);
    if (end < 0) { out.push(body.subarray(start)); break; }
    const partEnd = s[end - 1] === '\r' ? end - 1 : end;
    out.push(body.subarray(start, partEnd));
    i = end + 1;
  }
  return out;
}

/** Plain text from HTML, good enough for a preview. */
function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The first line or so of a message, for lists. */
function snippet(msg, n = 140) {
  const t = String(msg.text || '').replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}

/** If the message is a bounce, what bounced: { recipient, status, reason } or null. */
function bounce(msg) {
  const fromDaemon = /mailer-daemon|postmaster/i.test(msg.from?.address ?? '');
  if (msg.report !== 'delivery-status' && !(fromDaemon && /undeliver|delivery status|failure|returned/i.test(msg.subject))) return null;
  const ds = msg.deliveryStatus ?? '';
  const recipient = ((ds.match(/Final-Recipient:\s*[^;]*;\s*(\S+)/i) ?? ds.match(/Original-Recipient:\s*[^;]*;\s*(\S+)/i) ?? [])[1] ?? (msg.text.match(/<?([^\s<>]+@[^\s<>]+)>?/) ?? [])[1] ?? '').toLowerCase();
  const action = (ds.match(/Action:\s*(\S+)/i) ?? [])[1]?.toLowerCase() ?? 'failed';
  if (action === 'delayed' || action === 'delivered' || action === 'relayed') return null;
  const status = (ds.match(/Status:\s*([0-9.]+)/i) ?? [])[1] ?? '';
  const reason = ((ds.match(/Diagnostic-Code:\s*[^;]*;\s*(.+)/i) ?? [])[1] ?? '').trim();
  return { recipient, status, reason, hard: status.startsWith('5') || !status };
}

/* ------------------------------------------------------------ writing */

const needsWord = (s) => /[^\x20-\x7e]/.test(s);
function encodeWord(s) {
  if (!needsWord(s)) return s;
  // Split into chunks so no encoded word goes over 75 characters.
  const out = [];
  let cur = '';
  for (const ch of s) { if (enc.encode(cur + ch).length > 45) { out.push(cur); cur = ''; } cur += ch; }
  if (cur) out.push(cur);
  return out.map((c) => `=?UTF-8?B?${b64encode(c)}?=`).join(' ');
}

function formatAddress(a) {
  if (typeof a === 'string') a = /</.test(a) ? parseAddresses(a)[0] ?? { address: a } : { address: a };
  const address = String(a.address ?? '').trim();
  if (!/^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/.test(address)) throw new Error(`"${address}" isn't an email address.`);
  if (!a.name) return address;
  const name = needsWord(a.name) ? encodeWord(a.name) : /[(),.:;<>@[\]"\\]/.test(a.name) ? `"${a.name.replace(/["\\]/g, '\\$&')}"` : a.name;
  return `${name} <${address}>`;
}

function qpEncode(text) {
  const b = enc.encode(text.replace(/\r?\n/g, '\r\n'));
  let out = '', line = '';
  const flush = (soft) => { out += line + (soft ? '=\r\n' : ''); line = ''; };
  for (let i = 0; i < b.length; i++) {
    const c = b[i];
    if (c === 13 && b[i + 1] === 10) { if (/[ \t]$/.test(line)) { const last = line.slice(-1); line = line.slice(0, -1) + (last === ' ' ? '=20' : '=09'); } out += line + '\r\n'; line = ''; i++; continue; }
    const t = (c >= 33 && c <= 126 && c !== 61) || c === 32 || c === 9 ? String.fromCharCode(c) : '=' + c.toString(16).toUpperCase().padStart(2, '0');
    if (line.length + t.length > 75) flush(true);
    line += t;
  }
  return out + line;
}
const fold64 = (s) => s.replace(/(.{76})/g, '$1\r\n');
const boundary = () => `ph_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

/** Makes a message to send. Returns { raw, messageId, recipients }. */
function build({ from, to = [], cc = [], bcc = [], replyTo, subject = '', text = '', html = '', inReplyTo, references = [], attachments = [], date = new Date(), domain, headers = {} }) {
  const list = (x) => (Array.isArray(x) ? x : x ? [x] : []);
  const fromA = typeof from === 'string' ? (/</.test(from) ? parseAddresses(from)[0] : { address: from }) : from;
  const dom = domain || String(fromA?.address ?? '').split('@')[1] || 'localhost';
  const messageId = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 12)}@${dom}`;
  const h = [
    ['From', formatAddress(fromA)],
    list(to).length ? ['To', list(to).map(formatAddress).join(', ')] : null,
    list(cc).length ? ['Cc', list(cc).map(formatAddress).join(', ')] : null,
    replyTo ? ['Reply-To', list(replyTo).map(formatAddress).join(', ')] : null,
    ['Subject', encodeWord(String(subject).replace(/[\r\n]+/g, ' '))],
    ['Date', date.toUTCString().replace('GMT', '+0000')],
    ['Message-ID', `<${messageId}>`],
    inReplyTo ? ['In-Reply-To', `<${String(inReplyTo).replace(/[<>]/g, '')}>`] : null,
    inReplyTo || references.length ? ['References', [...references, ...(inReplyTo ? [inReplyTo] : [])].filter((v, i, a) => a.indexOf(v) === i).map((r) => `<${String(r).replace(/[<>]/g, '')}>`).join(' ')] : null,
    ['MIME-Version', '1.0'],
    ...Object.entries(headers).filter(([k]) => /^X-[A-Za-z0-9-]+$/.test(k)).map(([k, v]) => [k, String(v).replace(/[\r\n]+/g, ' ')]),
  ].filter(Boolean);
  const textPart = (type, body) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${qpEncode(body)}`;
  let body;
  if (text && html) { const bd = boundary(); body = { type: `multipart/alternative; boundary="${bd}"`, content: `--${bd}\r\n${textPart('text/plain', text)}\r\n--${bd}\r\n${textPart('text/html', html)}\r\n--${bd}--` }; } else body = { part: textPart(html ? 'text/html' : 'text/plain', html || text) };
  let out;
  if (attachments.length) {
    const bd = boundary();
    const first = body.part ?? `Content-Type: ${body.type}\r\n\r\n${body.content}`;
    const files = attachments.map((a) => {
      const name = String(a.filename || 'file').replace(/[\r\n"]/g, '');
      const n = needsWord(name) ? `filename*=utf-8''${encodeURIComponent(name)}` : `filename="${name}"`;
      return `--${bd}\r\nContent-Type: ${a.contentType || 'application/octet-stream'}\r\nContent-Disposition: attachment; ${n}\r\nContent-Transfer-Encoding: base64\r\n\r\n${fold64(b64encode(a.content))}`;
    });
    out = `${h.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\nContent-Type: multipart/mixed; boundary="${bd}"\r\n\r\n--${bd}\r\n${first}\r\n${files.join('\r\n')}\r\n--${bd}--\r\n`;
  } else if (body.part) out = `${h.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n${body.part}\r\n`;
  else out = `${h.map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\nContent-Type: ${body.type}\r\n\r\n${body.content}\r\n`;
  const recipients = [...list(to), ...list(cc), ...list(bcc)].map((a) => (typeof a === 'string' ? (/</.test(a) ? parseAddresses(a)[0]?.address ?? a : a) : a.address).trim().toLowerCase());
  if (!recipients.length) throw new Error('Add at least one recipient.');
  for (const r of list(bcc)) formatAddress(r);
  return { raw: out, messageId, recipients };
}

return { bytes, decodeText, b64decode, b64encode, qpDecode, decodeWords, parseHeaders, parseParams, parseAddresses, parse, htmlToText, snippet, bounce, encodeWord, formatAddress, build };
})();
mods.crypto = (function () {
// Random ids, hashes, webhook signatures, and sealing account secrets, with WebCrypto,
// so the same code runs in Node and in the browser demo.
const subtle = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

const ABC = 'abcdefghijklmnopqrstuvwxyz0123456789';
/** A random id such as acc_k3j9x2m1q8w4. */
function newId(prefix, n = 12) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  return prefix + Array.from(a, (b) => ABC[b % 36]).join('');
}
/** A long random secret, as URL-safe base64. */
function newSecret(n = 32) {
  const a = new Uint8Array(n);
  globalThis.crypto.getRandomValues(a);
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function sha256Hex(text) { return hex(await subtle().digest('SHA-256', enc.encode(String(text)))); }

async function hmacHex(secret, text) {
  const key = await subtle().importKey('raw', enc.encode(String(secret)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await subtle().sign('HMAC', key, enc.encode(String(text))));
}

/** The Pigeonhole-Signature header for a webhook body: t=<seconds>,v1=<hex HMAC of "t.body">. */
async function signWebhook(secret, body, seconds) {
  return `t=${seconds},v1=${await hmacHex(secret, `${seconds}.${body}`)}`;
}

/** Checks a Pigeonhole-Signature header, for your app. Rejects signatures older than toleranceSeconds. */
async function verifyWebhook(secret, body, header, { now = Date.now(), toleranceSeconds = 300 } = {}) {
  const parts = Object.fromEntries(String(header ?? '').split(',').map((p) => p.trim().split('=')));
  const t = Number(parts.t);
  if (!t || !parts.v1 || Math.abs(now / 1000 - t) > toleranceSeconds) return false;
  const want = await hmacHex(secret, `${t}.${body}`);
  if (want.length !== parts.v1.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}

const b64 = (u8) => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Seals and opens account secrets (passwords, OAuth tokens) with AES-256-GCM. */
async function sealer(secret) {
  const raw = await subtle().digest('SHA-256', enc.encode(`pigeonhole-accounts:${secret}`));
  const key = await subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(obj) {
      const iv = new Uint8Array(12);
      globalThis.crypto.getRandomValues(iv);
      const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
      return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
    },
    async open(sealed) {
      const [v, iv, ct] = String(sealed ?? '').split('.');
      if (v !== 'v1') throw new Error('This account\'s secrets are in a format Pigeonhole doesn\'t know.');
      try {
        const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv) }, key, unb64(ct));
        return JSON.parse(new TextDecoder().decode(pt));
      } catch { throw new Error('Pigeonhole couldn\'t open this account\'s secrets. Was PIGEONHOLE_SECRET changed?'); }
    },
  };
}

return { newId, newSecret, sha256Hex, hmacHex, signWebhook, verifyWebhook, sealer };
})();
mods.store = (function () {
// Accounts, API keys, webhooks, sync state and logs, kept in one JSON file (or in memory,
// for the demo). Messages aren't kept: Pigeonhole reads them from the provider each time.
const { newId } = mods.crypto;

class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { logs: 500, sent: 5000, deliveries: 1000, events: 200 };

class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, accounts: [], keys: [], webhooks: [], deliveries: [], events: [], sent: [], logs: [], oauth: {}, ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso() { return new Date(this.now()).toISOString(); }

  get accounts() { return this.data.accounts; }
  account(id) {
    const a = this.data.accounts.find((x) => x.id === id);
    if (!a) throw new InputError(`There's no account ${id}.`, 404);
    return a;
  }
  accountByEmail(email) { return this.data.accounts.find((x) => x.email === String(email).toLowerCase()) ?? null; }
  addAccount(a) {
    const acc = { id: newId('acc_'), createdAt: this.iso(), status: 'connecting', lastError: null, lastSync: null, sync: {}, ...a, email: String(a.email).toLowerCase() };
    this.data.accounts.push(acc);
    this.save();
    return acc;
  }
  updateAccount(id, patch) { Object.assign(this.account(id), patch); this.save(); return this.account(id); }
  removeAccount(id) { this.account(id); this.data.accounts = this.data.accounts.filter((x) => x.id !== id); this.save(); }

  get keys() { return this.data.keys; }
  addKey(k) { const key = { id: newId('key_'), createdAt: this.iso(), lastUsed: null, ...k }; this.data.keys.push(key); this.save(); return key; }
  removeKey(id) { if (!this.data.keys.some((k) => k.id === id)) throw new InputError('That key isn\'t here any more.', 404); this.data.keys = this.data.keys.filter((k) => k.id !== id); this.save(); }

  get webhooks() { return this.data.webhooks; }
  webhook(id) { const w = this.data.webhooks.find((x) => x.id === id); if (!w) throw new InputError('That webhook isn\'t here any more.', 404); return w; }
  addWebhook(w) { const hook = { id: newId('wh_'), createdAt: this.iso(), enabled: true, ...w }; this.data.webhooks.push(hook); this.save(); return hook; }
  removeWebhook(id) { this.webhook(id); this.data.webhooks = this.data.webhooks.filter((x) => x.id !== id); this.data.deliveries = this.data.deliveries.filter((d) => d.webhook !== id); this.save(); }

  /** Events are kept for a while, so you can see them in the dashboard and fetch them with GET /v1/events. */
  addEvent(e) {
    const ev = { id: newId('evt_'), createdAt: this.iso(), ...e };
    this.data.events.unshift(ev);
    if (this.data.events.length > MAX.events) this.data.events.length = MAX.events;
    for (const w of this.data.webhooks) {
      if (!w.enabled || !(w.events.includes('*') || w.events.includes(ev.type))) continue;
      if (w.accounts?.length && !w.accounts.includes(ev.account)) continue;
      this.data.deliveries.push({ id: newId('dl_'), webhook: w.id, event: ev.id, attempts: 0, nextAt: this.now(), status: 'pending', lastError: null, lastStatus: null });
    }
    if (this.data.deliveries.length > MAX.deliveries) this.data.deliveries.splice(0, this.data.deliveries.length - MAX.deliveries);
    this.save();
    return ev;
  }
  event(id) { return this.data.events.find((e) => e.id === id) ?? null; }

  /** Message-IDs Pigeonhole sent, so a reply can be spotted. */
  rememberSent(messageId, account, extra = {}) {
    this.data.sent.unshift({ messageId: String(messageId).replace(/[<>]/g, ''), account, at: this.iso(), ...extra });
    if (this.data.sent.length > MAX.sent) this.data.sent.length = MAX.sent;
    this.save();
  }
  sentMatch(ids) {
    const want = new Set(ids.filter(Boolean).map((x) => String(x).replace(/[<>]/g, '')));
    return this.data.sent.find((s) => want.has(s.messageId)) ?? null;
  }

  log(level, provider, account, text) {
    this.data.logs.unshift({ at: this.iso(), level, provider, account, text: String(text).slice(0, 500) });
    if (this.data.logs.length > MAX.logs) this.data.logs.length = MAX.logs;
    this.save();
  }
}

/** Keeps the store in pigeonhole.json in a folder. Writes are gathered for a second. */
async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pigeonhole.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}

return { InputError, Store, fileStore };
})();
mods.shape = (function () {
// The one shape every provider's messages come back in.
const { parse, snippet: snip, bounce } = mods.mime;

class ProviderError extends Error {
  constructor(message, { status, code, retryable = false } = {}) { super(message); this.name = 'ProviderError'; this.status = status; this.code = code; this.retryable = retryable; }
}

const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => decodeURIComponent(escape(atob(String(s).replace(/-/g, '+').replace(/_/g, '/'))));

/** A message id for the API: the account, then the provider's own reference. */
const messageId = (accountId, ref) => `${accountId}~${b64u(ref)}`;
function splitId(id) {
  const m = String(id ?? '').match(/^(acc_[a-z0-9]+)~([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try { return { account: m[1], ref: unb64u(m[2]) }; } catch { return null; }
}

/** The summary shape, from a parsed message (headers at least). */
function summary(account, ref, p, { unread = false, folder = null, threadId = null, date = null, snippet = null, size = null } = {}) {
  return {
    id: messageId(account.id, ref),
    account: account.email,
    accountId: account.id,
    provider: account.provider,
    folder,
    threadId,
    from: p.from ?? null,
    to: p.to ?? [],
    cc: p.cc ?? [],
    subject: p.subject ?? '',
    date: p.date ?? date,
    unread,
    snippet: snippet ?? (p.text ? snip(p) : null),
    messageId: p.messageId ?? null,
    inReplyTo: p.inReplyTo ?? null,
    size,
  };
}

/** The full shape: the summary with text, HTML and the attachments' details. */
function full(account, ref, raw, extra = {}) {
  const p = parse(raw);
  const s = summary(account, ref, p, extra);
  return {
    ...s,
    snippet: snip(p),
    replyTo: p.replyTo,
    references: p.references,
    text: p.text,
    html: p.html || null,
    attachments: p.attachments.map((a) => ({ id: a.id, filename: a.filename, contentType: a.contentType, size: a.size, inline: a.inline, contentId: a.contentId })),
    bounce: bounce(p),
  };
}

return { ProviderError, messageId, splitId, summary, full };
})();
mods.http = (function () {
// JSON over HTTP for the Gmail and Microsoft Graph APIs: waits and tries again when the
// provider says to slow down, and turns errors into plain words.
const { ProviderError } = mods.shape;

async function request(f, url, { method = 'GET', headers = {}, body, label = 'provider', log = () => {}, tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), raw = false } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new ProviderError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60);
      log('warn', `throttled, retry in ${wait}s`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 204) return null;
    if (raw && res.ok) return new Uint8Array(await res.arrayBuffer());
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data ?? text;
    const msg = data?.error?.message ?? data?.error_description ?? (typeof data?.error === 'string' ? data.error : '') ?? '';
    if (res.status === 401) throw new ProviderError(`${label} didn't accept the sign-in. The account may need to be connected again.`, { status: 401, code: 'AUTH' });
    if (res.status === 404) throw new ProviderError(`${label} has no such message or folder.`, { status: 404, code: 'NOT_FOUND' });
    throw new ProviderError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { status: res.status, retryable: res.status >= 500 || res.status === 429 });
  }
}

return { request };
})();
mods.oauth = (function () {
// Signing in with Google and Microsoft (OAuth 2.0, authorization code flow), and keeping
// the access token fresh. You register your own app with each, and give Pigeonhole its
// client id and secret; see the README.
const { request } = mods.http;
const { ProviderError } = mods.shape;

const PROVIDERS = {
  gmail: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/gmail.modify', 'openid', 'email'],
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  microsoft: {
    label: 'Microsoft',
    authorize: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    scopes: ['offline_access', 'https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/User.Read'],
    extra: { prompt: 'select_account' },
  },
};

const tenant = (u, cfg) => u.replace('{tenant}', encodeURIComponent(cfg.tenant || 'common'));

/** The address to send someone to, to connect an account. */
function authorizeUrl(kind, cfg, { state, redirectUri, loginHint }) {
  const p = PROVIDERS[kind];
  if (!cfg?.clientId) throw new ProviderError(`Set up a ${p.label} app first: add its client id and secret in the settings. The README says how.`, { status: 409, code: 'NO_APP' });
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: p.scopes.join(' '), state, ...p.extra });
  if (loginHint) q.set('login_hint', loginHint);
  return `${tenant(p.authorize, cfg)}?${q}`;
}

async function tokenCall(kind, cfg, params, f) {
  const p = PROVIDERS[kind];
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret ?? '', ...params });
  try {
    const t = await request(f, tenant(p.token, cfg), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), label: p.label, tries: 2 });
    if (!t?.access_token) throw new ProviderError(`${p.label} didn't send an access token.`);
    return t;
  } catch (e) {
    if (e.status === 400 || e.status === 401) throw new ProviderError(`${p.label} turned down the sign-in. ${/invalid_grant|expired|revoked/i.test(e.message) ? 'Access was removed or has run out, so connect the account again.' : e.message.replace(/^.*?said: \d+\s*/, '')}`.trim(), { status: 401, code: 'AUTH' });
    throw e;
  }
}

/** Swaps the code from the redirect for tokens. */
async function exchange(kind, cfg, { code, redirectUri }, f = globalThis.fetch, now = Date.now()) {
  const t = await tokenCall(kind, cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f);
  if (!t.refresh_token) throw new ProviderError(`${PROVIDERS[kind].label} didn't send a refresh token, so Pigeonhole couldn't keep the account connected. Remove Pigeonhole from the account's connected apps and try again.`, { status: 401, code: 'AUTH' });
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + (Number(t.expires_in) || 3600) * 1000 };
}

/** A token getter that refreshes a minute before the token runs out, and saves new tokens. */
function tokens(kind, cfg, secrets, { save, f = globalThis.fetch, now = () => Date.now() } = {}) {
  let inflight = null;
  return async function accessToken(force = false) {
    if (!force && secrets.accessToken && secrets.expiresAt > now() + 60e3) return secrets.accessToken;
    inflight ??= (async () => {
      const t = await tokenCall(kind, cfg, { grant_type: 'refresh_token', refresh_token: secrets.refreshToken }, f);
      secrets.accessToken = t.access_token;
      secrets.expiresAt = now() + (Number(t.expires_in) || 3600) * 1000;
      if (t.refresh_token) secrets.refreshToken = t.refresh_token;
      await save?.(secrets);
      return secrets.accessToken;
    })().finally(() => { inflight = null; });
    return inflight;
  };
}

return { PROVIDERS, authorizeUrl, exchange, tokens };
})();
mods.core = (function () {
// Pigeonhole itself: accounts, the one message API over every provider, checking for new
// mail, and webhooks to your app. The server and the demo both use this.
const { InputError } = mods.store;
const { newId, newSecret, sha256Hex, sealer, signWebhook } = mods.crypto;
const { build, b64decode, parse } = mods.mime;
const { splitId, ProviderError } = mods.shape;
const { authorizeUrl, exchange, tokens, PROVIDERS } = mods.oauth;

const EVENTS = ['message.new', 'message.reply', 'message.bounce', 'message.sent'];
const BACKOFF = [60, 300, 1800, 7200, 21600];
const LABEL = { imap: 'imap', gmail: 'gmail', microsoft: 'graph', demo: 'demo' };

class Pigeonhole {
  /**
   * store          a Store
   * secret         seals account secrets
   * makeProvider   (account, { secrets, accessToken, log }) => provider
   * oauth          { gmail: { clientId, clientSecret }, microsoft: { clientId, clientSecret, tenant } }
   * publicUrl      the address people and Google or Microsoft reach this server at
   * pollSeconds    how often to look for new mail (default 60)
   */
  static async create(opts) { const p = new Pigeonhole(opts); p.box = await sealer(opts.secret); return p; }
  constructor({ store, makeProvider, oauth = {}, publicUrl = '', pollSeconds = 60, now = () => Date.now(), fetch: f = globalThis.fetch, allowHttpWebhooks = false }) {
    Object.assign(this, { store, makeProvider, oauth, publicUrl: publicUrl.replace(/\/+$/, ''), pollSeconds, now, fetch: f, allowHttpWebhooks });
    this.providers = new Map();
    this.syncing = new Set();
  }

  logger(account) { return (level, text) => this.store.log(level, LABEL[account.provider] ?? account.provider, account.email, text); }

  async provider(account) {
    const hit = this.providers.get(account.id);
    if (hit && hit.sealed === account.sealed) return hit.p;
    const secrets = await this.box.open(account.sealed);
    const log = this.logger(account);
    let accessToken = null;
    if (account.provider === 'gmail' || account.provider === 'microsoft') {
      const save = async (s) => { const sealed = await this.box.seal(s); this.store.updateAccount(account.id, { sealed }); this.providers.set(account.id, { sealed, p }); log('ok', `${PROVIDERS[account.provider].label} token refreshed`); };
      accessToken = tokens(account.provider, this.oauth[account.provider] ?? {}, secrets, { save, f: this.fetch, now: this.now });
    }
    const p = this.makeProvider(account, { secrets, accessToken, log });
    this.providers.set(account.id, { sealed: account.sealed, p });
    return p;
  }

  accountFor(ref) {
    const r = String(ref ?? '').trim().toLowerCase();
    if (!r) throw new InputError('Say which account: its id or email address.');
    const a = this.store.accounts.find((x) => x.id === r || x.email === r);
    if (!a) throw new InputError(`There's no account ${ref}.`, 404);
    return a;
  }

  /** Runs a provider call, keeping the account's status and the logs current. */
  async use(account, what, fn) {
    const p = await this.provider(account);
    try {
      const r = await fn(p);
      if (account.status !== 'ok') this.store.updateAccount(account.id, { status: 'ok', lastError: null });
      return r;
    } catch (e) {
      if (e instanceof InputError) throw e;
      const status = e.code === 'AUTH' ? 'reconnect' : 'error';
      if (e.code === 'AUTH' || e.code === 'NETWORK' || e.code === 'TIMEOUT' || (e.status ?? 500) >= 500) this.store.updateAccount(account.id, { status, lastError: e.message });
      this.logger(account)('error', `${what}: ${e.message}`);
      if (e instanceof ProviderError || e.name === 'ProviderError') throw new InputError(e.message, e.code === 'AUTH' ? 409 : e.status && e.status < 500 ? e.status : 502);
      throw e;
    }
  }

  /* ------------------------------------------------------------ accounts */

  async addAccount(provider, { email, name, settings, secrets }) {
    if (this.store.accountByEmail(email)) throw new InputError(`${email} is already connected.`, 409);
    const sealed = await this.box.seal(secrets);
    const acc = this.store.addAccount({ provider, email, name: name ?? '', settings, sealed });
    try {
      const info = await this.use(acc, 'connecting', (p) => p.info());
      const state = await this.use(acc, 'first look', (p) => p.changes({}));
      this.store.updateAccount(acc.id, { status: 'ok', sync: state.state, lastSync: this.store.iso(), ...(info.email && info.email !== acc.email && provider !== 'imap' ? { email: info.email } : {}) });
      this.logger(acc)('ok', 'connected');
      return this.store.account(acc.id);
    } catch (e) {
      this.store.removeAccount(acc.id);
      this.providers.delete(acc.id);
      throw e;
    }
  }

  async addImap(input, checkSettings) {
    const email = String(input.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Type the account\'s email address.');
    if (!input.password) throw new InputError('Type the password. For Gmail, iCloud, Yahoo and others with two-step sign-in, that\'s an app password.');
    let settings;
    try { settings = checkSettings({ ...input, user: input.user || email }); } catch (e) { throw new InputError(e.message); }
    return this.addAccount('imap', { email, name: input.name, settings, secrets: { pass: String(input.password) } });
  }

  oauthReady(kind) { return Boolean(this.oauth[kind]?.clientId && this.oauth[kind]?.clientSecret); }
  redirectUri() { return `${this.publicUrl}/oauth/callback`; }

  startOAuth(kind, { loginHint } = {}) {
    if (!PROVIDERS[kind]) throw new InputError('Choose Google or Microsoft.');
    if (!this.oauthReady(kind)) throw new InputError(`Add your ${PROVIDERS[kind].label} app's client id and secret to the server's settings first. The README says how.`, 409);
    if (!this.publicUrl) throw new InputError('Set PIGEONHOLE_PUBLIC_URL first, so the sign-in can come back here.', 409);
    const state = newSecret(24);
    this.store.data.oauth[state] = { kind, at: this.now() };
    for (const [k, v] of Object.entries(this.store.data.oauth)) if (this.now() - v.at > 15 * 60e3) delete this.store.data.oauth[k];
    this.store.save();
    return { url: authorizeUrl(kind, this.oauth[kind], { state, redirectUri: this.redirectUri(), loginHint }) };
  }

  async finishOAuth({ state, code, error }) {
    const pending = this.store.data.oauth[state];
    delete this.store.data.oauth[state];
    this.store.save();
    if (!pending || this.now() - pending.at > 15 * 60e3) throw new InputError('That sign-in has run out or was already used. Start again from the dashboard.');
    if (error) throw new InputError(error === 'access_denied' ? 'The sign-in was cancelled, so nothing was connected.' : `The sign-in didn't work: ${error}.`);
    let secrets;
    try { secrets = await exchange(pending.kind, this.oauth[pending.kind], { code, redirectUri: this.redirectUri() }, this.fetch, this.now()); } catch (e) { throw new InputError(e.message); }
    // Ask the provider who this is.
    const probe = { id: 'acc_probe', provider: pending.kind, email: '', settings: {} };
    const p = this.makeProvider(probe, { secrets, accessToken: tokens(pending.kind, this.oauth[pending.kind], secrets, { f: this.fetch, now: this.now }), log: () => {} });
    let info;
    try { info = await p.info(); } catch (e) { throw new InputError(e.message); }
    const existing = this.store.accountByEmail(info.email);
    if (existing && existing.provider === pending.kind) {
      this.store.updateAccount(existing.id, { sealed: await this.box.seal(secrets), status: 'ok', lastError: null });
      this.logger(existing)('ok', 'connected again');
      return this.store.account(existing.id);
    }
    return this.addAccount(pending.kind, { email: info.email, name: info.name, settings: {}, secrets });
  }

  removeAccount(id) { this.store.removeAccount(this.accountFor(id).id); this.providers.delete(id); }

  /* ------------------------------------------------------------ messages */

  async folders(accountRef) { const a = this.accountFor(accountRef); return this.use(a, 'listing folders', (p) => p.folders()); }

  async list(q) {
    const a = this.accountFor(q.account);
    const limit = Math.min(Math.max(Number(q.limit) || 25, 1), 100);
    const since = q.since ? new Date(q.since) : null;
    if (since && Number.isNaN(since.getTime())) throw new InputError('Write since as a date, such as 2026-12-01.');
    return this.use(a, 'listing messages', (p) => p.list({ folder: q.folder || 'INBOX', unread: q.unread === true || q.unread === 'true', limit, cursor: q.cursor || null, since: since?.toISOString() }));
  }

  ref(id) {
    const r = splitId(id);
    if (!r) throw new InputError('That isn\'t a message id from Pigeonhole.', 404);
    return { account: this.store.account(r.account), ref: r.ref };
  }

  async get(id) { const { account, ref } = this.ref(id); return this.use(account, 'reading a message', (p) => p.get(ref)); }

  async attachment(id, part) {
    const { account, ref } = this.ref(id);
    const x = await this.use(account, 'reading an attachment', (p) => p.raw(ref));
    const a = parse(x.raw, { withContent: true }).attachments.find((y) => y.id === String(part));
    if (!a) throw new InputError('That message has no such attachment.', 404);
    return a;
  }

  async setUnread(id, unread) { const { account, ref } = this.ref(id); await this.use(account, 'changing a message', (p) => p.setUnread(ref, Boolean(unread))); return { id, unread: Boolean(unread) }; }

  async send(input) {
    const a = this.accountFor(input.account ?? input.from);
    const list = (x) => (Array.isArray(x) ? x : x ? String(x).split(',').map((s) => s.trim()).filter(Boolean) : []);
    let inReplyTo = null, references = [], threadId = null, subject = String(input.subject ?? '');
    let to = list(input.to);
    if (input.replyTo) {
      const original = await this.get(input.replyTo);
      if (original.accountId !== a.id) throw new InputError('Reply from the account the message came to.');
      inReplyTo = original.messageId;
      references = [...(original.references ?? []), ...(original.messageId ? [original.messageId] : [])].slice(-20);
      threadId = original.threadId;
      if (!subject) subject = /^re:/i.test(original.subject) ? original.subject : `Re: ${original.subject}`;
      if (!to.length) to = [original.replyTo?.[0] ?? original.from].filter(Boolean);
    }
    if (!input.text && !input.html) throw new InputError('Add text or html for the message.');
    const attachments = (input.attachments ?? []).map((x) => {
      if (!x.filename || !x.content) throw new InputError('Each attachment needs a filename and its content in base64.');
      return { filename: String(x.filename), contentType: x.contentType || 'application/octet-stream', content: b64decode(x.content) };
    });
    if (attachments.reduce((n, x) => n + x.content.length, 0) > 20e6) throw new InputError('Attachments can add up to 20 MB.');
    let built;
    try {
      built = build({ from: { name: input.fromName ?? a.name ?? '', address: a.email }, to, cc: list(input.cc), bcc: list(input.bcc), subject, text: input.text ?? '', html: input.html ?? '', inReplyTo, references, attachments, headers: input.headers ?? {}, date: new Date(this.now()) });
    } catch (e) { throw new InputError(e.message); }
    const r = await this.use(a, 'sending', (p) => p.send(built, { from: { address: a.email }, threadId }));
    this.store.rememberSent(built.messageId, a.id, { to: built.recipients.slice(0, 20), subject });
    const data = { account: a.email, accountId: a.id, messageId: built.messageId, to: built.recipients, subject, inReplyTo, rejected: r.rejected ?? [] };
    this.store.addEvent({ type: 'message.sent', account: a.id, data });
    return data;
  }

  /* ------------------------------------------------------------ new mail, and webhooks */

  /** Looks for new mail on one account, and makes events for it. */
  async sync(account) {
    if (this.syncing.has(account.id)) return [];
    this.syncing.add(account.id);
    try {
      const r = await this.use(account, 'checking for new mail', (p) => p.changes(account.sync ?? {}));
      const events = [];
      for (const it of r.items) {
        const m = it.summary;
        events.push(this.store.addEvent({ type: 'message.new', account: account.id, data: m }));
        const replyTo = this.store.sentMatch([it.inReplyTo, ...(it.references ?? [])]);
        if (replyTo && replyTo.account === account.id) events.push(this.store.addEvent({ type: 'message.reply', account: account.id, data: { ...m, repliesTo: replyTo.messageId } }));
        if (it.bounce) {
          const original = this.store.data.sent.find((s) => s.account === account.id && (s.to ?? []).includes(it.bounce.recipient));
          events.push(this.store.addEvent({ type: 'message.bounce', account: account.id, data: { ...m, bounce: it.bounce, original: original?.messageId ?? null } }));
        }
      }
      this.store.updateAccount(account.id, { sync: r.state, lastSync: this.store.iso() });
      if (r.items.length) this.logger(account)('ok', `${r.items.length} new message${r.items.length === 1 ? '' : 's'}`);
      return events;
    } catch (e) {
      this.store.updateAccount(account.id, { lastSync: this.store.iso() });
      return [];
    } finally { this.syncing.delete(account.id); }
  }

  async syncDue() {
    const due = this.store.accounts.filter((a) => a.status !== 'reconnect' && (!a.lastSync || this.now() - Date.parse(a.lastSync) >= this.pollSeconds * 1000));
    const out = [];
    for (let i = 0; i < due.length; i += 4) for (const evs of await Promise.all(due.slice(i, i + 4).map((a) => this.sync(a)))) out.push(...evs);
    return out;
  }

  checkWebhookUrl(url) {
    let u;
    try { u = new URL(String(url)); } catch { throw new InputError('Type the whole address, starting with https://.'); }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && (local || this.allowHttpWebhooks))) throw new InputError('Webhook addresses must start with https://, so the events can\'t be read on the way.');
    return u.toString();
  }

  addWebhook({ url, events, accounts }) {
    const ev = (Array.isArray(events) && events.length ? events : ['*']).map(String);
    for (const e of ev) if (e !== '*' && !EVENTS.includes(e)) throw new InputError(`There's no event called ${e}. The events are ${EVENTS.join(', ')}.`);
    const secret = `whsec_${newSecret(24)}`;
    const w = this.store.addWebhook({ url: this.checkWebhookUrl(url), events: ev, accounts: (accounts ?? []).map((x) => this.accountFor(x).id), secret });
    return { ...w };
  }

  testWebhook(id) {
    const w = this.store.webhook(id);
    const ev = { id: newId('evt_'), type: 'test', createdAt: this.store.iso(), account: null, data: { message: 'This is a test from Pigeonhole.' } };
    this.store.data.events.unshift(ev);
    this.store.data.deliveries.push({ id: newId('dl_'), webhook: w.id, event: ev.id, attempts: 0, nextAt: this.now(), status: 'pending' });
    this.store.save();
    return this.deliver();
  }

  /** Sends webhook deliveries that are due, and schedules retries for the ones that fail. */
  async deliver() {
    const due = this.store.data.deliveries.filter((d) => d.status === 'pending' && d.nextAt <= this.now()).slice(0, 50);
    const out = [];
    for (const d of due) {
      const w = this.store.data.webhooks.find((x) => x.id === d.webhook);
      const ev = this.store.event(d.event);
      if (!w || !ev) { d.status = 'dropped'; continue; }
      const acc = ev.account ? this.store.accounts.find((a) => a.id === ev.account) : null;
      const body = JSON.stringify({ id: ev.id, type: ev.type, createdAt: ev.createdAt, account: acc?.email ?? null, accountId: ev.account, data: ev.data });
      const t = Math.floor(this.now() / 1000);
      d.attempts++;
      try {
        const res = await this.fetch(w.url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'Pigeonhole', 'Pigeonhole-Event': ev.type, 'Pigeonhole-Delivery': d.id, 'Pigeonhole-Signature': await signWebhook(w.secret, body, t) }, body, signal: AbortSignal.timeout(10000) });
        d.lastStatus = res.status;
        if (res.status >= 200 && res.status < 300) { d.status = 'delivered'; d.deliveredAt = this.store.iso(); } else throw new Error(`your app answered ${res.status}`);
      } catch (e) {
        d.lastError = e.name === 'TimeoutError' ? 'your app took longer than 10 seconds' : e.message;
        if (d.attempts > BACKOFF.length) { d.status = 'failed'; this.store.log('error', 'webhook', w.url, `gave up on ${ev.type} ${ev.id} after ${d.attempts} tries: ${d.lastError}`); } else { d.nextAt = this.now() + BACKOFF[d.attempts - 1] * 1000; this.store.log('warn', 'webhook', w.url, `${ev.type} didn't arrive (${d.lastError}); trying again in ${Math.round(BACKOFF[d.attempts - 1] / 60)} min`); }
      }
      out.push(d);
    }
    if (due.length) this.store.save();
    return out;
  }

  async tick() { await this.syncDue(); return this.deliver(); }

  /* ------------------------------------------------------------ API keys */
  async newKey(name) {
    const key = `ph_${newSecret(24)}`;
    this.store.addKey({ name: String(name ?? '').trim().slice(0, 60) || 'API key', hash: await sha256Hex(key), prefix: key.slice(0, 7) });
    return key;
  }
  async checkKey(key) {
    if (!key || !String(key).startsWith('ph_')) return null;
    const h = await sha256Hex(key);
    const k = this.store.keys.find((x) => x.hash === h);
    if (k && (!k.lastUsed || this.now() - Date.parse(k.lastUsed) > 60e3)) { k.lastUsed = this.store.iso(); this.store.save(); }
    return k ?? null;
  }

  state() {
    const deliveries = this.store.data.deliveries;
    return {
      accounts: this.store.accounts.map(({ sealed, sync, ...a }) => ({ ...a, settings: a.provider === 'imap' ? { imap: a.settings.imap, smtp: { host: a.settings.smtp.host, port: a.settings.smtp.port, secure: a.settings.smtp.secure } } : {} })),
      keys: this.store.keys.map(({ hash, ...k }) => k),
      webhooks: this.store.webhooks.map(({ secret, ...w }) => ({ ...w, secretHint: `${secret.slice(0, 9)}…`, delivered: deliveries.filter((d) => d.webhook === w.id && d.status === 'delivered').length, pending: deliveries.filter((d) => d.webhook === w.id && d.status === 'pending').length, failed: deliveries.filter((d) => d.webhook === w.id && d.status === 'failed').length, lastError: deliveries.filter((d) => d.webhook === w.id && d.lastError).pop()?.lastError ?? null })),
      events: this.store.data.events.slice(0, 50),
      logs: this.store.data.logs.slice(0, 200),
      oauth: { gmail: this.oauthReady('gmail'), microsoft: this.oauthReady('microsoft'), redirectUri: this.publicUrl ? this.redirectUri() : null },
      pollSeconds: this.pollSeconds,
    };
  }
}

return { EVENTS, Pigeonhole };
})();
mods.api = (function () {
// The HTTP routes, shared by the server and the demo.
//   v1()         your app's API, with an API key
//   dashboard()  the dashboard's routes, after sign-in
const { InputError } = mods.store;

const ok = (data, status = 200) => ({ status, data });

/** Your app's API. Returns { status, data } (or { status, file } for an attachment), or null. */
async function v1(ph, method, path, query, body) {
  let m;
  try {
    if (path === '/v1/accounts' && method === 'GET') return ok({ data: ph.state().accounts.map((a) => ({ id: a.id, email: a.email, provider: a.provider, status: a.status, lastSync: a.lastSync, lastError: a.lastError })) });
    if ((m = path.match(/^\/v1\/accounts\/([^/]+)\/folders$/)) && method === 'GET') return ok({ data: await ph.folders(decodeURIComponent(m[1])) });
    if (path === '/v1/messages' && method === 'GET') { const r = await ph.list(query); return ok({ data: r.messages, nextCursor: r.nextCursor }); }
    if (path === '/v1/messages/send' && method === 'POST') return ok(await ph.send(body), 202);
    if ((m = path.match(/^\/v1\/messages\/([^/]+)\/attachments\/([0-9.]+)$/)) && method === 'GET') return { status: 200, file: await ph.attachment(decodeURIComponent(m[1]), m[2]) };
    if ((m = path.match(/^\/v1\/messages\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      if (method === 'GET') return ok(await ph.get(id));
      if (method === 'PATCH') { if (typeof body.unread !== 'boolean') throw new InputError('Send { "unread": true } or { "unread": false }.'); return ok(await ph.setUnread(id, body.unread)); }
    }
    if (path === '/v1/events' && method === 'GET') {
      let evs = ph.store.data.events.filter((e) => e.type !== 'test');
      if (query.type) evs = evs.filter((e) => e.type === query.type);
      if (query.account) { const a = ph.accountFor(query.account); evs = evs.filter((e) => e.account === a.id); }
      if (query.after) { const i = evs.findIndex((e) => e.id === query.after); if (i >= 0) evs = evs.slice(0, i); }
      return ok({ data: evs.slice(0, Math.min(Number(query.limit) || 50, 200)) });
    }
  } catch (e) {
    if (e instanceof InputError) return ok({ error: e.message }, e.status);
    throw e;
  }
  return null;
}

/** The dashboard's routes. checkSettings comes from providers/imap.js on the server. */
async function dashboard(ph, method, path, body, { checkSettings } = {}) {
  let m;
  try {
    if (path === '/api/state' && method === 'GET') return ok(ph.state());
    if (path === '/api/accounts/imap' && method === 'POST') { if (!checkSettings) throw new InputError('IMAP accounts are added on the server.'); const a = await ph.addImap(body, checkSettings); return ok({ ...ph.state(), message: `Connected ${a.email}.` }, 201); }
    if ((m = path.match(/^\/api\/oauth\/(gmail|microsoft)$/)) && method === 'POST') return ok(ph.startOAuth(m[1], { loginHint: body.email }));
    if ((m = path.match(/^\/api\/accounts\/(acc_[a-z0-9]+)$/)) && method === 'DELETE') { ph.removeAccount(m[1]); return ok({ ...ph.state(), message: 'Removed. Pigeonhole no longer has its password or tokens.' }); }
    if ((m = path.match(/^\/api\/accounts\/(acc_[a-z0-9]+)\/sync$/)) && method === 'POST') { const evs = await ph.sync(ph.store.account(m[1])); return ok({ ...ph.state(), message: evs.length ? `${evs.filter((e) => e.type === 'message.new').length} new.` : 'Nothing new.' }); }
    if (path === '/api/keys' && method === 'POST') { const key = await ph.newKey(body.name); return ok({ ...ph.state(), key }, 201); }
    if ((m = path.match(/^\/api\/keys\/(key_[a-z0-9]+)$/)) && method === 'DELETE') { ph.store.removeKey(m[1]); return ok(ph.state()); }
    if (path === '/api/webhooks' && method === 'POST') { const w = ph.addWebhook(body); return ok({ ...ph.state(), secret: w.secret }, 201); }
    if ((m = path.match(/^\/api\/webhooks\/(wh_[a-z0-9]+)$/)) && method === 'DELETE') { ph.store.removeWebhook(m[1]); return ok(ph.state()); }
    if ((m = path.match(/^\/api\/webhooks\/(wh_[a-z0-9]+)\/test$/)) && method === 'POST') {
      const [d] = await ph.testWebhook(m[1]);
      return ok({ ...ph.state(), message: d?.status === 'delivered' ? `Delivered: your app answered ${d.lastStatus}.` : `It didn't arrive: ${d?.lastError ?? 'unknown'}. Pigeonhole will try again.` });
    }
    // The dashboard's API console runs your app's API as you, without a key.
    if (path === '/api/try' && method === 'POST') {
      const url = new URL(String(body.path ?? ''), 'http://x');
      if (!url.pathname.startsWith('/v1/')) throw new InputError('Try a /v1/ address.');
      const r = await v1(ph, String(body.method ?? 'GET').toUpperCase(), url.pathname, Object.fromEntries(url.searchParams), body.body ?? {});
      if (!r) return ok({ status: 404, data: { error: 'There\'s nothing at that address.' } });
      if (r.file) return ok({ status: 200, data: { filename: r.file.filename, contentType: r.file.contentType, size: r.file.size } });
      return ok({ status: r.status, data: r.data });
    }
  } catch (e) {
    if (e instanceof InputError) return ok({ error: e.message }, e.status);
    throw e;
  }
  return null;
}

return { v1, dashboard };
})();
mods.sim = (function () {
// Pretend mailboxes for the demo. A SimProvider behaves like a real provider: it lists,
// reads, sends and reports new mail, using messages made with mime.js. Mail sent to
// another pretend account arrives there, and mail to nowhere.example bounces.
const { build, parse } = mods.mime;
const { summary, full, ProviderError } = mods.shape;

class SimWorld {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.boxes = new Map();
    this.seq = 0;
  }
  box(email) {
    const e = String(email).toLowerCase();
    if (!this.boxes.has(e)) this.boxes.set(e, { INBOX: [], Sent: [], Archive: [] });
    return this.boxes.get(e);
  }
  deliver(email, raw, { unread = true, folder = 'INBOX' } = {}) {
    const m = { ref: `${folder}:${++this.seq}`, seq: this.seq, raw, unread, date: new Date(this.now()).toISOString() };
    this.box(email)[folder].push(m);
    return m;
  }
  /** Someone outside writes to a pretend account. */
  write(to, { from, subject, text, inReplyTo }) {
    const b = build({ from, to: [to], subject, text, inReplyTo, date: new Date(this.now()) });
    return this.deliver(to, b.raw);
  }
}

function bounceFor(sender, recipient, originalId, now) {
  return build({ from: { name: 'Mail Delivery System', address: 'mailer-daemon@mx.pigeonhole.example' }, to: [sender], subject: 'Undelivered Mail Returned to Sender', text: `Your message to ${recipient} couldn't be delivered.`, date: new Date(now) }).raw
    .replace(/Content-Type: text\/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n([\s\S]*)$/, (_, body) => `Content-Type: multipart/report; report-type=delivery-status; boundary="r1"\r\n\r\n--r1\r\nContent-Type: text/plain\r\n\r\n${body}\r\n--r1\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; mx.pigeonhole.example\r\n\r\nFinal-Recipient: rfc822; ${recipient}\r\nAction: failed\r\nStatus: 5.1.1\r\nDiagnostic-Code: smtp; 550 5.1.1 <${recipient}>: User unknown\r\n--r1\r\nContent-Type: text/rfc822-headers\r\n\r\nMessage-ID: <${originalId}>\r\n--r1--\r\n`);
}

function simProvider(world, { account, secrets, log = () => {} }) {
  const box = () => world.box(account.email);
  const find = (ref) => {
    const [folder] = String(ref).split(':');
    const m = (box()[folder] ?? []).find((x) => x.ref === ref);
    if (!m) throw new ProviderError('That message isn\'t there any more.', { status: 404, code: 'NOT_FOUND' });
    return m;
  };
  return {
    kind: account.provider,
    async info() {
      if (secrets.pass !== undefined && String(secrets.pass).length < 4) throw new ProviderError(`The server didn't accept the user name or password for ${account.email}.`, { status: 401, code: 'AUTH' });
      return { email: account.email };
    },
    async folders() { return [{ id: 'INBOX', name: 'Inbox', special: 'inbox' }, { id: 'Sent', name: 'Sent', special: 'sent' }, { id: 'Archive', name: 'Archive', special: 'archive' }]; },
    async list({ folder = 'INBOX', unread = false, limit = 25, cursor } = {}) {
      const f = box()[folder];
      if (!f) throw new ProviderError(`There's no folder called "${folder}" on ${account.email}.`, { status: 404, code: 'NOT_FOUND' });
      let list = [...f].reverse();
      if (unread) list = list.filter((m) => m.unread);
      if (cursor) list = list.filter((m) => m.seq < Number(cursor));
      const page = list.slice(0, limit);
      return { messages: page.map((m) => summary(account, m.ref, parse(m.raw), { unread: m.unread, folder, date: m.date })), nextCursor: list.length > page.length ? String(page[page.length - 1].seq) : null };
    },
    async raw(ref) { const m = find(ref); return { raw: m.raw, unread: m.unread, folder: ref.split(':')[0], date: m.date }; },
    async get(ref) { const x = await this.raw(ref); return full(account, ref, x.raw, x); },
    async setUnread(ref, unread) { find(ref).unread = unread; },
    async send(built) {
      world.deliver(account.email, built.raw, { unread: false, folder: 'Sent' });
      const rejected = [];
      for (const r of built.recipients) {
        if (r.endsWith('@nowhere.example')) { world.deliver(account.email, bounceFor(account.email, r, built.messageId, world.now())); continue; }
        if (world.boxes.has(r)) world.deliver(r, built.raw);
      }
      log('ok', `sent to ${built.recipients.length} recipient${built.recipients.length === 1 ? '' : 's'}`);
      return { rejected };
    },
    async changes(state = {}) {
      const inbox = box().INBOX;
      const last = inbox.length ? inbox[inbox.length - 1].seq : 0;
      if (state.seq === undefined) return { state: { seq: last }, items: [] };
      const fresh = inbox.filter((m) => m.seq > state.seq);
      return {
        state: { seq: Math.max(state.seq, last) },
        items: fresh.map((m) => {
          const p = parse(m.raw);
          const f = full(account, m.ref, m.raw, { unread: m.unread, folder: 'INBOX', date: m.date });
          return { summary: summary(account, m.ref, p, { unread: m.unread, folder: 'INBOX', date: m.date }), inReplyTo: p.inReplyTo, references: p.references, bounce: f.bounce };
        }),
      };
    },
  };
}

/** The demo's twelve accounts and their mail. */
const DEMO_ACCOUNTS = [
  ['ops@northwind.example', 'imap', 'Northwind Ops'], ['dana@gmail.example', 'gmail', 'Dana Ortiz'], ['sales@kestrel.example', 'microsoft', 'Kestrel Sales'],
  ['help@fernway.example', 'imap', 'Fernway Help'], ['leo@outlook.example', 'microsoft', 'Leo Park'], ['billing@acme.example', 'gmail', 'Acme Billing'],
  ['ana@lumen.example', 'imap', 'Ana Silva'], ['hr@kestrel.example', 'microsoft', 'Kestrel HR'], ['tom@gmail.example', 'gmail', 'Tom Reid'],
  ['noreply@acme.example', 'imap', 'Acme'], ['press@fernway.example', 'imap', 'Fernway Press'], ['ceo@lumen.example', 'gmail', 'Mia Chen'],
];

const DEMO_MAIL = [
  ['dana@gmail.example', 'Ravi Shah <ravi@partner.example>', 'Contract draft v2', 'Hi Dana,\n\nHere\'s the second draft with the changes from Tuesday. The payment terms are now 30 days.\n\nRavi'],
  ['ana@lumen.example', 'Dana Ortiz <dana@client.example>', 'Invoice 1042', 'Hi Ana,\n\nInvoice 1042 is paid. Thanks for the quick turnaround.\n\nDana'],
  ['hr@kestrel.example', 'Mia Chen <mia@candidate.example>', 'Interview on Thursday', 'Hello,\n\nThursday at 2 works for me. Should I bring anything?\n\nMia'],
  ['ops@northwind.example', 'Status Bot <status@vendor.example>', 'Scheduled maintenance, Sunday 02:00', 'The database will be read-only for about 20 minutes on Sunday at 02:00 UTC.'],
  ['help@fernway.example', 'Jo Banks <jo@customer.example>', 'Can\'t find my order', 'Hi, I ordered a trail pack last week and haven\'t had a shipping email. Order 88213.'],
  ['sales@kestrel.example', 'Priya Nair <priya@buyer.example>', 'Quote for 40 seats', 'Could you send a quote for 40 seats, billed yearly?'],
  ['ana@lumen.example', 'Leo Park <leo@studio.example>', 'Photos from the shoot', 'All 120 are in the shared folder. My favourites are 14 and 87.'],
];

/** Fills the demo world, and returns the accounts to add. */
function demoWorld(world) {
  for (const [email] of DEMO_ACCOUNTS) world.box(email);
  for (const [to, from, subject, text] of DEMO_MAIL) world.write(to, { from, subject, text });
  return DEMO_ACCOUNTS.map(([email, provider, name]) => ({ email, provider, name }));
}

/** The settings check for IMAP accounts in the demo, where nothing is really connected. */
function demoSettings(s) {
  return { user: s.user, imap: { host: String(s.imap?.host || 'imap.example.com'), port: Number(s.imap?.port || 993), secure: true }, smtp: { host: String(s.smtp?.host || 'smtp.example.com'), port: Number(s.smtp?.port || 465), secure: true } };
}

return { SimWorld, simProvider, DEMO_ACCOUNTS, DEMO_MAIL, demoWorld, demoSettings };
})();
window.PigeonholeEngine = mods;
})();
