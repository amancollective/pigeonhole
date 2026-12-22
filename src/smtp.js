// A small SMTP client (RFC 5321): sign in, send one message, and say plainly what went wrong.
// It runs on the server only.
//   await sendMail({ host: 'smtp.example.com', port: 465, secure: true, user, pass }, { from, recipients, raw });
// Port 465 uses TLS from the start; port 587 (and 25) upgrade with STARTTLS, which is required
// unless you set allowPlain for a relay on your own network.

export class SmtpError extends Error {
  constructor(message, { code, reply, permanent = false, rejected } = {}) { super(message); this.name = 'SmtpError'; this.code = code; this.reply = reply; this.permanent = permanent; this.rejected = rejected; }
}

class Reader {
  constructor(sock, host, timeoutMs) {
    this.buf = '';
    this.waiting = null;
    this.lines = [];
    this.host = host;
    this.bind(sock);
    this.timeoutMs = timeoutMs;
  }
  bind(sock) {
    this.sock = sock;
    sock.on('data', (d) => { this.buf += d.toString('utf8'); this.pump(); });
    sock.on('error', (e) => this.fail(new SmtpError(`The connection to ${this.host} failed: ${e.message}`, { code: 'NETWORK' })));
    sock.on('close', () => this.fail(new SmtpError(`${this.host} closed the connection.`, { code: 'CLOSED' })));
    sock.setTimeout?.(this.timeoutMs ?? 60000, () => { this.fail(new SmtpError(`${this.host} stopped answering.`, { code: 'TIMEOUT' })); sock.destroy(); });
  }
  fail(e) { if (this.waiting) { const w = this.waiting; this.waiting = null; w.reject(e); } else this.error = e; }
  pump() {
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).replace(/\r$/, '');
      this.buf = this.buf.slice(i + 1);
      this.lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
        const reply = { code: Number(line.slice(0, 3)), lines: this.lines.map((l) => l.slice(4)), text: this.lines.map((l) => l.slice(4)).join(' ') };
        this.lines = [];
        if (this.waiting) { const w = this.waiting; this.waiting = null; w.resolve(reply); } else (this.queue ??= []).push(reply);
      }
    }
  }
  next() {
    if (this.queue?.length) return Promise.resolve(this.queue.shift());
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => { this.waiting = { resolve, reject }; });
  }
}

/** Dot-stuffs a message and makes sure every line ends in CRLF. */
export function dotStuff(raw) {
  return String(raw).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..').replace(/(\r\n)?$/, '\r\n');
}

async function open({ host, port, secure, connect, servername }) {
  if (connect) return connect();
  if (secure) { const tls = await import('node:tls'); return new Promise((res, rej) => { const s = tls.connect({ host, port, servername: servername ?? host }, () => res(s)); s.once('error', rej); }); }
  const net = await import('node:net');
  return new Promise((res, rej) => { const s = net.connect({ host, port }, () => res(s)); s.once('error', rej); });
}

/**
 * Sends one message. server: { host, port, secure, user, pass | accessToken, name, allowPlain, connect }
 * Returns { accepted, rejected, reply }.
 */
export async function sendMail(server, { from, recipients, raw }) {
  const { host, port = 587, user, pass, accessToken } = server;
  const secure = server.secure ?? port === 465;
  let sock = await open({ host, port, secure, connect: server.connect, servername: server.servername });
  const r = new Reader(sock, host, server.timeoutMs);
  const send = async (line, want) => {
    if (line !== null) sock.write(line + '\r\n');
    const reply = await r.next();
    const ok = Array.isArray(want) ? want.includes(reply.code) : reply.code === want;
    if (!ok) throw new SmtpError(`${host} said: ${reply.code} ${reply.text}`, { code: reply.code, reply, permanent: reply.code >= 500 });
    return reply;
  };
  try {
    await send(null, 220);
    const name = server.name || 'pigeonhole.localhost';
    let ehlo = await send(`EHLO ${name}`, 250);
    let caps = ehlo.lines.slice(1).map((l) => l.toUpperCase());
    if (!secure) {
      if (caps.some((c) => c === 'STARTTLS')) {
        await send('STARTTLS', 220);
        const tls = await import('node:tls');
        sock.removeAllListeners('data');
        sock = await new Promise((res, rej) => { const s = tls.connect({ socket: sock, servername: server.servername ?? host }, () => res(s)); s.once('error', rej); });
        r.bind(sock);
        ehlo = await send(`EHLO ${name}`, 250);
        caps = ehlo.lines.slice(1).map((l) => l.toUpperCase());
      } else if (!server.allowPlain && (user || accessToken)) {
        throw new SmtpError(`${host} doesn't offer STARTTLS, so the password would be sent unencrypted. Use port 465, or set allowPlain for a relay on your own network.`, { code: 'NO_TLS' });
      }
    }
    if (accessToken) {
      const sasl = Buffer.from(`user=${user}\x01auth=Bearer ${accessToken}\x01\x01`).toString('base64');
      const rep = await send(`AUTH XOAUTH2 ${sasl}`, [235, 334]).catch((e) => { throw new SmtpError(`${host} didn't accept the sign-in for ${user}. The account may need to be connected again.`, { code: 'AUTH', reply: e.reply }); });
      if (rep.code === 334) { await send('', 235).catch(() => { throw new SmtpError(`${host} didn't accept the sign-in for ${user}.`, { code: 'AUTH' }); }); }
    } else if (user) {
      const auth = caps.find((c) => c.startsWith('AUTH')) ?? '';
      const plain = Buffer.from(`\x00${user}\x00${pass}`).toString('base64');
      try {
        if (auth.includes('PLAIN') || !auth.includes('LOGIN')) await send(`AUTH PLAIN ${plain}`, 235);
        else { await send('AUTH LOGIN', 334); await send(Buffer.from(user).toString('base64'), 334); await send(Buffer.from(pass).toString('base64'), 235); }
      } catch (e) { throw new SmtpError(`${host} didn't accept the user name or password for ${user}. ${e.reply ? `It said: ${e.reply.code} ${e.reply.text}` : ''}`.trim(), { code: 'AUTH', reply: e.reply }); }
    }
    const size = caps.some((c) => c.startsWith('SIZE')) ? ` SIZE=${Buffer.byteLength(raw)}` : '';
    await send(`MAIL FROM:<${from}>${size}`, 250);
    const accepted = [], rejected = [];
    for (const rcpt of recipients) {
      try { await send(`RCPT TO:<${rcpt}>`, [250, 251]); accepted.push(rcpt); } catch (e) { if (e.code === 'CLOSED' || e.code === 'NETWORK') throw e; rejected.push({ address: rcpt, code: e.reply?.code, reason: e.reply?.text }); }
    }
    if (!accepted.length) throw new SmtpError(`${host} turned down every recipient: ${rejected.map((x) => `${x.address} (${x.code} ${x.reason})`).join(', ')}`, { code: 'RECIPIENTS', permanent: true, rejected });
    await send('DATA', 354);
    sock.write(dotStuff(raw));
    const reply = await send('.', 250);
    sock.write('QUIT\r\n');
    sock.end();
    return { accepted, rejected, reply: `${reply.code} ${reply.text}` };
  } catch (e) {
    sock.destroy();
    throw e;
  }
}
