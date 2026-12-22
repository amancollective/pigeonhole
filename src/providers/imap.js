// IMAP and SMTP accounts: any mail server. Runs on the server only.
// A message's reference is its folder, the folder's UIDVALIDITY and its UID, so a
// reference never points at the wrong message after a server renumbers a folder.
import { ImapClient } from '../imap.js';
import { sendMail } from '../smtp.js';
import { parse } from '../mime.js';
import { summary, full, ProviderError } from '../shape.js';

const HEADERS = 'BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES CONTENT-TYPE)]';
const refOf = (folder, validity, uid) => `${folder}\n${validity}\n${uid}`;
function splitRef(ref) {
  const [folder, validity, uid] = String(ref).split('\n');
  if (!folder || !Number(uid)) throw new ProviderError('That message id isn\'t one of this account\'s.', { status: 404, code: 'NOT_FOUND' });
  return { folder, validity: Number(validity), uid: Number(uid) };
}
const imapDate = (d) => { const x = new Date(d); return `${x.getUTCDate()}-${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][x.getUTCMonth()]}-${x.getUTCFullYear()}`; };

/** Checks the settings someone typed for an IMAP account. */
export function checkSettings(s) {
  const port = (v, d) => { const n = Number(v ?? d); if (!Number.isInteger(n) || n < 1 || n > 65535) throw new ProviderError(`${v} isn't a port number.`, { status: 400 }); return n; };
  const host = (v, what) => { const h = String(v ?? '').trim().toLowerCase(); if (!/^[a-z0-9.-]+$/.test(h) || !h.includes('.') && h !== 'localhost') throw new ProviderError(`Type the ${what} server's address, such as imap.example.com.`, { status: 400 }); return h; };
  const imapPort = port(s.imap?.port, 993);
  const smtpPort = port(s.smtp?.port, 465);
  return {
    user: String(s.user ?? s.email ?? '').trim(),
    imap: { host: host(s.imap?.host, 'IMAP'), port: imapPort, secure: s.imap?.secure ?? imapPort === 993 },
    smtp: { host: host(s.smtp?.host, 'SMTP'), port: smtpPort, secure: s.smtp?.secure ?? smtpPort === 465, allowPlain: Boolean(s.smtp?.allowPlain) },
    sentFolder: s.sentFolder ? String(s.sentFolder) : null,
    saveSent: s.saveSent ?? !/(^|\.)gmail\.com$|(^|\.)googlemail\.com$|office365\.com$|outlook\.com$/.test(String(s.smtp?.host ?? '')),
  };
}

export function imapProvider({ account, secrets, log, connect }) {
  const s = account.settings;
  let queue = Promise.resolve();
  /** One connection at a time per account; each call signs in, works, and signs out. */
  const withImap = (fn) => {
    const run = queue.then(async () => {
      const c = new ImapClient({ ...s.imap, connect: connect?.imap, log });
      try {
        await c.open({ user: s.user, pass: secrets.pass });
        return await fn(c);
      } catch (e) {
        if (e.name === 'ImapError') throw new ProviderError(e.message, { code: e.code, status: e.code === 'AUTH' ? 401 : 502, retryable: ['NETWORK', 'CLOSED', 'TIMEOUT'].includes(e.code) });
        throw e;
      } finally { c.logout().catch(() => {}); }
    });
    queue = run.catch(() => {});
    return run;
  };
  const open = async (c, folder, rw = false) => {
    try { return await c.select(folder, { readOnly: !rw }); } catch (e) { throw new ProviderError(`There's no folder called "${folder}" on ${account.email}.`, { status: 404, code: 'NOT_FOUND' }); }
  };
  const flagsUnread = (f) => !f.flags.some((x) => x.toLowerCase() === '\\seen');

  async function summaries(c, folder, info, uids) {
    const rows = await c.fetch(uids, `UID FLAGS INTERNALDATE RFC822.SIZE ${HEADERS}`);
    return rows.filter((r) => r.uid).sort((a, b) => b.uid - a.uid).map((r) => {
      const p = parse(r.header ?? '');
      return { row: r, parsed: p, summary: summary(account, refOf(folder, info.uidValidity, r.uid), p, { unread: flagsUnread(r), folder, date: r.internalDate, size: r.size }) };
    });
  }

  return {
    kind: 'imap',
    async info() { return withImap(async (c) => { const f = await c.list(); return { email: account.email, folders: f.length }; }); },

    async folders() {
      return withImap(async (c) => (await c.list()).filter((f) => f.selectable).map((f) => ({ id: f.path, name: f.path.toUpperCase() === 'INBOX' ? 'Inbox' : f.name, special: f.special })));
    },

    async list({ folder = 'INBOX', unread = false, limit = 25, cursor, since } = {}) {
      return withImap(async (c) => {
        const info = await open(c, folder);
        const crit = [unread ? 'UNSEEN' : 'ALL'];
        if (since) crit.push(`SINCE ${imapDate(since)}`);
        let uids = await c.search(crit.join(' '));
        if (cursor) uids = uids.filter((u) => u < Number(cursor));
        const page = uids.slice(-limit);
        const more = uids.length > page.length;
        const out = page.length ? await summaries(c, folder, info, page) : [];
        return { messages: out.map((x) => x.summary), nextCursor: more ? String(page[0]) : null };
      });
    },

    async raw(ref) {
      const r = splitRef(ref);
      return withImap(async (c) => {
        const info = await open(c, r.folder);
        if (info.uidValidity !== r.validity) throw new ProviderError('That folder was renumbered on the server, so the message id is out of date. List the messages again.', { status: 410, code: 'STALE' });
        const [row] = await c.fetch([r.uid], 'UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[]');
        if (!row?.body) throw new ProviderError('That message isn\'t on the server any more.', { status: 404, code: 'NOT_FOUND' });
        return { raw: row.body, unread: flagsUnread(row), folder: r.folder, date: row.internalDate, size: row.size };
      });
    },

    async get(ref) { const x = await this.raw(ref); return full(account, ref, x.raw, x); },

    async setUnread(ref, unread) {
      const r = splitRef(ref);
      return withImap(async (c) => {
        const info = await open(c, r.folder, true);
        if (info.uidValidity !== r.validity) throw new ProviderError('That folder was renumbered on the server, so the message id is out of date.', { status: 410, code: 'STALE' });
        await c.store([r.uid], unread ? '-FLAGS' : '+FLAGS', ['\\Seen']);
      });
    },

    async send(built, { from }) {
      try {
        const res = await sendMail({ ...s.smtp, user: s.user, pass: secrets.pass, connect: connect?.smtp }, { from: from.address, recipients: built.recipients, raw: built.raw });
        if (res.rejected.length) log('warn', `the server turned down ${res.rejected.map((x) => x.address).join(', ')}`);
        if (s.saveSent) {
          await withImap(async (c) => {
            const folders = await c.list();
            const sent = s.sentFolder ?? folders.find((f) => f.special === 'sent')?.path ?? folders.find((f) => /^(sent|sent items|sent mail|sent messages)$/i.test(f.name))?.path;
            if (sent) await c.append(sent, built.raw);
            else log('warn', 'no Sent folder found, so the sent copy wasn\'t saved');
          }).catch((e) => log('warn', `couldn't save the sent copy: ${e.message}`));
        }
        return { rejected: res.rejected };
      } catch (e) {
        if (e.name === 'SmtpError') throw new ProviderError(e.message, { status: e.code === 'AUTH' ? 401 : e.permanent ? 422 : 502, code: e.code === 'AUTH' ? 'AUTH' : 'SEND', retryable: !e.permanent });
        throw e;
      }
    },

    /** New mail in the inbox since the last look. state: { uidValidity, uidNext }. */
    async changes(state = {}) {
      return withImap(async (c) => {
        const info = await open(c, 'INBOX');
        const next = info.uidNext ?? null;
        if (!state.uidNext || state.uidValidity !== info.uidValidity) return { state: { uidValidity: info.uidValidity, uidNext: next ?? (info.exists ? (await c.search('ALL')).pop() + 1 : 1) }, items: [] };
        const uids = (await c.search(`UID ${state.uidNext}:*`)).filter((u) => u >= state.uidNext);
        if (!uids.length) return { state: { uidValidity: info.uidValidity, uidNext: Math.max(state.uidNext, next ?? 0) }, items: [] };
        const rows = await summaries(c, 'INBOX', info, uids.slice(-200));
        const items = [];
        for (const x of rows.reverse()) {
          let b = null;
          const ct = String(x.parsed.headers.find((h) => h[0] === 'content-type')?.[1] ?? '');
          if (/report-type="?delivery-status/i.test(ct) || /mailer-daemon|postmaster/i.test(x.parsed.from?.address ?? '')) {
            const [whole] = await c.fetch([x.row.uid], 'UID BODY.PEEK[]');
            if (whole?.body) b = full(account, '', whole.body).bounce;
          }
          items.push({ summary: x.summary, inReplyTo: x.parsed.inReplyTo, references: x.parsed.references, bounce: b });
        }
        return { state: { uidValidity: info.uidValidity, uidNext: Math.max(...uids) + 1 }, items };
      });
    },
  };
}

