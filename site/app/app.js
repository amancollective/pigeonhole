/* Pigeonhole's dashboard: accounts, API keys and a console, webhooks, events and logs.
   On GitHub Pages (or with #demo) it runs a demo: the same code, with twelve pretend
   mailboxes in this tab, and a pretend app that receives the webhooks. */
(function () {
  'use strict';
  var E = window.PigeonholeEngine;
  if (location.hash.indexOf('#demo') === 0) { try { sessionStorage.setItem('pigeonhole-demo', '1'); } catch (e) { /* private mode */ } history.replaceState(null, '', location.pathname + '#/'); }
  var DEMO = location.hostname.endsWith('github.io') || location.protocol === 'file:' || (function () { try { return sessionStorage.getItem('pigeonhole-demo') === '1'; } catch (e) { return false; } })();
  var S = null, D = null, ui = { busy: false, shown: null, answer: null, confirm: null, adding: false, con: { method: 'GET', path: '/v1/messages?account=dana@gmail.example&unread=true', body: '' } };
  var LABEL = { imap: 'IMAP', gmail: 'Gmail', microsoft: 'Microsoft' };
  var $ = function (id) { return document.getElementById(id); };
  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'text') n.textContent = v; else if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v);
      else if (k === 'value') n.value = v; else if (k === 'checked' || k === 'disabled' || k === 'selected') n[k] = Boolean(v); else n.setAttribute(k, v === true ? '' : v);
    });
    (kids || []).forEach(function (c) { if (c !== null && c !== undefined && c !== false) n.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c); });
    return n;
  }
  function toast(t) { var x = $('toast'); x.textContent = t; x.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(function () { x.hidden = true; }, 6500); }
  function head(title, acts) { return el('div', { class: 'head' }, [el('h1', { text: title }), el('div', { class: 'acts' }, acts || [])]); }
  function field(label, input, hint) { return el('label', {}, [label, hint ? el('span', { class: 'hint', text: hint }) : null, input]); }
  function nowMs() { return D ? D.now() : Date.now(); }
  function ago(iso) { if (!iso) return 'never'; var s = Math.round((nowMs() - Date.parse(iso)) / 1000); if (s < 60) return 'just now'; if (s < 3600) return Math.round(s / 60) + ' min ago'; if (s < 86400) return Math.round(s / 3600) + ' h ago'; return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function clock(iso) { return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }
  var statusBadge = function (a) { return a.status === 'ok' ? el('span', { class: 'badge ok', text: 'Working' }) : a.status === 'reconnect' ? el('span', { class: 'badge bad', text: 'Connect again' }) : a.status === 'error' ? el('span', { class: 'badge bad', text: 'Problem' }) : el('span', { class: 'badge wait', text: 'Connecting' }); };

  /* ------------------------------------------------------------ the server, or the demo */
  async function call(method, path, body) {
    var r;
    if (DEMO) {
      r = await demoCall(method, path, body || {});
    } else {
      var res = await fetch(path, { method: method, credentials: 'same-origin', headers: Object.assign({ 'X-Pigeonhole': '1' }, body !== undefined ? { 'Content-Type': 'application/json' } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
      var data = {};
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.status === 401) { showLogin(data.passwordSet); throw new Error(data.error || 'Please sign in.'); }
      r = { status: res.status, data: data };
    }
    if (r.status >= 400) throw new Error(r.data.error || 'Something went wrong. Try again.');
    if (r.data.accounts) S = r.data;
    return r.data;
  }
  async function act(method, path, body, done) {
    if (ui.busy) return null;
    ui.busy = true;
    try { var r = await call(method, path, body); if (typeof done === 'function') done = done(r); if (done) toast(done); return r; } catch (e) { toast(e.message); return null; } finally { ui.busy = false; render(); }
  }

  /* ------------------------------------------------------------ the demo: twelve pretend mailboxes in this tab */
  async function demoSetup() {
    var store = new E.store.Store();
    var world = new E.sim.SimWorld();
    D = { now: function () { return Date.now(); }, world: world, received: [] };
    // The pretend app that receives webhooks.
    var appFetch = async function (url, init) {
      D.received.unshift({ at: new Date().toISOString(), event: init.headers['Pigeonhole-Event'], signature: init.headers['Pigeonhole-Signature'], body: JSON.parse(init.body) });
      if (D.received.length > 30) D.received.length = 30;
      return new Response('ok', { status: 200 });
    };
    var ph = await E.core.Pigeonhole.create({ store: store, secret: 'demo-secret', fetch: appFetch, publicUrl: 'https://mail.yourapp.example', allowHttpWebhooks: true,
      makeProvider: function (account, ctx) { return E.sim.simProvider(world, { account: account, secrets: ctx.secrets, log: ctx.log }); } });
    D.ph = ph;
    var accounts = E.sim.demoWorld(world);
    for (var i = 0; i < accounts.length; i++) {
      var a = accounts[i];
      await ph.addAccount(a.provider, { email: a.email, name: a.name, settings: a.provider === 'imap' ? E.sim.demoSettings({ user: a.email, imap: { host: 'imap.' + a.email.split('@')[1] }, smtp: { host: 'smtp.' + a.email.split('@')[1] } }) : {}, secrets: a.provider === 'imap' ? { pass: 'demo-password' } : { accessToken: 'demo', refreshToken: 'demo', expiresAt: Date.now() + 3600e3 } });
    }
    D.key = await ph.newKey('Your app');
    var hook = ph.addWebhook({ url: 'https://app.yourapp.example/hooks/mail', events: ['*'] });
    D.hookSecret = hook.secret;
    store.log('warn', 'imap', 'ops@northwind.example', 'the connection dropped while waiting for new mail; connecting again');
    store.log('ok', 'imap', 'ops@northwind.example', 'connected again in 0.8s');
    store.log('warn', 'graph', 'sales@kestrel.example', 'throttled, retry in 4s');
    S = ph.state();
    setInterval(function () { ph.tick().then(function () { S = ph.state(); if (!document.activeElement || !$('main').contains(document.activeElement)) render(); }); }, 10000);
  }
  async function demoCall(method, path, body) {
    if (method === 'POST' && /^\/api\/oauth\/(gmail|microsoft)$/.test(path)) {
      var kind = path.split('/').pop();
      var n = D.ph.store.accounts.length + 1;
      var email = kind === 'gmail' ? 'you' + n + '@gmail.example' : 'you' + n + '@outlook.example';
      await D.ph.addAccount(kind, { email: email, name: 'You', settings: {}, secrets: { accessToken: 'demo', refreshToken: 'demo', expiresAt: Date.now() + 3600e3 } });
      D.world.write(email, { from: 'Welcome Team <hello@welcome.example>', subject: 'Welcome to your new inbox', text: 'This pretend account was connected in the demo. On your server, this button opens ' + (kind === 'gmail' ? 'Google' : 'Microsoft') + '\'s own sign-in page.' });
      return { status: 200, data: Object.assign(D.ph.state(), { connected: email }) };
    }
    var r = await E.api.dashboard(D.ph, method, path, body, { checkSettings: E.sim.demoSettings });
    if (!r) return { status: 404, data: { error: 'Not found.' } };
    return JSON.parse(JSON.stringify(r));
  }
  var OUTSIDE = [
    ['Priya Nair <priya@buyer.example>', 'sales@kestrel.example', 'Re: Quote for 40 seats', 'Thanks. Can you do 45 seats at the same price?'],
    ['Jo Banks <jo@customer.example>', 'help@fernway.example', 'Order 88213, found it', 'Never mind, it was in my spam folder. Thanks!'],
    ['Ravi Shah <ravi@partner.example>', 'dana@gmail.example', 'Signed contract', 'All signed. A copy is attached in the portal.'],
    ['Leo Park <leo@studio.example>', 'ana@lumen.example', 'Two more photos', 'I found two more from the second set. Uploading now.'],
  ];
  async function demoIncoming() {
    var o = OUTSIDE[(D.n = (D.n || 0) + 1) % OUTSIDE.length];
    D.world.write(o[1], { from: o[0], subject: o[2], text: o[3] });
    var acc = D.ph.store.accountByEmail(o[1]);
    var evs = await D.ph.sync(acc);
    await D.ph.deliver();
    S = D.ph.state();
    toast('"' + o[2] + '" arrived at ' + o[1] + '. Pigeonhole sent ' + evs.length + ' webhook' + (evs.length === 1 ? '' : 's') + ' to your app.');
    location.hash = '#/events';
    render();
  }

  /* ------------------------------------------------------------ views */
  function render() {
    if (!S) return;
    $('shell').hidden = false;
    $('demo-bar').hidden = !DEMO;
    var v = (location.hash.replace(/^#\/?/, '') || 'accounts').split('/')[0];
    document.querySelectorAll('[data-nav]').forEach(function (a) { a.classList.toggle('on', a.getAttribute('data-nav') === v); });
    var main = $('main');
    var keep = document.activeElement && main.contains(document.activeElement) ? document.activeElement.id : null;
    main.textContent = '';
    main.appendChild(v === 'api' ? apiPage() : v === 'webhooks' ? hooksPage() : v === 'events' ? eventsPage() : v === 'logs' ? logsPage() : accountsPage());
    if (keep && $(keep)) $(keep).focus();
  }

  function accountsPage() {
    var acts = [el('button', { class: 'btn primary', type: 'button', text: 'Add an account', onclick: function () { ui.adding = !ui.adding; render(); } })];
    if (DEMO) acts.unshift(el('button', { class: 'btn', type: 'button', text: 'Send a test email in', onclick: demoIncoming }));
    var kids = [head('Accounts', acts)];
    if (ui.adding) kids.push(addPage());
    var rows = S.accounts.map(function (a) {
      var confirming = ui.confirm === a.id;
      return el('tr', {}, [
        el('td', {}, [el('b', { text: a.email }), a.name ? el('div', { class: 'meta', text: a.name }) : null]),
        el('td', {}, [el('span', { class: 'prov', text: LABEL[a.provider] || a.provider }), a.provider === 'imap' && a.settings.imap ? el('div', { class: 'meta', text: a.settings.imap.host }) : null]),
        el('td', {}, [statusBadge(a), a.lastError ? el('div', { class: 'meta', text: a.lastError }) : null]),
        el('td', { class: 'meta', text: ago(a.lastSync) }),
        el('td', {}, [el('div', { class: 'acts' }, [
          el('button', { class: 'btn', type: 'button', text: 'Check now', onclick: function () { act('POST', '/api/accounts/' + a.id + '/sync', {}, function (r) { return a.email + ': ' + r.message; }); } }),
          el('button', { class: 'btn danger', type: 'button', text: confirming ? 'Yes, remove' : 'Remove', onclick: function () { if (!confirming) { ui.confirm = a.id; render(); return; } ui.confirm = null; act('DELETE', '/api/accounts/' + a.id, undefined, function (r) { return r.message; }); } }),
        ])]),
      ]);
    });
    kids.push(el('div', { class: 'card' }, [S.accounts.length ? el('table', {}, [el('thead', {}, [el('tr', {}, ['Account', 'Provider', 'Status', 'Last check', ''].map(function (h) { return el('th', { text: h }); }))]), el('tbody', {}, rows)]) : el('p', { class: 'meta', text: 'No accounts yet. Add one to start.' })]));
    kids.push(el('p', { class: 'meta', text: 'Pigeonhole checks each account for new mail every ' + S.pollSeconds + ' seconds. It reads messages from the provider when your app asks, and doesn\'t keep a copy.' }));
    return el('div', {}, kids);
  }

  function addPage() {
    var f = { email: el('input', { id: 'a-email', type: 'email', required: true, placeholder: 'ops@yourcompany.com', autocomplete: 'off' }), password: el('input', { id: 'a-pass', type: 'password', required: true, autocomplete: 'new-password' }), ih: el('input', { id: 'a-ih', required: true, placeholder: 'imap.yourcompany.com' }), ip: el('input', { id: 'a-ip', type: 'number', value: '993', class: 'w90' }), sh: el('input', { id: 'a-sh', required: true, placeholder: 'smtp.yourcompany.com' }), sp: el('input', { id: 'a-sp', type: 'number', value: '465', class: 'w90' }) };
    var guess = function () { var d = f.email.value.split('@')[1]; if (d && !f.ih.value) f.ih.value = 'imap.' + d; if (d && !f.sh.value) f.sh.value = 'smtp.' + d; };
    f.email.addEventListener('change', guess);
    var oauth = function (kind) {
      return el('button', { class: 'btn', type: 'button', text: kind === 'gmail' ? 'Connect a Google account' : 'Connect a Microsoft account', disabled: !DEMO && !S.oauth[kind], onclick: function () {
        act('POST', '/api/oauth/' + kind, {}, function (r) { if (r.url) { location.href = r.url; return 'Opening the sign-in…'; } ui.adding = false; return 'Connected ' + r.connected + '. In the demo, the sign-in is skipped.'; });
      } });
    };
    return el('div', { class: 'card' }, [
      el('h2', { text: 'Google or Microsoft' }),
      el('div', { class: 'acts' }, [oauth('gmail'), oauth('microsoft')]),
      !DEMO && (!S.oauth.gmail || !S.oauth.microsoft) ? el('p', { class: 'meta', text: 'To connect Google or Microsoft accounts, register an app with each and set its client id and secret on the server. The README says how' + (S.oauth.redirectUri ? ', with this redirect address: ' + S.oauth.redirectUri : '') + '.' }) : null,
      el('h2', { text: 'Any other mail server (IMAP and SMTP)' }),
      el('form', { class: 'stack', onsubmit: function (e) { e.preventDefault(); act('POST', '/api/accounts/imap', { email: f.email.value, password: f.password.value, imap: { host: f.ih.value, port: Number(f.ip.value) }, smtp: { host: f.sh.value, port: Number(f.sp.value) } }, function (r) { ui.adding = false; return r.message; }); } }, [
        field('Email address', f.email), field('Password', f.password, 'For accounts with two-step sign-in (iCloud, Yahoo, Fastmail and others), make an app password in the account\'s settings.'),
        el('div', { class: 'two' }, [field('IMAP server', f.ih), field('Port', f.ip, '993 for TLS'), field('SMTP server', f.sh), field('Port', f.sp, '465 for TLS, or 587 with STARTTLS')]),
        el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Connect' })]),
      ]),
    ]);
  }

  var PRESETS = [
    ['List unread mail', 'GET', '/v1/messages?account=dana@gmail.example&unread=true', ''],
    ['Read the newest message', 'GET', 'newest', ''],
    ['Send a message', 'POST', '/v1/messages/send', JSON.stringify({ account: 'dana@gmail.example', to: ['ravi@partner.example'], subject: 'Signed today', text: 'Hi Ravi,\n\nSigning the contract today.\n\nDana' }, null, 2)],
    ['Send to an address that bounces', 'POST', '/v1/messages/send', JSON.stringify({ account: 'ana@lumen.example', to: ['someone@nowhere.example'], subject: 'Hello', text: 'Testing.' }, null, 2)],
    ['List accounts', 'GET', '/v1/accounts', ''],
    ['Recent events', 'GET', '/v1/events?limit=5', ''],
  ];
  async function preset(p) {
    var path = p[2];
    if (path === 'newest') {
      var r = await call('POST', '/api/try', { method: 'GET', path: '/v1/messages?account=dana@gmail.example&limit=1' });
      var first = r.data && r.data.data && r.data.data[0];
      path = first ? '/v1/messages/' + encodeURIComponent(first.id) : '/v1/messages?account=dana@gmail.example';
    }
    ui.con = { method: p[1], path: path, body: p[3] };
    ui.answer = null;
    render();
  }
  function apiPage() {
    var c = ui.con;
    var method = el('select', { id: 'c-method', onchange: function (e) { c.method = e.target.value; render(); } }, ['GET', 'POST', 'PATCH'].map(function (m) { return el('option', { value: m, selected: c.method === m, text: m }); }));
    var path = el('input', { id: 'c-path', value: c.path, oninput: function (e) { c.path = e.target.value; } });
    var body = el('textarea', { id: 'c-body', value: c.body, oninput: function (e) { c.body = e.target.value; }, placeholder: '{ "unread": false }' });
    var run = async function (e) {
      e.preventDefault();
      var b;
      try { b = c.method === 'GET' ? undefined : JSON.parse(c.body || '{}'); } catch (err) { toast('The body isn\'t valid JSON.'); return; }
      try { ui.answer = await call('POST', '/api/try', { method: c.method, path: c.path, body: b }); } catch (err) { ui.answer = { status: 0, data: { error: err.message } }; }
      if (DEMO) { for (var i = 0; i < D.ph.store.accounts.length; i++) await D.ph.sync(D.ph.store.accounts[i]); await D.ph.deliver(); S = D.ph.state(); }
      render();
    };
    var keys = S.keys.map(function (k) { return el('tr', {}, [el('td', { text: k.name }), el('td', { class: 'mono', text: k.prefix + '…' }), el('td', { class: 'meta', text: 'Used ' + ago(k.lastUsed) }), el('td', {}, [el('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { act('DELETE', '/api/keys/' + k.id, undefined, 'Deleted. Apps using it can no longer read mail.'); } })])]); });
    return el('div', {}, [
      head('API'),
      el('div', { class: 'card console' }, [
        el('h2', { text: 'Try it' }),
        el('p', { class: 'meta', text: 'Runs your app\'s API as you, without a key. Your app sends the same requests with Authorization: Bearer and an API key.' }),
        el('div', { class: 'presets' }, PRESETS.map(function (p) { return el('button', { type: 'button', text: p[0], onclick: function () { preset(p); } }); })),
        el('form', { class: 'console', onsubmit: run }, [el('div', { class: 'line' }, [method, path, el('button', { class: 'btn primary', type: 'submit', text: 'Send' })]), c.method === 'GET' ? null : body]),
        ui.answer ? el('div', { class: 'answer' }, [el('div', { class: 'code ' + (ui.answer.status < 400 ? 'ok' : 'bad'), text: ui.answer.status + ' ' + (ui.answer.status < 400 ? 'OK' : 'Error') }), el('pre', { text: JSON.stringify(ui.answer.data, null, 2) })]) : null,
      ]),
      el('div', { class: 'card' }, [
        el('div', { class: 'row' }, [el('h2', { text: 'API keys' }), el('button', { class: 'btn', type: 'button', text: 'Make a key', onclick: function () { act('POST', '/api/keys', { name: 'API key ' + (S.keys.length + 1) }, function (r) { ui.shown = { what: 'API key', value: r.key }; return 'Copy the key now. It isn\'t shown again.'; }); } })]),
        ui.shown && ui.shown.what === 'API key' ? el('div', { class: 'secret' }, ['Your new API key, shown once:', el('br'), el('code', { text: ui.shown.value })]) : null,
        DEMO && !ui.shown ? el('p', { class: 'meta' }, ['The demo app\'s key is ', el('code', { text: D.key.slice(0, 12) + '…' }), '.']) : null,
        keys.length ? el('table', {}, [el('tbody', {}, keys)]) : el('p', { class: 'meta', text: 'No keys yet.' }),
        el('pre', { text: 'curl ' + (DEMO ? 'https://mail.yourapp.example' : location.origin) + '/v1/messages?account=dana@gmail.example&unread=true \\\n  -H "Authorization: Bearer ph_…"' }),
      ]),
    ]);
  }

  function hooksPage() {
    var url = el('input', { id: 'h-url', type: 'url', required: true, placeholder: 'https://yourapp.com/hooks/mail' });
    var picks = {};
    var checks = E.core.EVENTS.map(function (ev) { var c = el('input', { type: 'checkbox', checked: true }); picks[ev] = c; return el('label', {}, [c, ev]); });
    var rows = S.webhooks.map(function (w) {
      return el('div', { class: 'card' }, [
        el('div', { class: 'row' }, [el('div', {}, [el('b', { class: 'mono', text: w.url }), el('div', { class: 'meta', text: (w.events.indexOf('*') >= 0 ? 'Every event' : w.events.join(', ')) + ' · signing secret ' + w.secretHint })]), el('div', { class: 'acts' }, [
          el('button', { class: 'btn', type: 'button', text: 'Send a test', onclick: function () { act('POST', '/api/webhooks/' + w.id + '/test', {}, function (r) { return r.message; }); } }),
          el('button', { class: 'btn danger', type: 'button', text: 'Delete', onclick: function () { act('DELETE', '/api/webhooks/' + w.id, undefined, 'Deleted.'); } }),
        ])]),
        el('p', { class: 'meta' }, [el('span', { class: 'badge ok', text: w.delivered + ' delivered' }), ' ', w.pending ? el('span', { class: 'badge wait', text: w.pending + ' waiting to try again' }) : null, ' ', w.failed ? el('span', { class: 'badge bad', text: w.failed + ' gave up' }) : null, w.lastError ? ' Last problem: ' + w.lastError + '.' : '']),
      ]);
    });
    var received = DEMO ? el('div', { class: 'card' }, [el('h2', { text: 'What the demo app received' }), D.received.length ? el('pre', { text: D.received.slice(0, 3).map(function (x) { return 'POST /hooks/mail\nPigeonhole-Event: ' + x.event + '\nPigeonhole-Signature: ' + x.signature.slice(0, 40) + '…\n\n' + JSON.stringify(x.body, null, 2); }).join('\n\n') }) : el('p', { class: 'meta', text: 'Nothing yet. Send a test email in from Accounts.' })]) : null;
    return el('div', {}, [
      head('Webhooks'),
      el('form', { class: 'card stack', onsubmit: function (e) { e.preventDefault(); var evs = E.core.EVENTS.filter(function (x) { return picks[x].checked; }); act('POST', '/api/webhooks', { url: url.value, events: evs }, function (r) { ui.shown = { what: 'secret', value: r.secret }; return 'Added. Copy the signing secret now.'; }); } }, [
        el('h2', { text: 'Add an address' }), field('Your app\'s address', url, 'Pigeonhole posts each event here as JSON, signed with a secret.'), el('div', { class: 'checks' }, checks), el('div', {}, [el('button', { class: 'btn primary', type: 'submit', text: 'Add' })]),
      ]),
      ui.shown && ui.shown.what === 'secret' ? el('div', { class: 'secret' }, ['The signing secret, shown once:', el('br'), el('code', { text: ui.shown.value })]) : null,
    ].concat(rows, [received]));
  }

  function eventsPage() {
    var evs = S.events.filter(function (e) { return e.type !== 'test'; });
    return el('div', {}, [head('Events', DEMO ? [el('button', { class: 'btn', type: 'button', text: 'Send a test email in', onclick: demoIncoming })] : []), el('div', { class: 'card' }, [evs.length ? el('div', {}, evs.map(function (e) {
      var d = e.data || {};
      var acc = S.accounts.filter(function (a) { return a.id === e.account; })[0];
      var what = e.type === 'message.sent' ? 'To ' + (d.to || []).join(', ') + ': ' + d.subject : e.type === 'message.bounce' ? (d.bounce ? d.bounce.recipient + ' bounced (' + d.bounce.status + ')' : d.subject) : (d.from ? (d.from.name || d.from.address) + ': ' : '') + d.subject;
      return el('div', { class: 'ev' }, [el('span', { class: 'type' + (e.type === 'message.sent' ? ' sent' : e.type === 'message.bounce' ? ' bounce' : ''), text: e.type }), el('div', {}, [what, el('div', { class: 'meta', text: acc ? acc.email : '' })]), el('span', { class: 'meta', text: ago(e.createdAt) })]);
    })) : el('p', { class: 'meta', text: 'No events yet. They appear here when new mail arrives, a reply comes back, a message bounces, or your app sends one.' })])]);
  }

  function logsPage() {
    return el('div', {}, [head('Logs'), el('div', { class: 'card' }, [S.logs.length ? el('div', { class: 'log' }, S.logs.map(function (l) { return el('div', {}, [el('span', { text: clock(l.at) }), el('span', { class: l.level, text: l.level.toUpperCase() }), el('span', { text: l.provider }), el('span', { text: l.account || '' }), el('span', { text: l.text })]); })) : el('p', { class: 'meta', text: 'Nothing yet.' })])]);
  }

  /* ------------------------------------------------------------ sign-in and start */
  function showLogin(passwordSet) {
    $('shell').hidden = true;
    $('login').hidden = false;
    $('login-error').textContent = passwordSet ? '' : 'Set PIGEONHOLE_PASSWORD on the server to sign in from here.';
  }
  $('login-form').addEventListener('submit', async function (e) {
    e.preventDefault();
    var res = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pigeonhole': '1' }, body: JSON.stringify({ password: $('login-password').value }) });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok) { $('login-error').textContent = data.error || 'That didn\'t work.'; return; }
    $('login').hidden = true;
    start();
  });
  window.addEventListener('hashchange', function () { ui.shown = null; ui.confirm = null; render(); $('main').focus(); });
  async function start() {
    try { if (DEMO) await demoSetup(); else await call('GET', '/api/state'); render(); } catch (e) { if (!$('login').hidden) return; toast(e.message); }
  }
  start();
})();
