// Pretend mailboxes for the demo. A SimProvider behaves like a real provider: it lists,
// reads, sends and reports new mail, using messages made with mime.js. Mail sent to
// another pretend account arrives there, and mail to nowhere.example bounces.
import { build, parse } from './mime.js';
import { summary, full, ProviderError } from './shape.js';

export class SimWorld {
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

export function simProvider(world, { account, secrets, log = () => {} }) {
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
export const DEMO_ACCOUNTS = [
  ['ops@northwind.example', 'imap', 'Northwind Ops'], ['dana@gmail.example', 'gmail', 'Dana Ortiz'], ['sales@kestrel.example', 'microsoft', 'Kestrel Sales'],
  ['help@fernway.example', 'imap', 'Fernway Help'], ['leo@outlook.example', 'microsoft', 'Leo Park'], ['billing@acme.example', 'gmail', 'Acme Billing'],
  ['ana@lumen.example', 'imap', 'Ana Silva'], ['hr@kestrel.example', 'microsoft', 'Kestrel HR'], ['tom@gmail.example', 'gmail', 'Tom Reid'],
  ['noreply@acme.example', 'imap', 'Acme'], ['press@fernway.example', 'imap', 'Fernway Press'], ['ceo@lumen.example', 'gmail', 'Mia Chen'],
];

export const DEMO_MAIL = [
  ['dana@gmail.example', 'Ravi Shah <ravi@partner.example>', 'Contract draft v2', 'Hi Dana,\n\nHere\'s the second draft with the changes from Tuesday. The payment terms are now 30 days.\n\nRavi'],
  ['ana@lumen.example', 'Dana Ortiz <dana@client.example>', 'Invoice 1042', 'Hi Ana,\n\nInvoice 1042 is paid. Thanks for the quick turnaround.\n\nDana'],
  ['hr@kestrel.example', 'Mia Chen <mia@candidate.example>', 'Interview on Thursday', 'Hello,\n\nThursday at 2 works for me. Should I bring anything?\n\nMia'],
  ['ops@northwind.example', 'Status Bot <status@vendor.example>', 'Scheduled maintenance, Sunday 02:00', 'The database will be read-only for about 20 minutes on Sunday at 02:00 UTC.'],
  ['help@fernway.example', 'Jo Banks <jo@customer.example>', 'Can\'t find my order', 'Hi, I ordered a trail pack last week and haven\'t had a shipping email. Order 88213.'],
  ['sales@kestrel.example', 'Priya Nair <priya@buyer.example>', 'Quote for 40 seats', 'Could you send a quote for 40 seats, billed yearly?'],
  ['ana@lumen.example', 'Leo Park <leo@studio.example>', 'Photos from the shoot', 'All 120 are in the shared folder. My favourites are 14 and 87.'],
];

/** Fills the demo world, and returns the accounts to add. */
export function demoWorld(world) {
  for (const [email] of DEMO_ACCOUNTS) world.box(email);
  for (const [to, from, subject, text] of DEMO_MAIL) world.write(to, { from, subject, text });
  return DEMO_ACCOUNTS.map(([email, provider, name]) => ({ email, provider, name }));
}

/** The settings check for IMAP accounts in the demo, where nothing is really connected. */
export function demoSettings(s) {
  return { user: s.user, imap: { host: String(s.imap?.host || 'imap.example.com'), port: Number(s.imap?.port || 993), secure: true }, smtp: { host: String(s.smtp?.host || 'smtp.example.com'), port: Number(s.smtp?.port || 465), secure: true } };
}
