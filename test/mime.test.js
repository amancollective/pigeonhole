import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, build, bounce, parseAddresses, decodeWords, parseParams } from '../src/mime.js';
import { tokenize, fetchData, decodeUtf7, encodeUtf7 } from '../src/imap.js';
import { dotStuff } from '../src/smtp.js';
import { verifyWebhook, signWebhook } from '../src/crypto.js';
import { bounceMail } from './fakes.js';

test('builds a message and reads it back', () => {
  const b = build({ from: { name: 'Dana Ortiz', address: 'dana@lumen.example' }, to: ['ravi@kestrel.example'], cc: 'mia@kestrel.example', subject: 'Contract draft v2, résumé attached', text: 'Hi Ravi,\nHere it is. Café\n.\nA line with a dot.', html: '<p>Hi Ravi,</p>', attachments: [{ filename: 'résumé.pdf', contentType: 'application/pdf', content: new Uint8Array([1, 2, 3, 250]) }], inReplyTo: 'abc@kestrel.example', references: ['root@kestrel.example'] });
  assert.deepEqual(b.recipients, ['ravi@kestrel.example', 'mia@kestrel.example']);
  const m = parse(b.raw, { withContent: true });
  assert.equal(m.subject, 'Contract draft v2, résumé attached');
  assert.deepEqual(m.from, { name: 'Dana Ortiz', address: 'dana@lumen.example' });
  assert.equal(m.text, 'Hi Ravi,\nHere it is. Café\n.\nA line with a dot.');
  assert.equal(m.html, '<p>Hi Ravi,</p>');
  assert.equal(m.attachments[0].filename, 'résumé.pdf');
  assert.deepEqual([...m.attachments[0].content], [1, 2, 3, 250]);
  assert.equal(m.messageId, b.messageId);
  assert.equal(m.inReplyTo, 'abc@kestrel.example');
  assert.deepEqual(m.references, ['root@kestrel.example', 'abc@kestrel.example']);
  assert.throws(() => build({ from: 'dana@lumen.example', to: ['not an address'], text: 'x' }), /isn't an email address/);
  assert.throws(() => build({ from: 'dana@lumen.example', text: 'x' }), /at least one recipient/);
  assert.match(dotStuff('a\n.b\n'), /^a\r\n\.\.b\r\n$/);
});

test('reads the awkward parts of real mail', () => {
  assert.deepEqual(parseAddresses('"Shah, Ravi" <Ravi@Kestrel.example>, team: a@b.example, c@d.example;'), [{ name: 'Shah, Ravi', address: 'ravi@kestrel.example' }, { name: '', address: 'a@b.example' }, { name: '', address: 'c@d.example' }]);
  assert.equal(decodeWords('=?iso-8859-1?Q?Caf=E9_cr=E8me?= =?UTF-8?B?4pyT?='), 'Café crème✓');
  assert.equal(parseParams("attachment; filename*=utf-8''r%C3%A9sum%C3%A9.pdf").params.filename, 'résumé.pdf');
  const latin = parse('Subject: x\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=E9 au lait=\r\n, merci\r\n');
  assert.equal(latin.text, 'Café au lait, merci\n');
  const htmlOnly = parse('Subject: x\r\nContent-Type: text/html\r\n\r\n<p>Hello&nbsp;<b>there</b></p><p>Bye</p>');
  assert.equal(htmlOnly.text, 'Hello there\nBye');
  const b = bounce(parse(bounceMail('nobody@nowhere.example', 'orig@lumen.example')));
  assert.deepEqual(b, { recipient: 'nobody@nowhere.example', status: '5.1.1', reason: '550 5.1.1 <nobody@nowhere.example>: Recipient address rejected: User unknown', hard: true });
  assert.equal(bounce(parse('From: ravi@kestrel.example\r\nSubject: Hello\r\n\r\nHi')), null);
});

test('reads IMAP responses, with literals and brackets', () => {
  const t = tokenize(['12 FETCH (UID 34 FLAGS (\\Seen $Label1) RFC822.SIZE 99 BODY[HEADER.FIELDS (FROM SUBJECT)] {5}', Buffer.from('hello'), ')']);
  assert.equal(t[0], '12');
  const d = fetchData(t[2]);
  assert.equal(d.uid, 34);
  assert.deepEqual(d.flags, ['\\Seen', '$Label1']);
  assert.equal(d.size, 99);
  assert.equal(d.header.toString(), 'hello');
  assert.deepEqual(tokenize(['LIST (\\HasNoChildren) "/" "Sent Items"']), ['LIST', ['\\HasNoChildren'], '/', 'Sent Items']);
  assert.deepEqual(tokenize(['OK [UIDVALIDITY 3857529045] UIDs valid']).slice(0, 2), ['OK', '[UIDVALIDITY 3857529045]']);
  assert.equal(decodeUtf7('Entw&APw-rfe'), 'Entwürfe');
  assert.equal(encodeUtf7('Entwürfe & Co'), 'Entw&APw-rfe &- Co');
});

test('webhook signatures check out, and old ones don\'t', async () => {
  const body = '{"type":"message.new"}';
  const sig = await signWebhook('whsec_abc', body, 1766059200);
  assert.equal(await verifyWebhook('whsec_abc', body, sig, { now: 1766059200e3 + 60e3 }), true);
  assert.equal(await verifyWebhook('whsec_abc', body + ' ', sig, { now: 1766059200e3 }), false);
  assert.equal(await verifyWebhook('whsec_other', body, sig, { now: 1766059200e3 }), false);
  assert.equal(await verifyWebhook('whsec_abc', body, sig, { now: 1766059200e3 + 3600e3 }), false);
});
