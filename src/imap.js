// A small IMAP client (RFC 9051 and RFC 3501): enough to list folders, find and fetch
// messages, change flags and save sent mail. It runs on the server only.
//   const imap = new ImapClient({ host: 'imap.example.com', port: 993, secure: true });
//   await imap.open({ user, pass });            // or { user, accessToken } for XOAUTH2
//   await imap.select('INBOX');
//   const uids = await imap.search('UNSEEN');
//   const msgs = await imap.fetch(uids.join(','), 'UID FLAGS BODY.PEEK[]');

export class ImapError extends Error {
  constructor(message, { code, response } = {}) { super(message); this.name = 'ImapError'; this.code = code; this.response = response; }
}

/** Mailbox names use a modified UTF-7 (RFC 3501, section 5.1.3). */
export function decodeUtf7(s) {
  return String(s).replace(/&([^-]*)-/g, (_, b) => {
    if (b === '') return '&';
    const bin = Buffer.from(b.replace(/,/g, '/'), 'base64');
    let out = '';
    for (let i = 0; i + 1 < bin.length; i += 2) out += String.fromCharCode((bin[i] << 8) | bin[i + 1]);
    return out;
  });
}
export function encodeUtf7(s) {
  return String(s).replace(/&/g, '&-').replace(/[^\x20-\x7e]+/g, (run) => {
    const b = Buffer.alloc(run.length * 2);
    for (let i = 0; i < run.length; i++) b.writeUInt16BE(run.charCodeAt(i), i * 2);
    return '&' + b.toString('base64').replace(/=+$/, '').replace(/\//g, ',') + '-';
  });
}

/** Quotes a string for a command, or sends it as a literal if it has to be. */
export function quote(s) {
  s = String(s);
  if (/[\r\n\x00]/.test(s) || /[^\x00-\x7f]/.test(s)) return { literal: Buffer.from(s, 'utf8') };
  return `"${s.replace(/["\\]/g, '\\$&')}"`;
}

/**
 * Turns one response (text and literals) into values: atoms and quoted strings as
 * strings, literals as Buffers, NIL as null, and lists as arrays.
 */
export function tokenize(segments) {
  const out = [];
  const stack = [out];
  let cur = out;
  for (const seg of segments) {
    if (Buffer.isBuffer(seg)) { cur.push(seg); continue; }
    let i = 0;
    while (i < seg.length) {
      const c = seg[i];
      if (c === ' ') { i++; continue; }
      if (c === '(') { const l = []; cur.push(l); stack.push(l); cur = l; i++; continue; }
      if (c === ')') { stack.pop(); cur = stack[stack.length - 1] ?? out; i++; continue; }
      if (c === '"') {
        let j = i + 1, v = '';
        while (j < seg.length && seg[j] !== '"') { if (seg[j] === '\\') j++; v += seg[j]; j++; }
        cur.push(v); i = j + 1; continue;
      }
      if (c === '{') { const j = seg.indexOf('}', i); i = j + 1; continue; } // the literal itself is the next segment
      let j = i, depth = 0;
      while (j < seg.length) {
        const d = seg[j];
        if (d === '[') depth++;
        else if (d === ']') depth--;
        else if (depth <= 0 && (d === ' ' || d === '(' || d === ')')) break;
        j++;
      }
      const atom = seg.slice(i, j);
      cur.push(atom === 'NIL' ? null : atom);
      i = j;
    }
  }
  return out;
}

const isList = Array.isArray;
const str = (v) => (Buffer.isBuffer(v) ? v.toString('utf8') : v);

/** FETCH data, ( UID 3 FLAGS (\Seen) BODY[] <bytes> ), as an object. */
export function fetchData(list) {
  const o = {};
  for (let i = 0; i + 1 < list.length; i += 2) {
    const key = String(list[i]).toUpperCase().replace(/^BODY\.PEEK/, 'BODY').replace(/<\d+>$/, '');
    o[key] = list[i + 1];
  }
  return {
    uid: o.UID ? Number(o.UID) : null,
    flags: isList(o.FLAGS) ? o.FLAGS.map(String) : [],
    internalDate: o.INTERNALDATE ? new Date(str(o.INTERNALDATE)).toISOString() : null,
    size: o['RFC822.SIZE'] ? Number(o['RFC822.SIZE']) : null,
    header: o['BODY[HEADER]'] ?? Object.entries(o).find(([k]) => k.startsWith('BODY[HEADER.FIELDS'))?.[1] ?? null,
    body: o['BODY[]'] ?? null,
    modseq: isList(o.MODSEQ) ? String(o.MODSEQ[0]) : null,
  };
}

export class ImapClient {
  /**
   * host, port, secure (TLS from the start, port 993) or starttls (port 143)
   * connect     optional: () => Promise<socket>, for tests
   * log         optional: (level, text) => void
   */
  constructor({ host, port = 993, secure = true, starttls = !secure, connect, log = () => {}, timeoutMs = 60000, servername }) {
    Object.assign(this, { host, port, secure, starttls, connectFn: connect, log, timeoutMs, servername: servername ?? host });
    this.tag = 0;
    this.buf = Buffer.alloc(0);
    this.pending = null;
    this.untagged = [];
    this.waiters = [];
    this.capabilities = new Set();
    this.selected = null;
    this.closed = false;
  }

  async socket() {
    if (this.connectFn) return this.connectFn();
    const opts = { host: this.host, port: this.port, servername: this.servername };
    if (this.secure) { const tls = await import('node:tls'); return new Promise((res, rej) => { const s = tls.connect(opts, () => res(s)); s.once('error', rej); }); }
    const net = await import('node:net');
    return new Promise((res, rej) => { const s = net.connect(opts, () => res(s)); s.once('error', rej); });
  }

  attach(sock) {
    this.sock = sock;
    sock.on('data', (d) => { this.buf = Buffer.concat([this.buf, d]); this.drain(); });
    sock.on('error', (e) => this.fail(new ImapError(`The connection to ${this.host} failed: ${e.message}`, { code: 'NETWORK' })));
    sock.on('close', () => { this.closed = true; this.fail(new ImapError(`${this.host} closed the connection.`, { code: 'CLOSED' })); });
    sock.setTimeout?.(this.timeoutMs, () => { this.fail(new ImapError(`${this.host} stopped answering.`, { code: 'TIMEOUT' })); sock.destroy(); });
  }

  fail(err) {
    const w = this.waiters.splice(0);
    for (const x of w) x.reject(err);
    if (this.pending) { this.pending.reject(err); this.pending = null; }
  }

  /** Reads whole responses (with their literals) from the buffer. */
  drain() {
    for (;;) {
      const segs = [];
      let pos = 0;
      let complete = false;
      for (;;) {
        const nl = this.buf.indexOf('\r\n', pos);
        if (nl < 0) break;
        const line = this.buf.toString('utf8', pos, nl);
        const m = line.match(/\{(\d+)\+?\}$/);
        if (!m) { segs.push(line); pos = nl + 2; complete = true; break; }
        const n = Number(m[1]);
        if (this.buf.length < nl + 2 + n) break;
        segs.push(line);
        segs.push(Buffer.from(this.buf.subarray(nl + 2, nl + 2 + n)));
        pos = nl + 2 + n;
      }
      if (!complete) return;
      this.buf = this.buf.subarray(pos);
      this.handle(segs);
    }
  }

  handle(segs) {
    const first = segs[0];
    if (first.startsWith('+')) { const w = this.waiters.find((x) => x.kind === 'continue'); if (w) { this.waiters.splice(this.waiters.indexOf(w), 1); w.resolve(first.slice(2)); } return; }
    if (first.startsWith('* ')) {
      const toks = tokenize([first.slice(2), ...segs.slice(1)]);
      this.untagged.push(toks);
      const g = this.waiters.find((x) => x.kind === 'greeting');
      if (g) { this.waiters.splice(this.waiters.indexOf(g), 1); g.resolve(toks); }
      return;
    }
    const sp = first.indexOf(' ');
    const tag = first.slice(0, sp);
    if (this.pending && this.pending.tag === tag) {
      const rest = first.slice(sp + 1);
      const status = rest.split(' ')[0].toUpperCase();
      const p = this.pending;
      this.pending = null;
      const untagged = this.untagged.splice(0);
      const text = rest.slice(status.length + 1);
      if (status === 'OK') p.resolve({ status, text, untagged });
      else p.reject(new ImapError(`${this.host} said: ${text.replace(/^\[[^\]]*\]\s*/, '') || status}`, { code: (text.match(/^\[([A-Z-]+)/) ?? [])[1] ?? status, response: text }));
    }
  }

  wait(kind) { return new Promise((resolve, reject) => this.waiters.push({ kind, resolve, reject })); }

  /** Sends a command. Parts are strings, or { literal: Buffer }. */
  async command(...parts) {
    if (this.pending) throw new ImapError('One command at a time.');
    if (this.closed) throw new ImapError(`The connection to ${this.host} is closed.`, { code: 'CLOSED' });
    const tag = `P${++this.tag}`;
    const done = new Promise((resolve, reject) => { this.pending = { tag, resolve, reject }; });
    done.catch(() => {});
    const chunks = [tag];
    for (const p of parts) chunks.push(p);
    let line = '';
    const literalPlus = this.capabilities.has('LITERAL+') || this.capabilities.has('LITERAL-');
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      if (typeof c === 'string') { line += (i ? ' ' : '') + c; continue; }
      if (literalPlus) { line += ` {${c.literal.length}+}\r\n`; this.sock.write(line); this.sock.write(c.literal); line = ''; continue; }
      line += ` {${c.literal.length}}\r\n`;
      const go = this.wait('continue');
      this.sock.write(line);
      line = '';
      await Promise.race([go, done]);
      this.sock.write(c.literal);
    }
    this.sock.write(line + '\r\n');
    return done;
  }

  async open({ user, pass, accessToken }) {
    const sock = await this.socket();
    this.attach(sock);
    const hello = await this.wait('greeting');
    if (String(hello[0]).toUpperCase() === 'BYE') throw new ImapError(`${this.host} refused the connection.`);
    await this.loadCapabilities();
    if (this.starttls && !this.secure) {
      if (!this.capabilities.has('STARTTLS')) throw new ImapError(`${this.host} doesn't offer STARTTLS, so the password would be sent unencrypted. Use port 993.`);
      await this.command('STARTTLS');
      const tls = await import('node:tls');
      sock.removeAllListeners('data');
      const secured = await new Promise((res, rej) => { const s = tls.connect({ socket: sock, servername: this.servername }, () => res(s)); s.once('error', rej); });
      this.attach(secured);
      await this.loadCapabilities();
    }
    if (accessToken) {
      const sasl = Buffer.from(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`).toString('base64');
      try { await this.command('AUTHENTICATE', 'XOAUTH2', sasl); } catch (e) { throw new ImapError(`${this.host} didn't accept the sign-in for ${user}. The account may need to be connected again.`, { code: 'AUTH' }); }
    } else {
      if (this.capabilities.has('LOGINDISABLED')) throw new ImapError(`${this.host} doesn't allow password sign-in on this connection.`, { code: 'AUTH' });
      try { await this.command('LOGIN', quote(user), quote(pass)); } catch (e) { throw new ImapError(`${this.host} didn't accept the user name or password for ${user}. ${e.message.replace(/^.*?said: /, '')}`.trim(), { code: 'AUTH' }); }
    }
    await this.loadCapabilities();
    return this;
  }

  async loadCapabilities() {
    const r = await this.command('CAPABILITY');
    const cap = r.untagged.find((t) => String(t[0]).toUpperCase() === 'CAPABILITY');
    this.capabilities = new Set((cap ?? []).slice(1).map((x) => String(x).toUpperCase()));
  }

  async list() {
    const r = await this.command('LIST', '""', '"*"');
    return r.untagged.filter((t) => String(t[0]).toUpperCase() === 'LIST').map((t) => {
      const flags = (t[1] ?? []).map((f) => String(f).toLowerCase());
      const path = str(t[3]);
      const special = ['\\inbox', '\\sent', '\\drafts', '\\trash', '\\junk', '\\archive', '\\all', '\\flagged'].find((f) => flags.includes(f))?.slice(1) ?? (path.toUpperCase() === 'INBOX' ? 'inbox' : null);
      return { path, name: decodeUtf7(path.split(t[2] || '/').pop()), delimiter: t[2], special, selectable: !flags.includes('\\noselect') };
    });
  }

  async select(path, { readOnly = false } = {}) {
    const r = await this.command(readOnly ? 'EXAMINE' : 'SELECT', quote(path));
    const info = { path, exists: 0, uidValidity: null, uidNext: null, highestModseq: null };
    for (const t of r.untagged) {
      if (String(t[1]).toUpperCase() === 'EXISTS') info.exists = Number(t[0]);
      if (String(t[0]).toUpperCase() === 'OK' && typeof t[1] === 'string') {
        const m = t[1].match(/^\[(UIDVALIDITY|UIDNEXT|HIGHESTMODSEQ) (\d+)\]$/i) ?? `${t[1]} ${t[2] ?? ''}`.match(/^\[(UIDVALIDITY|UIDNEXT|HIGHESTMODSEQ) (\d+)\]/i);
        if (m) info[{ UIDVALIDITY: 'uidValidity', UIDNEXT: 'uidNext', HIGHESTMODSEQ: 'highestModseq' }[m[1].toUpperCase()]] = Number(m[2]);
      }
    }
    this.selected = info;
    return info;
  }

  /** UID SEARCH. criteria is the text after SEARCH, such as 'UNSEEN' or 'UID 120:*'. */
  async search(criteria = 'ALL') {
    const r = await this.command('UID', 'SEARCH', criteria);
    const res = r.untagged.find((t) => String(t[0]).toUpperCase() === 'SEARCH') ?? [];
    return res.slice(1).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  }

  async fetch(uids, items) {
    if (!uids || (Array.isArray(uids) && !uids.length)) return [];
    const set = Array.isArray(uids) ? uids.join(',') : String(uids);
    const r = await this.command('UID', 'FETCH', set, `(${items})`);
    return r.untagged.filter((t) => String(t[1]).toUpperCase() === 'FETCH').map((t) => fetchData(t[2] ?? []));
  }

  async store(uids, action, flags) {
    const set = Array.isArray(uids) ? uids.join(',') : String(uids);
    await this.command('UID', 'STORE', set, `${action}.SILENT`, `(${flags.join(' ')})`);
  }

  async append(path, raw, flags = ['\\Seen']) {
    await this.command('APPEND', quote(path), `(${flags.join(' ')})`, { literal: Buffer.from(raw) });
  }

  async logout() {
    if (this.closed) return;
    try { await this.command('LOGOUT'); } catch { /* closing anyway */ }
    this.sock?.end();
    this.closed = true;
  }
}
