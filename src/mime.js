// Reading and writing email messages (MIME, RFC 5322 and friends).
// parse() turns a raw message into headers, text, HTML and attachments; build() makes
// a message to send. Both work in Node and in the browser.

const enc = new TextEncoder();

/** Bytes from a string (as UTF-8), or the same bytes. */
export function bytes(x) {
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

export function decodeText(b, charset = 'utf-8') {
  let cs = String(charset || 'utf-8').toLowerCase().replace(/^"|"$/g, '');
  if (cs === 'us-ascii' || cs === 'ascii') cs = 'utf-8';
  try { return new TextDecoder(cs).decode(b); } catch { return new TextDecoder('utf-8').decode(b); }
}

export function b64decode(s) {
  const clean = String(s).replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = clean.replace(/=+$/, '');
  const bin = atob(pad + '==='.slice((pad.length + 3) % 4));
  return fromLatin(bin);
}
export function b64encode(b, { url = false } = {}) {
  const s = btoa(latin(bytes(b)));
  return url ? s.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : s;
}

export function qpDecode(s) {
  const out = [];
  const t = String(s).replace(/=\r?\n/g, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '=' && /^[0-9A-Fa-f]{2}$/.test(t.slice(i + 1, i + 3))) { out.push(parseInt(t.slice(i + 1, i + 3), 16)); i += 2; } else out.push(t.charCodeAt(i) & 255);
  }
  return new Uint8Array(out);
}

/** Decodes =?charset?B?...?= and =?charset?Q?...?= words in a header. */
export function decodeWords(s) {
  return String(s ?? '')
    .replace(/(=\?[^?]+\?[bBqQ]\?[^?]*\?=)\s+(?==\?)/g, '$1')
    .replace(/=\?([^?*]+)(?:\*[^?]*)?\?([bBqQ])\?([^?]*)\?=/g, (_, cs, kind, text) => {
      const b = kind.toUpperCase() === 'B' ? b64decode(text) : qpDecode(text.replace(/_/g, ' '));
      return decodeText(b, cs);
    });
}

/** Headers as a list of [name, value], unfolded. */
export function parseHeaders(text) {
  const out = [];
  for (const line of String(text).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && out.length) out[out.length - 1][1] += ' ' + line.trim();
    else { const i = line.indexOf(':'); if (i > 0) out.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]); }
  }
  return out;
}
const header = (list, name) => list.find((h) => h[0] === name)?.[1] ?? '';

/** "text/plain; charset=utf-8; name=\"a.txt\"" gives { value: 'text/plain', params: { charset, name } }. */
export function parseParams(v) {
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
export function parseAddresses(v) {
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
export function parse(raw, { withContent = false } = {}) {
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
export function htmlToText(html) {
  return String(html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The first line or so of a message, for lists. */
export function snippet(msg, n = 140) {
  const t = String(msg.text || '').replace(/^>.*$/gm, '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t;
}

/** If the message is a bounce, what bounced: { recipient, status, reason } or null. */
export function bounce(msg) {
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
export function encodeWord(s) {
  if (!needsWord(s)) return s;
  // Split into chunks so no encoded word goes over 75 characters.
  const out = [];
  let cur = '';
  for (const ch of s) { if (enc.encode(cur + ch).length > 45) { out.push(cur); cur = ''; } cur += ch; }
  if (cur) out.push(cur);
  return out.map((c) => `=?UTF-8?B?${b64encode(c)}?=`).join(' ');
}

export function formatAddress(a) {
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
export function build({ from, to = [], cc = [], bcc = [], replyTo, subject = '', text = '', html = '', inReplyTo, references = [], attachments = [], date = new Date(), domain, headers = {} }) {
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
