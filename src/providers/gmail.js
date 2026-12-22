// Gmail accounts, through the Gmail API. A message's reference is Gmail's own id.
import { request } from '../http.js';
import { parse, b64decode, b64encode, htmlToText } from '../mime.js';
import { summary, full } from '../shape.js';

const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const META = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID', 'In-Reply-To', 'References', 'Content-Type'];
const SPECIAL = { INBOX: 'inbox', SENT: 'sent', DRAFT: 'drafts', TRASH: 'trash', SPAM: 'junk', STARRED: 'flagged' };

/** Runs fn over items, a few at a time. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}

export function gmailProvider({ account, accessToken, fetch: f = globalThis.fetch, log = () => {}, sleep }) {
  async function call(path, opts = {}) {
    for (let i = 0; i < 2; i++) {
      const token = await accessToken(i > 0);
      try {
        return await request(f, `${API}${path}`, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...opts.headers }, label: 'Gmail', log, sleep });
      } catch (e) { if (e.code === 'AUTH' && i === 0) continue; throw e; }
    }
  }
  const metaQuery = META.map((h) => `metadataHeaders=${encodeURIComponent(h)}`).join('&');
  async function meta(id) {
    const m = await call(`/messages/${encodeURIComponent(id)}?format=metadata&${metaQuery}`);
    const head = (m.payload?.headers ?? []).map((h) => `${h.name}: ${h.value}`).join('\r\n');
    const p = parse(head);
    const s = summary(account, m.id, p, { unread: (m.labelIds ?? []).includes('UNREAD'), folder: (m.labelIds ?? []).includes('INBOX') ? 'INBOX' : null, threadId: m.threadId, date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null, snippet: htmlToText(m.snippet ?? ''), size: m.sizeEstimate ?? null });
    return { m, p, s };
  }

  return {
    kind: 'gmail',
    async info() { const p = await call('/profile'); return { email: String(p.emailAddress).toLowerCase(), historyId: p.historyId }; },

    async folders() {
      const r = await call('/labels');
      return (r.labels ?? []).filter((l) => l.type === 'user' || SPECIAL[l.id]).map((l) => ({ id: l.id, name: l.type === 'system' ? l.name.charAt(0) + l.name.slice(1).toLowerCase() : l.name, special: SPECIAL[l.id] ?? null }));
    },

    async list({ folder = 'INBOX', unread = false, limit = 25, cursor, since } = {}) {
      const q = [unread ? 'is:unread' : '', since ? `after:${Math.floor(Date.parse(since) / 1000)}` : ''].filter(Boolean).join(' ');
      const params = new URLSearchParams({ maxResults: String(limit) });
      params.append('labelIds', String(folder).toUpperCase() === 'INBOX' ? 'INBOX' : folder);
      if (q) params.set('q', q);
      if (cursor) params.set('pageToken', cursor);
      const r = await call(`/messages?${params}`);
      const rows = await pool(r.messages ?? [], 5, (x) => meta(x.id));
      return { messages: rows.map((x) => ({ ...x.s, folder })), nextCursor: r.nextPageToken ?? null };
    },

    async raw(ref) {
      const m = await call(`/messages/${encodeURIComponent(ref)}?format=raw`);
      return { raw: b64decode(m.raw), unread: (m.labelIds ?? []).includes('UNREAD'), folder: (m.labelIds ?? []).includes('INBOX') ? 'INBOX' : null, threadId: m.threadId, date: m.internalDate ? new Date(Number(m.internalDate)).toISOString() : null, size: m.sizeEstimate };
    },
    async get(ref) { const x = await this.raw(ref); return full(account, ref, x.raw, x); },

    async setUnread(ref, unread) {
      await call(`/messages/${encodeURIComponent(ref)}/modify`, { method: 'POST', body: JSON.stringify(unread ? { addLabelIds: ['UNREAD'] } : { removeLabelIds: ['UNREAD'] }) });
    },

    async send(built, { threadId } = {}) {
      const r = await call('/messages/send', { method: 'POST', body: JSON.stringify({ raw: b64encode(built.raw, { url: true }), ...(threadId ? { threadId } : {}) }) });
      return { ref: r?.id ?? null, threadId: r?.threadId ?? null };
    },

    /** New inbox mail since the last look, from Gmail's history. state: { historyId }. */
    async changes(state = {}) {
      if (!state.historyId) return { state: { historyId: (await this.info()).historyId }, items: [] };
      const ids = [];
      let historyId = state.historyId, page = null;
      try {
        do {
          const params = new URLSearchParams({ startHistoryId: String(state.historyId), historyTypes: 'messageAdded', labelId: 'INBOX' });
          if (page) params.set('pageToken', page);
          const r = await call(`/history?${params}`);
          for (const h of r.history ?? []) for (const a of h.messagesAdded ?? []) if ((a.message.labelIds ?? []).includes('INBOX') && !ids.includes(a.message.id)) ids.push(a.message.id);
          historyId = r.historyId ?? historyId;
          page = r.nextPageToken ?? null;
        } while (page && ids.length < 500);
      } catch (e) {
        if (e.status !== 404) throw e;
        log('warn', 'the saved history point is too old, so Gmail can\'t say what changed; starting from now');
        return { state: { historyId: (await this.info()).historyId }, items: [] };
      }
      const rows = await pool(ids.slice(0, 200), 5, (id) => meta(id).catch((e) => (e.code === 'NOT_FOUND' ? null : Promise.reject(e))));
      const items = [];
      for (const x of rows.filter(Boolean)) {
        let b = null;
        const ct = x.m.payload?.headers?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
        if (/report-type="?delivery-status/i.test(ct) || /mailer-daemon|postmaster/i.test(x.p.from?.address ?? '')) b = (await this.get(x.m.id)).bounce;
        items.push({ summary: x.s, inReplyTo: x.p.inReplyTo, references: x.p.references, bounce: b });
      }
      return { state: { historyId }, items };
    },
  };
}

