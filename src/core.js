// Pigeonhole itself: accounts, the one message API over every provider, checking for new
// mail, and webhooks to your app. The server and the demo both use this.
import { InputError } from './store.js';
import { newId, newSecret, sha256Hex, sealer, signWebhook } from './crypto.js';
import { build, b64decode, parse } from './mime.js';
import { splitId, ProviderError } from './shape.js';
import { authorizeUrl, exchange, tokens, PROVIDERS } from './oauth.js';

export const EVENTS = ['message.new', 'message.reply', 'message.bounce', 'message.sent'];
const BACKOFF = [60, 300, 1800, 7200, 21600];
const LABEL = { imap: 'imap', gmail: 'gmail', microsoft: 'graph', demo: 'demo' };

export class Pigeonhole {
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
