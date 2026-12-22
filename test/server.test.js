import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start } from './helpers.js';
import { mail, bounceMail } from './fakes.js';
import { verifyWebhook } from '../src/crypto.js';

test('an IMAP account: connect, list, read, mark read, attachments', async () => {
  const t = await start();
  try {
    const wrong = await t.dash('POST', '/api/accounts/imap', { email: 'dana@lumen.example', password: 'nope', imap: { host: 'imap.lumen.example', port: 993 }, smtp: { host: 'smtp.lumen.example', port: 465 } });
    assert.equal(wrong.status, 409, JSON.stringify(wrong.data));
    assert.match(wrong.data.error, /didn't accept the user name or password for dana@lumen\.example/);
    assert.equal(wrong.data.error.includes('nope'), false);
    t.imap.add('INBOX', mail({ subject: 'Contract draft v2', text: 'Here is the draft.' }), ['\\Seen']);
    t.imap.add('INBOX', mail({ subject: 'Invoice 1042', from: 'Mia Chen <mia@kestrel.example>' }));
    const att = 'From: ravi@kestrel.example\r\nTo: dana@lumen.example\r\nSubject: Photos\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="xx"\r\n\r\n--xx\r\nContent-Type: text/plain\r\n\r\nSee attached.\r\n--xx\r\nContent-Type: image/png; name="site.png"\r\nContent-Disposition: attachment; filename="site.png"\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--xx--\r\n';
    t.imap.add('INBOX', att);
    const ok = await t.addImap();
    assert.equal(ok.status, 201, JSON.stringify(ok.data));
    assert.equal(ok.data.accounts[0].status, 'ok');
    assert.equal(JSON.stringify(ok.data).includes('correct-password'), false, 'the password never goes back');
    const list = await t.api('GET', '/v1/messages?account=dana@lumen.example');
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.data.map((m) => [m.subject, m.unread]), [['Photos', true], ['Invoice 1042', true], ['Contract draft v2', false]]);
    assert.equal(list.data.data[1].from.address, 'mia@kestrel.example');
    const unread = await t.api('GET', '/v1/messages?account=dana@lumen.example&unread=true&limit=1');
    assert.equal(unread.data.data.length, 1);
    assert.ok(unread.data.nextCursor);
    const page2 = await t.api('GET', `/v1/messages?account=dana@lumen.example&unread=true&limit=1&cursor=${unread.data.nextCursor}`);
    assert.equal(page2.data.data[0].subject, 'Invoice 1042');
    const one = await t.api('GET', `/v1/messages/${encodeURIComponent(list.data.data[0].id)}`);
    assert.equal(one.data.text, 'See attached.');
    assert.deepEqual(one.data.attachments.map((a) => [a.id, a.filename, a.contentType, a.size]), [['2', 'site.png', 'image/png', 8]]);
    const file = await t.api('GET', `/v1/messages/${encodeURIComponent(list.data.data[0].id)}/attachments/2`);
    assert.equal(file.status, 200);
    assert.equal(file.data.toString('base64'), 'iVBORw0KGgo=');
    assert.match(file.headers.get('content-disposition'), /site\.png/);
    const read = await t.api('PATCH', `/v1/messages/${encodeURIComponent(list.data.data[1].id)}`, { unread: false });
    assert.equal(read.status, 200);
    assert.ok(t.imap.boxes.INBOX.msgs[1].flags.has('\\Seen'));
    const folders = await t.api('GET', `/v1/accounts/${ok.data.accounts[0].id}/folders`);
    assert.deepEqual(folders.data.data.map((f) => [f.name, f.special]), [['Inbox', 'inbox'], ['Sent', 'sent']]);
    const bad = await t.api('GET', '/v1/messages/nonsense');
    assert.equal(bad.status, 404);
    const noKey = await fetch(`${t.base}/v1/messages?account=dana@lumen.example`);
    assert.equal(noKey.status, 401);
  } finally { await t.stop(); }
});

test('sending over SMTP saves a copy, and replies and bounces come back as events', async () => {
  const t = await start();
  try {
    await t.addImap();
    const hook = await t.dash('POST', '/api/webhooks', { url: 'https://app.example/hooks', events: ['message.new', 'message.reply', 'message.bounce', 'message.sent'] });
    assert.equal(hook.status, 201);
    const secret = hook.data.secret;
    assert.match(secret, /^whsec_/);
    const sent = await t.api('POST', '/v1/messages/send', { account: 'dana@lumen.example', to: ['ravi@kestrel.example', 'ghost@nowhere.example'], subject: 'Contract draft v2', text: 'Here it is.\n.\nThanks', attachments: [{ filename: 'draft.txt', content: Buffer.from('v2').toString('base64') }] });
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    assert.deepEqual(sent.data.rejected.map((r) => [r.address, r.code]), [['ghost@nowhere.example', 550]]);
    assert.equal(t.smtp.sent.length, 1);
    assert.deepEqual(t.smtp.sent[0].to, ['ravi@kestrel.example']);
    assert.match(t.smtp.sent[0].raw, /\r\n\.\r\nThanks/, 'dot-stuffed line comes through as one dot');
    assert.equal(t.imap.boxes.Sent.msgs.length, 1, 'a copy is saved in Sent');
    // Ravi answers, and the address that didn't exist bounces.
    t.imap.add('INBOX', mail({ subject: 'Re: Contract draft v2', inReplyTo: sent.data.messageId, text: 'Looks good.' }));
    t.imap.add('INBOX', bounceMail('ghost@nowhere.example', sent.data.messageId));
    t.clock.t += 61e3;
    await t.ph.tick();
    const types = t.ph.store.data.events.map((e) => e.type).reverse();
    assert.deepEqual(types, ['message.sent', 'message.new', 'message.reply', 'message.new', 'message.bounce']);
    const b = t.ph.store.data.events.find((e) => e.type === 'message.bounce');
    assert.equal(b.data.bounce.recipient, 'ghost@nowhere.example');
    assert.equal(b.data.original, sent.data.messageId);
    assert.equal(t.web.hooks.length, 5);
    const h = t.web.hooks[2];
    assert.equal(h.headers['Pigeonhole-Event'], 'message.reply');
    assert.equal(await verifyWebhook(secret, h.body, h.headers['Pigeonhole-Signature'], { now: t.clock.t }), true);
    const payload = JSON.parse(h.body);
    assert.equal(payload.account, 'dana@lumen.example');
    assert.equal(payload.data.repliesTo, sent.data.messageId);
    // Nothing new, nothing sent again.
    t.clock.t += 61e3;
    await t.ph.tick();
    assert.equal(t.web.hooks.length, 5);
    // Reply to a message through the API.
    const list = await t.api('GET', '/v1/messages?account=dana@lumen.example');
    const reply = await t.api('POST', '/v1/messages/send', { account: 'dana@lumen.example', replyTo: list.data.data.find((m) => m.subject.startsWith('Re:')).id, text: 'Great, signing today.' });
    assert.equal(reply.status, 202, JSON.stringify(reply.data));
    assert.match(t.smtp.sent[1].raw, /Subject: Re: Contract draft v2/);
    assert.match(t.smtp.sent[1].raw, /In-Reply-To: <[^>]+@kestrel\.example>/);
    assert.deepEqual(t.smtp.sent[1].to, ['ravi@kestrel.example']);
    const events = await t.api('GET', '/v1/events?type=message.bounce');
    assert.equal(events.data.data.length, 1);
  } finally { await t.stop(); }
});

test('webhooks that fail are tried again later', async () => {
  const t = await start();
  try {
    await t.addImap();
    await t.dash('POST', '/api/webhooks', { url: 'https://app.example/hooks', events: ['message.new'] });
    t.web.hookStatus = 500;
    t.imap.add('INBOX', mail({ subject: 'One' }));
    t.clock.t += 61e3;
    await t.ph.tick();
    assert.equal(t.web.hooks.length, 1);
    let s = (await t.dash('GET', '/api/state')).data;
    assert.equal(s.webhooks[0].pending, 1);
    assert.match(s.webhooks[0].lastError, /answered 500/);
    t.web.hookStatus = 200;
    t.clock.t += 30e3;
    await t.ph.deliver();
    assert.equal(t.web.hooks.length, 1, 'waits a minute before trying again');
    t.clock.t += 31e3;
    await t.ph.deliver();
    assert.equal(t.web.hooks.length, 2);
    s = (await t.dash('GET', '/api/state')).data;
    assert.equal(s.webhooks[0].delivered, 1);
    const plain = await t.dash('POST', '/api/webhooks', { url: 'http://app.example/hooks' });
    assert.equal(plain.status, 400);
    const test = await t.dash('POST', `/api/webhooks/${s.webhooks[0].id}/test`);
    assert.match(test.data.message, /Delivered: your app answered 200/);
  } finally { await t.stop(); }
});

test('a Gmail account through Google sign-in and the Gmail API', async () => {
  const t = await start();
  try {
    t.web.gmailAdd(mail({ to: 'dana.ortiz@gmail.com', subject: 'Contract draft v2' }), ['INBOX']);
    const r = await t.oauth('gmail');
    const u = new URL(r.start.data.url);
    assert.equal(u.origin + u.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(u.searchParams.get('redirect_uri'), 'https://mail.acme.example/oauth/callback');
    assert.equal(u.searchParams.get('access_type'), 'offline');
    assert.equal(r.back.status, 302, await r.back.text());
    const s = (await t.dash('GET', '/api/state')).data;
    assert.deepEqual(s.accounts.map((a) => [a.email, a.provider, a.status]), [['dana.ortiz@gmail.com', 'gmail', 'ok']]);
    const again = await fetch(`${t.base}/oauth/callback?state=${r.state}&code=good-code`, { redirect: 'manual' });
    assert.equal(again.status, 400, 'a sign-in can only be used once');
    t.web.gmailAdd(mail({ to: 'dana.ortiz@gmail.com', subject: 'Invoice 1042' }));
    const list = await t.api('GET', '/v1/messages?account=dana.ortiz@gmail.com');
    assert.deepEqual(list.data.data.map((m) => [m.subject, m.unread, m.provider]), [['Invoice 1042', true, 'gmail'], ['Contract draft v2', false, 'gmail']]);
    assert.equal(list.data.data[0].snippet, 'Hi there & welcome');
    const one = await t.api('GET', `/v1/messages/${encodeURIComponent(list.data.data[0].id)}`);
    assert.equal(one.data.text, 'Hi there.\n');
    await t.api('PATCH', `/v1/messages/${encodeURIComponent(list.data.data[0].id)}`, { unread: false });
    assert.deepEqual(t.web.google.messages[1].labelIds, ['INBOX']);
    // The access token runs out; Pigeonhole refreshes it and saves the new one.
    t.web.google.access = 'g-access-rotated';
    t.clock.t += 61e3;
    await t.ph.tick();
    assert.equal(t.web.google.refreshes, 1);
    assert.ok(t.ph.store.data.events.some((e) => e.type === 'message.new' && e.data.subject === 'Invoice 1042'));
    const reply = await t.api('POST', '/v1/messages/send', { account: 'dana.ortiz@gmail.com', replyTo: list.data.data[1].id, text: 'Signed.' });
    assert.equal(reply.status, 202, JSON.stringify(reply.data));
    assert.equal(t.web.google.sent[0].threadId, 't-g1x', 'the reply stays in its thread');
    assert.match(Buffer.from(t.web.google.sent[0].raw, 'base64url').toString(), /Subject: Re: Contract draft v2/);
  } finally { await t.stop(); }
});

test('a Microsoft account through Microsoft sign-in and Graph', async () => {
  const t = await start();
  try {
    t.web.graphAdd(mail({ to: 'sam@contoso.example', subject: 'Interview on Thursday', text: 'See you then.' }), { subject: 'Interview on Thursday', at: '2026-12-18T09:00:00Z' });
    const r = await t.oauth('microsoft');
    assert.match(r.start.data.url, /^https:\/\/login\.microsoftonline\.com\/common\/oauth2\/v2\.0\/authorize\?/);
    assert.equal(r.back.status, 302);
    const list = await t.api('GET', '/v1/messages?account=sam@contoso.example&unread=true');
    assert.equal(list.status, 200, JSON.stringify(list.data));
    assert.deepEqual(list.data.data.map((m) => [m.subject, m.from.address, m.provider]), [['Interview on Thursday', 'ravi@kestrel.example', 'microsoft']]);
    const one = await t.api('GET', `/v1/messages/${encodeURIComponent(list.data.data[0].id)}`);
    assert.equal(one.data.text, 'See you then.\n');
    // Graph slows Pigeonhole down once; it waits and goes on.
    t.web.throttleOnce = true;
    t.web.graphAdd(mail({ subject: 'Offer letter' }), { subject: 'Offer letter', at: '2026-12-18T12:00:30Z' });
    t.clock.t += 61e3;
    await t.ph.tick();
    assert.ok(t.ph.store.data.events.some((e) => e.type === 'message.new' && e.data.subject === 'Offer letter'));
    assert.ok(t.ph.store.data.logs.some((l) => l.provider === 'graph' && /throttled, retry in 1s/.test(l.text)));
    t.clock.t += 61e3;
    await t.ph.tick();
    assert.equal(t.ph.store.data.events.filter((e) => e.data?.subject === 'Offer letter').length, 1, 'not twice');
    const sent = await t.api('POST', '/v1/messages/send', { account: 'sam@contoso.example', to: 'ravi@kestrel.example', subject: 'Thursday', html: '<p>Confirmed.</p>' });
    assert.equal(sent.status, 202);
    assert.match(t.web.ms.sent[0], /Subject: Thursday/);
    // A token Microsoft won't refresh any more marks the account as needing a new sign-in.
    t.web.ms.access = 'something-else';
    t.ph.store.accounts[0].sealed = await t.ph.box.seal({ accessToken: 'old', refreshToken: 'revoked', expiresAt: 0 });
    const origFetch = t.web.fetch;
    t.ph.fetch = async (url, init) => (String(url).includes('login.microsoftonline.com') ? new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS70008: The refresh token has expired.' }), { status: 400 }) : origFetch(url, init));
    const fail = await t.api('GET', '/v1/messages?account=sam@contoso.example');
    assert.equal(fail.status, 409);
    assert.match(fail.data.error, /connect the account again/);
    assert.equal((await t.dash('GET', '/api/state')).data.accounts[0].status, 'reconnect');
  } finally { await t.stop(); }
});

test('the dashboard needs the password away from this computer, and the API needs a key', async () => {
  const t = await start({ env: { PIGEONHOLE_PASSWORD: 'correct horse battery' } });
  try {
    assert.equal((await t.dash('GET', '/api/state')).status, 401);
    const res = await fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pigeonhole': '1' }, body: JSON.stringify({ password: 'correct horse battery' }) });
    assert.equal(res.status, 200);
    const bad = await fetch(`${t.base}/v1/accounts`, { headers: { Authorization: 'Bearer ph_wrong' } });
    assert.equal(bad.status, 401);
  } finally { await t.stop(); }
});
