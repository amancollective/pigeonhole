// Pretend mail servers and APIs for the tests: an IMAP server and an SMTP server on
// local ports, and a fetch() that answers like Google, Microsoft and your app's webhook.
import net from 'node:net';

const crlf = (s) => s.replace(/\r?\n/g, '\r\n');

/** A message to put in a pretend mailbox. */
export function mail({ from = 'Ravi Shah <ravi@kestrel.example>', to = 'dana@lumen.example', subject = 'Hello', text = 'Hi there.', messageId, inReplyTo, date = 'Fri, 18 Dec 2026 10:00:00 +0000', extra = '' } = {}) {
  return crlf(`From: ${from}\nTo: ${to}\nSubject: ${subject}\nDate: ${date}\nMessage-ID: <${messageId ?? `${Math.random().toString(36).slice(2)}@kestrel.example`}>\n${inReplyTo ? `In-Reply-To: <${inReplyTo}>\n` : ''}${extra}MIME-Version: 1.0\nContent-Type: text/plain; charset=utf-8\n\n${text}\n`);
}

export function bounceMail(recipient, originalId) {
  return crlf(`From: Mail Delivery System <MAILER-DAEMON@mx.lumen.example>\nTo: dana@lumen.example\nSubject: Undelivered Mail Returned to Sender\nDate: Fri, 18 Dec 2026 10:05:00 +0000\nMessage-ID: <bounce-${Math.random().toString(36).slice(2)}@mx.lumen.example>\nMIME-Version: 1.0\nContent-Type: multipart/report; report-type=delivery-status; boundary="b1"\n\n--b1\nContent-Type: text/plain\n\nYour message to ${recipient} couldn't be delivered.\n--b1\nContent-Type: message/delivery-status\n\nReporting-MTA: dns; mx.lumen.example\n\nFinal-Recipient: rfc822; ${recipient}\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 <${recipient}>: Recipient address rejected: User unknown\n--b1\nContent-Type: text/rfc822-headers\n\nMessage-ID: <${originalId}>\n--b1--\n`);
}

/** An IMAP server with an INBOX and a Sent folder. */
export function imapServer({ users = { 'dana@lumen.example': 'correct-password' } } = {}) {
  const boxes = { INBOX: { uidValidity: 7001, uidNext: 1, msgs: [] }, Sent: { uidValidity: 7002, uidNext: 1, msgs: [] } };
  const add = (box, raw, flags = []) => { const b = boxes[box]; const m = { uid: b.uidNext++, flags: new Set(flags), raw: Buffer.from(raw), date: new Date('2026-12-18T10:00:00Z') }; b.msgs.push(m); return m; };
  const sessions = [];
  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0), selected = null, authed = false, pendingLiteral = null;
    sessions.push(sock);
    const w = (s) => sock.write(s);
    w('* OK [CAPABILITY IMAP4rev1] Pretend IMAP ready\r\n');
    const fetchItems = (m, seq, items) => {
      const parts = [`UID ${m.uid}`];
      if (/FLAGS/.test(items)) parts.push(`FLAGS (${[...m.flags].join(' ')})`);
      if (/INTERNALDATE/.test(items)) parts.push('INTERNALDATE "18-Dec-2026 10:00:00 +0000"');
      if (/RFC822\.SIZE/.test(items)) parts.push(`RFC822.SIZE ${m.raw.length}`);
      const chunks = [];
      const hf = items.match(/BODY\.PEEK\[HEADER\.FIELDS \(([^)]*)\)\]/);
      let out = `* ${seq} FETCH (${parts.join(' ')}`;
      if (hf) {
        const names = hf[1].toLowerCase().split(' ');
        const head = m.raw.toString('utf8').split(/\r\n\r\n/)[0].replace(/\r\n[ \t]/g, ' ').split('\r\n').filter((l) => names.includes(l.split(':')[0].toLowerCase())).join('\r\n') + '\r\n\r\n';
        out += ` BODY[HEADER.FIELDS (${hf[1]})] {${Buffer.byteLength(head)}}\r\n`;
        chunks.push(out, head);
        out = '';
      }
      if (/BODY\.PEEK\[\]/.test(items)) { out += ` BODY[] {${m.raw.length}}\r\n`; chunks.push(out, m.raw); out = ''; }
      chunks.push(out + ')\r\n');
      for (const c of chunks) w(c);
    };
    const uidSet = (set, box) => {
      const out = new Set();
      for (const part of set.split(',')) {
        const [a, b] = part.split(':');
        const max = box.msgs.length ? box.msgs[box.msgs.length - 1].uid : 0;
        const lo = Number(a === '*' ? max : a), hi = b === undefined ? lo : Number(b === '*' ? Math.max(max, lo) : b);
        for (const m of box.msgs) if (m.uid >= Math.min(lo, hi) && m.uid <= Math.max(lo, hi)) out.add(m);
        if (b === '*' && box.msgs.length && lo > max) out.add(box.msgs[box.msgs.length - 1]);
      }
      return [...out];
    };
    const handle = (line, literal) => {
      const [tag, cmd0, ...rest] = line.split(' ');
      const cmd = String(cmd0).toUpperCase();
      const args = rest.join(' ');
      const unq = (s) => s.replace(/^"|"$/g, '').replace(/\\(.)/g, '$1');
      if (cmd === 'CAPABILITY') { w('* CAPABILITY IMAP4rev1 AUTH=PLAIN AUTH=XOAUTH2 UIDPLUS\r\n'); return w(`${tag} OK done\r\n`); }
      if (cmd === 'NOOP') return w(`${tag} OK done\r\n`);
      if (cmd === 'LOGIN') {
        const m = args.match(/^("(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*"|\S+)$/);
        if (m && users[unq(m[1])] === unq(m[2])) { authed = true; return w(`${tag} OK Logged in\r\n`); }
        return w(`${tag} NO [AUTHENTICATIONFAILED] Invalid credentials\r\n`);
      }
      if (cmd === 'LOGOUT') { w('* BYE See you\r\n'); w(`${tag} OK bye\r\n`); return sock.end(); }
      if (!authed) return w(`${tag} BAD Log in first\r\n`);
      if (cmd === 'LIST') { w('* LIST (\\HasNoChildren) "/" "INBOX"\r\n'); w('* LIST (\\HasNoChildren \\Sent) "/" "Sent"\r\n'); w('* LIST (\\Noselect \\HasChildren) "/" "Archive"\r\n'); return w(`${tag} OK done\r\n`); }
      if (cmd === 'SELECT' || cmd === 'EXAMINE') {
        const name = unq(args);
        const b = boxes[name];
        if (!b) return w(`${tag} NO [NONEXISTENT] No such mailbox\r\n`);
        selected = b;
        w(`* ${b.msgs.length} EXISTS\r\n* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* OK [PERMANENTFLAGS (\\Seen \\Deleted \\*)] ok\r\n* OK [UIDVALIDITY ${b.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${b.uidNext}] Predicted next UID\r\n`);
        return w(`${tag} OK [${cmd === 'EXAMINE' ? 'READ-ONLY' : 'READ-WRITE'}] done\r\n`);
      }
      if (cmd === 'UID') {
        const [sub, ...more] = args.split(' ');
        const rest2 = more.join(' ');
        if (!selected) return w(`${tag} BAD No mailbox selected\r\n`);
        if (sub.toUpperCase() === 'SEARCH') {
          let list = selected.msgs;
          if (/UNSEEN/i.test(rest2)) list = list.filter((m) => !m.flags.has('\\Seen'));
          const um = rest2.match(/UID (\S+)/i);
          if (um) list = uidSet(um[1], selected);
          w(`* SEARCH${list.map((m) => ` ${m.uid}`).join('')}\r\n`);
          return w(`${tag} OK done\r\n`);
        }
        if (sub.toUpperCase() === 'FETCH') {
          const [set, ...it] = more;
          for (const m of uidSet(set, selected)) fetchItems(m, selected.msgs.indexOf(m) + 1, it.join(' '));
          return w(`${tag} OK done\r\n`);
        }
        if (sub.toUpperCase() === 'STORE') {
          const [set, action, ...flags] = more;
          const fl = flags.join(' ').replace(/[()]/g, '').split(' ').filter(Boolean);
          for (const m of uidSet(set, selected)) for (const f of fl) action.startsWith('+') ? m.flags.add(f) : m.flags.delete(f);
          return w(`${tag} OK done\r\n`);
        }
      }
      if (cmd === 'APPEND') {
        const name = unq(args.match(/^("[^"]*"|\S+)/)[1]);
        if (!boxes[name]) return w(`${tag} NO [TRYCREATE] No such mailbox\r\n`);
        add(name, literal, ['\\Seen']);
        return w(`${tag} OK [APPENDUID ${boxes[name].uidValidity} ${boxes[name].uidNext - 1}] done\r\n`);
      }
      w(`${tag} BAD Unknown command\r\n`);
    };
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        if (pendingLiteral) {
          if (!pendingLiteral.lit) {
            if (buf.length < pendingLiteral.n) return;
            pendingLiteral.lit = Buffer.from(buf.subarray(0, pendingLiteral.n));
            buf = buf.subarray(pendingLiteral.n);
          }
          const lit = pendingLiteral.lit;
          const nl = buf.indexOf('\r\n');
          if (nl < 0) return;
          const tail = buf.toString('utf8', 0, nl);
          buf = buf.subarray(nl + 2);
          const head = pendingLiteral.line;
          pendingLiteral = null;
          handle(head + tail, Buffer.from(lit));
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.toString('utf8', 0, nl);
        buf = buf.subarray(nl + 2);
        const lm = line.match(/^(.*) \{(\d+)\}$/);
        if (lm) { pendingLiteral = { line: lm[1], n: Number(lm[2]) }; w('+ Ready for literal data\r\n'); continue; }
        handle(line, null);
      }
    });
    sock.on('error', () => {});
  });
  return { server, boxes, add, users, sessions };
}

/** An SMTP server that keeps what it's sent. Addresses at nowhere.example are refused. */
export function smtpServer({ users = { 'dana@lumen.example': 'correct-password' } } = {}) {
  const sent = [];
  const server = net.createServer((sock) => {
    let buf = '', data = null, authed = false, env = { from: null, to: [] };
    const w = (s) => sock.write(s + '\r\n');
    w('220 smtp.pretend ESMTP');
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      for (;;) {
        if (data !== null) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          data += buf.slice(0, end + 2);
          buf = buf.slice(end + 5);
          sent.push({ from: env.from, to: env.to, raw: data.replace(/^\.\./gm, '.') });
          data = null;
          env = { from: null, to: [] };
          w('250 2.0.0 Ok: queued');
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const up = line.toUpperCase();
        if (up.startsWith('EHLO')) { w('250-smtp.pretend'); w('250-AUTH PLAIN LOGIN'); w('250 SIZE 10240000'); } else if (up.startsWith('AUTH PLAIN ')) {
          const [, u, p] = Buffer.from(line.slice(11), 'base64').toString('utf8').split('\x00');
          if (users[u] === p) { authed = true; w('235 2.7.0 Authentication successful'); } else w('535 5.7.8 Error: authentication failed');
        } else if (up.startsWith('MAIL FROM:')) { if (!authed) w('530 5.7.0 Must authenticate'); else { env.from = line.match(/<([^>]*)>/)[1]; w('250 2.1.0 Ok'); } } else if (up.startsWith('RCPT TO:')) {
          const a = line.match(/<([^>]*)>/)[1];
          if (a.endsWith('@nowhere.example')) w(`550 5.1.1 <${a}>: Recipient address rejected: User unknown`); else { env.to.push(a); w('250 2.1.5 Ok'); }
        } else if (up === 'DATA') { data = ''; w('354 End data with <CR><LF>.<CR><LF>'); } else if (up === 'QUIT') { w('221 2.0.0 Bye'); sock.end(); } else w('502 5.5.2 Error: command not recognized');
      }
    });
    sock.on('error', () => {});
  });
  return { server, sent, users };
}

export const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

const json = (status, data, headers = {}) => new Response(data === null ? null : JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const b64u = (s) => Buffer.from(s).toString('base64url');

/** A fetch() for Google, Microsoft and webhooks. */
export function fakeWeb() {
  const web = {
    calls: [], hooks: [], hookStatus: 200, throttleOnce: false,
    google: { access: 'g-access-1', messages: [], historyId: 100, history: [], sent: [], refreshes: 0 },
    ms: { access: 'm-access-1', messages: [], sent: [], refreshes: 0 },
  };
  const g = web.google, ms = web.ms;
  web.gmailAdd = (raw, labels = ['INBOX', 'UNREAD']) => {
    const id = `g${g.messages.length + 1}x`;
    g.messages.push({ id, threadId: `t-${id}`, raw, labelIds: labels, internalDate: String(Date.parse('2026-12-18T10:00:00Z')) });
    g.historyId++;
    g.history.push({ id: String(g.historyId), messagesAdded: [{ message: { id, labelIds: labels } }] });
    return id;
  };
  web.graphAdd = (raw, { from = 'ravi@kestrel.example', subject = 'Hello', at = '2026-12-18T10:00:00Z', headers = [] } = {}) => {
    const id = `AAMk${ms.messages.length + 1}`;
    ms.messages.push({ id, raw, isRead: false, subject, from: { emailAddress: { name: 'Ravi Shah', address: from } }, toRecipients: [{ emailAddress: { name: '', address: 'sam@contoso.example' } }], receivedDateTime: at, bodyPreview: 'Hi there.', internetMessageId: `<${id}@kestrel.example>`, conversationId: `c-${id}`, internetMessageHeaders: headers });
    return id;
  };
  web.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method ?? 'GET';
    const auth = init.headers?.Authorization ?? '';
    web.calls.push(`${method} ${u.host}${u.pathname}`);
    const form = () => Object.fromEntries(new URLSearchParams(init.body));
    // Tokens
    if (u.href === 'https://oauth2.googleapis.com/token' || /login\.microsoftonline\.com\/.+\/token$/.test(u.href)) {
      const p = form();
      const isG = u.host.includes('google');
      const side = isG ? g : ms;
      if (p.client_secret !== 'secret') return json(401, { error: 'invalid_client' });
      if (p.grant_type === 'authorization_code') return p.code === 'good-code' ? json(200, { access_token: side.access, refresh_token: 'refresh-1', expires_in: 3599 }) : json(400, { error: 'invalid_grant', error_description: 'Bad code' });
      if (p.grant_type === 'refresh_token') { side.refreshes++; side.access = `${isG ? 'g' : 'm'}-access-${side.refreshes + 1}`; return json(200, { access_token: side.access, expires_in: 3599 }); }
    }
    // Gmail
    if (u.host === 'gmail.googleapis.com') {
      if (auth !== `Bearer ${g.access}`) return json(401, { error: { code: 401, message: 'Invalid Credentials' } });
      const p = u.pathname.replace('/gmail/v1/users/me', '');
      if (p === '/profile') return json(200, { emailAddress: 'Dana.Ortiz@gmail.com', historyId: String(g.historyId) });
      if (p === '/labels') return json(200, { labels: [{ id: 'INBOX', name: 'INBOX', type: 'system' }, { id: 'SENT', name: 'SENT', type: 'system' }, { id: 'Label_1', name: 'Clients', type: 'user' }] });
      if (p === '/messages' && method === 'GET') {
        let list = g.messages.filter((m) => m.labelIds.includes(u.searchParams.get('labelIds') ?? 'INBOX'));
        if (/is:unread/.test(u.searchParams.get('q') ?? '')) list = list.filter((m) => m.labelIds.includes('UNREAD'));
        list = [...list].reverse();
        const start = Number(u.searchParams.get('pageToken') ?? 0), n = Number(u.searchParams.get('maxResults') ?? 100);
        return json(200, { messages: list.slice(start, start + n).map((m) => ({ id: m.id, threadId: m.threadId })), ...(start + n < list.length ? { nextPageToken: String(start + n) } : {}) });
      }
      if (p === '/messages/send') { const b = JSON.parse(init.body); g.sent.push(b); return json(200, { id: 'gsent1', threadId: b.threadId ?? 'tnew', labelIds: ['SENT'] }); }
      if (p === '/history') {
        const start = Number(u.searchParams.get('startHistoryId'));
        if (start < 50) return json(404, { error: { code: 404, message: 'Requested entity was not found.' } });
        return json(200, { history: g.history.filter((h) => Number(h.id) > start), historyId: String(g.historyId) });
      }
      let m = p.match(/^\/messages\/([^/]+)\/modify$/);
      if (m) { const msg = g.messages.find((x) => x.id === m[1]); const b = JSON.parse(init.body); msg.labelIds = msg.labelIds.filter((l) => !(b.removeLabelIds ?? []).includes(l)).concat(b.addLabelIds ?? []); return json(200, { id: msg.id, labelIds: msg.labelIds }); }
      m = p.match(/^\/messages\/([^/]+)$/);
      if (m) {
        const msg = g.messages.find((x) => x.id === m[1]);
        if (!msg) return json(404, { error: { code: 404, message: 'Requested entity was not found.' } });
        if (u.searchParams.get('format') === 'raw') return json(200, { id: msg.id, threadId: msg.threadId, labelIds: msg.labelIds, internalDate: msg.internalDate, raw: b64u(msg.raw), sizeEstimate: msg.raw.length });
        const want = u.searchParams.getAll('metadataHeaders').map((h) => h.toLowerCase());
        const headers = msg.raw.split('\r\n\r\n')[0].replace(/\r\n[ \t]/g, ' ').split('\r\n').map((l) => ({ name: l.slice(0, l.indexOf(':')), value: l.slice(l.indexOf(':') + 1).trim() })).filter((h) => want.includes(h.name.toLowerCase()));
        return json(200, { id: msg.id, threadId: msg.threadId, labelIds: msg.labelIds, snippet: 'Hi there &amp; welcome', internalDate: msg.internalDate, sizeEstimate: msg.raw.length, payload: { headers } });
      }
    }
    // Microsoft Graph
    if (u.host === 'graph.microsoft.com') {
      if (web.throttleOnce) { web.throttleOnce = false; return json(429, { error: { code: 'ApplicationThrottled', message: 'Too many requests' } }, { 'Retry-After': '1' }); }
      if (auth !== `Bearer ${ms.access}`) return json(401, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired.' } });
      const p = decodeURIComponent(u.pathname.replace('/v1.0/me', ''));
      if (p === '') return json(200, { mail: 'Sam@Contoso.example', userPrincipalName: 'sam@contoso.example', displayName: 'Sam Lee' });
      if (p === '/mailFolders') return json(200, { value: [{ id: 'f-inbox', displayName: 'Inbox', unreadItemCount: 1 }, { id: 'f-sent', displayName: 'Sent Items', unreadItemCount: 0 }] });
      if (p === '/sendMail') { ms.sent.push(Buffer.from(init.body, 'base64').toString('utf8')); return new Response(null, { status: 202 }); }
      if (p === '/mailFolders/inbox/messages') {
        let list = [...ms.messages];
        const f = u.searchParams.get('$filter') ?? '';
        const ge = f.match(/receivedDateTime ge (\S+)/);
        if (ge) list = list.filter((m) => m.receivedDateTime >= ge[1]);
        if (/isRead eq false/.test(f)) list = list.filter((m) => !m.isRead);
        list.sort((a, b) => (u.searchParams.get('$orderby') ?? '').includes('asc') ? a.receivedDateTime.localeCompare(b.receivedDateTime) : b.receivedDateTime.localeCompare(a.receivedDateTime));
        const top = Number(u.searchParams.get('$top') ?? 10), skip = Number(u.searchParams.get('$skip') ?? 0);
        const next = skip + top < list.length ? (() => { const n = new URL(u); n.searchParams.set('$skip', String(skip + top)); return n.href; })() : null;
        return json(200, { value: list.slice(skip, skip + top).map(({ raw, ...m }) => m), ...(next ? { '@odata.nextLink': next } : {}) });
      }
      let m = p.match(/^\/messages\/([^/]+)\/\$value$/);
      if (m) { const msg = ms.messages.find((x) => x.id === m[1]); return msg ? new Response(msg.raw, { status: 200 }) : json(404, { error: { code: 'ErrorItemNotFound', message: 'Not found' } }); }
      m = p.match(/^\/messages\/([^/]+)$/);
      if (m) {
        const msg = ms.messages.find((x) => x.id === m[1]);
        if (!msg) return json(404, { error: { code: 'ErrorItemNotFound', message: 'Not found' } });
        if (method === 'PATCH') { Object.assign(msg, JSON.parse(init.body)); return json(200, { id: msg.id, isRead: msg.isRead }); }
        return json(200, { id: msg.id, isRead: msg.isRead, conversationId: msg.conversationId, receivedDateTime: msg.receivedDateTime });
      }
    }
    // Your app
    if (u.href === 'https://app.example/hooks') {
      web.hooks.push({ headers: init.headers, body: init.body });
      return new Response('ok', { status: web.hookStatus });
    }
    return json(404, { error: `no fake for ${method} ${url}` });
  };
  return web;
}
