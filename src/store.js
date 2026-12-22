// Accounts, API keys, webhooks, sync state and logs, kept in one JSON file (or in memory,
// for the demo). Messages aren't kept: Pigeonhole reads them from the provider each time.
import { newId } from './crypto.js';

export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const MAX = { logs: 500, sent: 5000, deliveries: 1000, events: 200 };

export class Store {
  constructor({ now = () => Date.now(), persist = null } = {}) {
    this.now = now;
    this.persist = persist;
    const saved = persist?.load() ?? null;
    this.data = { version: 1, accounts: [], keys: [], webhooks: [], deliveries: [], events: [], sent: [], logs: [], oauth: {}, ...(saved ?? {}) };
  }
  save() { this.persist?.save(this.data); }
  iso() { return new Date(this.now()).toISOString(); }

  get accounts() { return this.data.accounts; }
  account(id) {
    const a = this.data.accounts.find((x) => x.id === id);
    if (!a) throw new InputError(`There's no account ${id}.`, 404);
    return a;
  }
  accountByEmail(email) { return this.data.accounts.find((x) => x.email === String(email).toLowerCase()) ?? null; }
  addAccount(a) {
    const acc = { id: newId('acc_'), createdAt: this.iso(), status: 'connecting', lastError: null, lastSync: null, sync: {}, ...a, email: String(a.email).toLowerCase() };
    this.data.accounts.push(acc);
    this.save();
    return acc;
  }
  updateAccount(id, patch) { Object.assign(this.account(id), patch); this.save(); return this.account(id); }
  removeAccount(id) { this.account(id); this.data.accounts = this.data.accounts.filter((x) => x.id !== id); this.save(); }

  get keys() { return this.data.keys; }
  addKey(k) { const key = { id: newId('key_'), createdAt: this.iso(), lastUsed: null, ...k }; this.data.keys.push(key); this.save(); return key; }
  removeKey(id) { if (!this.data.keys.some((k) => k.id === id)) throw new InputError('That key isn\'t here any more.', 404); this.data.keys = this.data.keys.filter((k) => k.id !== id); this.save(); }

  get webhooks() { return this.data.webhooks; }
  webhook(id) { const w = this.data.webhooks.find((x) => x.id === id); if (!w) throw new InputError('That webhook isn\'t here any more.', 404); return w; }
  addWebhook(w) { const hook = { id: newId('wh_'), createdAt: this.iso(), enabled: true, ...w }; this.data.webhooks.push(hook); this.save(); return hook; }
  removeWebhook(id) { this.webhook(id); this.data.webhooks = this.data.webhooks.filter((x) => x.id !== id); this.data.deliveries = this.data.deliveries.filter((d) => d.webhook !== id); this.save(); }

  /** Events are kept for a while, so you can see them in the dashboard and fetch them with GET /v1/events. */
  addEvent(e) {
    const ev = { id: newId('evt_'), createdAt: this.iso(), ...e };
    this.data.events.unshift(ev);
    if (this.data.events.length > MAX.events) this.data.events.length = MAX.events;
    for (const w of this.data.webhooks) {
      if (!w.enabled || !(w.events.includes('*') || w.events.includes(ev.type))) continue;
      if (w.accounts?.length && !w.accounts.includes(ev.account)) continue;
      this.data.deliveries.push({ id: newId('dl_'), webhook: w.id, event: ev.id, attempts: 0, nextAt: this.now(), status: 'pending', lastError: null, lastStatus: null });
    }
    if (this.data.deliveries.length > MAX.deliveries) this.data.deliveries.splice(0, this.data.deliveries.length - MAX.deliveries);
    this.save();
    return ev;
  }
  event(id) { return this.data.events.find((e) => e.id === id) ?? null; }

  /** Message-IDs Pigeonhole sent, so a reply can be spotted. */
  rememberSent(messageId, account, extra = {}) {
    this.data.sent.unshift({ messageId: String(messageId).replace(/[<>]/g, ''), account, at: this.iso(), ...extra });
    if (this.data.sent.length > MAX.sent) this.data.sent.length = MAX.sent;
    this.save();
  }
  sentMatch(ids) {
    const want = new Set(ids.filter(Boolean).map((x) => String(x).replace(/[<>]/g, '')));
    return this.data.sent.find((s) => want.has(s.messageId)) ?? null;
  }

  log(level, provider, account, text) {
    this.data.logs.unshift({ at: this.iso(), level, provider, account, text: String(text).slice(0, 500) });
    if (this.data.logs.length > MAX.logs) this.data.logs.length = MAX.logs;
    this.save();
  }
}

/** Keeps the store in pigeonhole.json in a folder. Writes are gathered for a second. */
export async function fileStore(dir, opts = {}) {
  const fs = await import('node:fs');
  const path = await import('node:path');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'pigeonhole.json');
  let timer = null, latest = null;
  const flush = () => { if (!latest) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(latest), { mode: 0o600 }); fs.renameSync(tmp, file); latest = null; clearTimeout(timer); timer = null; };
  const store = new Store({ ...opts, persist: {
    load: () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } },
    save: (d) => { latest = d; if (!timer) { timer = setTimeout(flush, 1000); timer.unref?.(); } },
  } });
  store.flush = flush;
  return store;
}
