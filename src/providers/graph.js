// Microsoft 365 and Outlook.com accounts, through Microsoft Graph. A message's reference
// is Graph's own id.
import { request } from '../http.js';
import { b64encode } from '../mime.js';
import { summary, full, ProviderError } from '../shape.js';

const API = 'https://graph.microsoft.com/v1.0/me';
const SELECT = 'id,subject,from,toRecipients,ccRecipients,receivedDateTime,isRead,bodyPreview,internetMessageId,conversationId,parentFolderId,hasAttachments';
const WELL_KNOWN = { inbox: ['Inbox', 'inbox'], sentitems: ['Sent Items', 'sent'], drafts: ['Drafts', 'drafts'], deleteditems: ['Deleted Items', 'trash'], junkemail: ['Junk Email', 'junk'], archive: ['Archive', 'archive'] };
const folderOf = (f) => (String(f).toUpperCase() === 'INBOX' ? 'inbox' : String(f));
const addr = (r) => (r?.emailAddress ? { name: r.emailAddress.name ?? '', address: String(r.emailAddress.address ?? '').toLowerCase() } : null);

export function graphProvider({ account, accessToken, fetch: f = globalThis.fetch, log = () => {}, sleep, now = () => Date.now() }) {
  async function call(url, opts = {}) {
    const full = url.startsWith('https://') ? url : `${API}${url}`;
    if (!full.startsWith('https://graph.microsoft.com/')) throw new ProviderError('That page cursor isn\'t one of Pigeonhole\'s.', { status: 400 });
    for (let i = 0; i < 2; i++) {
      const token = await accessToken(i > 0);
      try {
        return await request(f, full, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.json ? { 'Content-Type': 'application/json' } : {}), ...opts.headers }, body: opts.json ? JSON.stringify(opts.json) : opts.body, label: 'Microsoft', log, sleep, raw: opts.raw });
      } catch (e) { if (e.code === 'AUTH' && i === 0) continue; throw e; }
    }
  }
  const toSummary = (m, folder) => {
    const p = { from: addr(m.from), to: (m.toRecipients ?? []).map(addr), cc: (m.ccRecipients ?? []).map(addr), subject: m.subject ?? '', date: m.receivedDateTime ?? null, messageId: String(m.internetMessageId ?? '').replace(/[<>]/g, '') || null };
    const headers = Object.fromEntries((m.internetMessageHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value]));
    p.inReplyTo = (String(headers['in-reply-to'] ?? '').match(/<([^>]+)>/) ?? [])[1] ?? null;
    return { s: summary(account, m.id, p, { unread: !m.isRead, folder, threadId: m.conversationId ?? null, snippet: m.bodyPreview ?? '' }), p, headers };
  };

  return {
    kind: 'microsoft',
    async info() { const me = await call(''); return { email: String(me.mail || me.userPrincipalName).toLowerCase(), name: me.displayName ?? '' }; },

    async folders() {
      const r = await call('/mailFolders?$top=100');
      const named = Object.fromEntries(Object.values(WELL_KNOWN).map(([n, sp]) => [n.toLowerCase(), sp]));
      return (r.value ?? []).map((x) => ({ id: x.id, name: x.displayName, special: named[String(x.displayName).toLowerCase()] ?? null, unread: x.unreadItemCount }));
    },

    async list({ folder = 'INBOX', unread = false, limit = 25, cursor, since } = {}) {
      let url;
      if (cursor) url = cursor;
      else {
        const q = new URLSearchParams({ $top: String(limit), $select: SELECT, $orderby: 'receivedDateTime desc' });
        // Graph wants the sorted field in the filter too, first.
        const filter = [`receivedDateTime ge ${since ? new Date(since).toISOString() : '1900-01-01T00:00:00Z'}`, unread ? 'isRead eq false' : ''].filter(Boolean).join(' and ');
        if (unread || since) q.set('$filter', filter);
        url = `/mailFolders/${encodeURIComponent(folderOf(folder))}/messages?${q}`;
      }
      const r = await call(url);
      return { messages: (r.value ?? []).map((m) => toSummary(m, folder).s), nextCursor: r['@odata.nextLink'] ?? null };
    },

    async raw(ref) {
      const id = encodeURIComponent(ref);
      const [raw, m] = await Promise.all([call(`/messages/${id}/$value`, { raw: true }), call(`/messages/${id}?$select=isRead,conversationId,receivedDateTime`)]);
      return { raw, unread: !m.isRead, threadId: m.conversationId, date: m.receivedDateTime };
    },
    async get(ref) { const x = await this.raw(ref); return full(account, ref, x.raw, x); },

    async setUnread(ref, unread) { await call(`/messages/${encodeURIComponent(ref)}`, { method: 'PATCH', json: { isRead: !unread } }); },

    /** Graph sends a whole MIME message when you post it as base64 text. It saves a copy in Sent Items. */
    async send(built) {
      await call('/sendMail', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: b64encode(built.raw) });
      return {};
    },

    /** New inbox mail since the last look. state: { since, seen }. */
    async changes(state = {}) {
      if (!state.since) return { state: { since: new Date(now()).toISOString(), seen: [] }, items: [] };
      const q = new URLSearchParams({ $top: '50', $select: `${SELECT},internetMessageHeaders`, $orderby: 'receivedDateTime asc', $filter: `receivedDateTime ge ${state.since}` });
      const r = await call(`/mailFolders/inbox/messages?${q}`);
      const fresh = (r.value ?? []).filter((m) => !(state.seen ?? []).includes(m.id));
      const items = [];
      for (const m of fresh) {
        const x = toSummary(m, 'INBOX');
        let b = null;
        if (/report-type="?delivery-status/i.test(x.headers['content-type'] ?? '') || /mailer-daemon|postmaster|microsoftexchange/i.test(x.p.from?.address ?? '') || /^undeliverable:/i.test(x.p.subject)) b = (await this.get(m.id)).bounce;
        items.push({ summary: x.s, inReplyTo: x.p.inReplyTo, references: String(x.headers.references ?? '').match(/<[^>]+>/g)?.map((v) => v.slice(1, -1)) ?? [], bounce: b });
      }
      const all = r.value ?? [];
      const last = all.length ? all[all.length - 1].receivedDateTime : state.since;
      return { state: { since: last, seen: all.filter((m) => m.receivedDateTime === last).map((m) => m.id).concat(last === state.since ? state.seen ?? [] : []) }, items };
    },
  };
}
