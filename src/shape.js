// The one shape every provider's messages come back in.
import { parse, snippet as snip, bounce } from './mime.js';

export class ProviderError extends Error {
  constructor(message, { status, code, retryable = false } = {}) { super(message); this.name = 'ProviderError'; this.status = status; this.code = code; this.retryable = retryable; }
}

const b64u = (s) => btoa(unescape(encodeURIComponent(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => decodeURIComponent(escape(atob(String(s).replace(/-/g, '+').replace(/_/g, '/'))));

/** A message id for the API: the account, then the provider's own reference. */
export const messageId = (accountId, ref) => `${accountId}~${b64u(ref)}`;
export function splitId(id) {
  const m = String(id ?? '').match(/^(acc_[a-z0-9]+)~([A-Za-z0-9_-]+)$/);
  if (!m) return null;
  try { return { account: m[1], ref: unb64u(m[2]) }; } catch { return null; }
}

/** The summary shape, from a parsed message (headers at least). */
export function summary(account, ref, p, { unread = false, folder = null, threadId = null, date = null, snippet = null, size = null } = {}) {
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
export function full(account, ref, raw, extra = {}) {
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
