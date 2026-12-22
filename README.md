<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="assets/brand/pigeonhole-logo-on-light.svg">
    <img src="assets/brand/pigeonhole-logo.svg" alt="Pigeonhole" width="320">
  </picture>
</p>

<p align="center"><b>Every inbox, one API, your servers.</b><br>Pigeonhole gives your app one REST API for IMAP and SMTP servers, Gmail and Microsoft 365, with webhooks for new mail, replies and bounces. You host it, so your users' email never passes through anyone else.</p>

<p align="center">
  <a href="https://amancollective.github.io/pigeonhole/app/"><b>Try the demo</b></a> ·
  <a href="#install-it">Install it</a> ·
  <a href="#the-api">The API</a> ·
  <a href="#webhooks">Webhooks</a>
</p>

![Pigeonhole's dashboard with twelve connected accounts across IMAP, Gmail and Microsoft, next to the same GET /v1/messages answer for a Gmail and an IMAP account, and webhooks for a new message, a reply and a bounce.](docs/example.png)

## What it does

Adding email to an app sounds simple until you start. IMAP servers each have their quirks, Gmail and Microsoft each want their own API and their own sign-in, and a hosted email API means your users' mail flows through someone else, which your security reviews may not allow.

1. **Run Pigeonhole** on your own servers, with Docker. It needs no database.
2. **Connect accounts**: an IMAP and SMTP password for any mail server, or Google and Microsoft sign-in.
3. **Call one API.** List, read, send and mark mail the same way for every provider, and get webhooks when new mail arrives, someone replies or a message bounces.

[Try the demo](https://amancollective.github.io/pigeonhole/app/). It runs the real code in your browser with twelve pretend mailboxes and a pretend app. Send a test email in, try the API console, and watch the signed webhooks arrive.

**What's kept.** Pigeonhole doesn't keep a copy of anyone's mail. It reads messages from the provider each time your app asks. It keeps the accounts, with their passwords and tokens sealed with AES-256-GCM, where it got to in each inbox, the Message-IDs of mail it sent (to spot replies), the last 200 events, and logs.

**What it doesn't do yet.** It notices new mail by checking each inbox every minute (you can change how often), not with IMAP IDLE or Google and Microsoft push notifications. Webhooks cover the inbox, not other folders. It doesn't search message text; list by folder, unread and date. It sends mail as the connected account only.

**Tested how.** Everything is tested in [test/](test/) against a pretend IMAP server, a pretend SMTP server and a pretend Google and Microsoft that answer the way their documentation describes. **It hasn't been run against real mail servers or real Google and Microsoft accounts yet.** Try it with a test account first, and please [open an issue](https://github.com/amancollective/pigeonhole/issues) with what you find, including the lines from the dashboard's Logs.

## Install it

You need [Node.js](https://nodejs.org) 22 or newer. Pigeonhole has no other dependencies: its IMAP and SMTP clients are part of it.

**To try it on your own computer:**

```bash
git clone https://github.com/amancollective/pigeonhole.git
cd pigeonhole
npm start
```

Open [http://localhost:8080](http://localhost:8080) and add an IMAP account. Without a password, the dashboard only answers on that computer.

**With Docker:**

```bash
docker build -t pigeonhole .
docker run -d -p 8080:8080 -v pigeonhole-data:/data \
  -e PIGEONHOLE_PASSWORD='choose-a-long-password' \
  -e PIGEONHOLE_SECRET="$(openssl rand -base64 32)" \
  -e PIGEONHOLE_PUBLIC_URL='https://mail.yourapp.com' \
  pigeonhole
```

**Keep `PIGEONHOLE_SECRET` safe and the same.** It seals the accounts' passwords and tokens. If it's lost or changed, the saved accounts can't be opened and have to be connected again. If you don't set it, Pigeonhole makes one and keeps it in the data folder, next to what it protects; setting it yourself, in your secrets manager, is better.

**On Render:** fork this repository, then in [Render](https://render.com) choose **New**, then **Blueprint**, and pick your fork. Set `PIGEONHOLE_PUBLIC_URL` to the address Render gives you. The data is kept on a disk, which needs one of Render's paid plans.

Put Pigeonhole on `https` behind your usual proxy (set `PIGEONHOLE_TRUST_PROXY=1` if the proxy is on another machine), and keep it where only your app can reach `/v1`.

### Connecting accounts

**Any mail server.** In the dashboard, choose **Add an account**, then type the address, the password and the IMAP and SMTP servers. Port 993 (IMAP) and 465 (SMTP) use TLS from the start; port 587 upgrades with STARTTLS, which Pigeonhole requires before it sends a password. Accounts with two-step sign-in (iCloud, Yahoo, Fastmail and others) need an app password, made in the account's settings.

**Gmail and Google Workspace.** Make a Google Cloud project, turn on the **Gmail API**, and set up the OAuth consent screen. Then create an **OAuth client ID** of the type **Web application**, with this authorised redirect URI: `https://mail.yourapp.com/oauth/callback` (your `PIGEONHOLE_PUBLIC_URL`, then `/oauth/callback`). Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Pigeonhole asks for the `gmail.modify` scope, which Google treats as restricted: for your own Workspace, make the app internal; for anyone else's accounts, Google has to verify the app first.

**Microsoft 365 and Outlook.com.** In the Microsoft Entra admin centre, register an app, add a **Web** redirect URI (the same `/oauth/callback` address), and make a client secret. Under **API permissions**, add the delegated Microsoft Graph permissions `Mail.ReadWrite`, `Mail.Send`, `User.Read` and `offline_access`. Set `MICROSOFT_CLIENT_ID` and `MICROSOFT_CLIENT_SECRET`, and `MICROSOFT_TENANT` if the app is for one organisation only.

Then choose **Connect a Google account** or **Connect a Microsoft account** in the dashboard. Pigeonhole refreshes the tokens before they run out. If an account's access is removed, it shows **Connect again**.

## The API

Make an API key in the dashboard, under **API**, and send it with every request: `Authorization: Bearer ph_…`. Every provider's messages come back in the same shape.

| Request | What it does |
| --- | --- |
| `GET /v1/accounts` | Your connected accounts and how they're doing. |
| `GET /v1/accounts/:id/folders` | An account's folders (labels, for Gmail). |
| `GET /v1/messages?account=…` | The newest messages first. Add `folder` (default `INBOX`), `unread=true`, `since=2026-12-01`, `limit` (up to 100) and `cursor` for the next page. |
| `GET /v1/messages/:id` | One message, with `text`, `html`, `attachments`, and `bounce` if it's a bounce. |
| `GET /v1/messages/:id/attachments/:part` | An attachment's bytes. |
| `PATCH /v1/messages/:id` | `{ "unread": false }` marks it read. |
| `POST /v1/messages/send` | Sends a message. See below. |
| `GET /v1/events` | Recent events, newest first. Add `type`, `account`, `after` and `limit`. |

A message in a list:

```json
{
  "id": "acc_k3j9x2m1q8w4~SU5CT1gKNzAwMQoxMg",
  "account": "dana@gmail.com",
  "provider": "gmail",
  "folder": "INBOX",
  "threadId": "18c2f…",
  "from": { "name": "Ravi Shah", "address": "ravi@kestrel.co" },
  "to": [{ "name": "", "address": "dana@gmail.com" }],
  "cc": [],
  "subject": "Contract draft v2",
  "date": "2026-12-18T10:00:00.000Z",
  "unread": true,
  "snippet": "Here's the second draft with the changes from Tuesday.",
  "messageId": "CAF2x…@mail.gmail.com",
  "inReplyTo": null
}
```

`snippet` is `null` in lists from IMAP accounts, to keep them fast; it's there when you read the message.

**Sending:**

```bash
curl https://mail.yourapp.com/v1/messages/send -H "Authorization: Bearer ph_…" -H "Content-Type: application/json" -d '{
  "account": "dana@gmail.com",
  "to": ["Ravi Shah <ravi@kestrel.co>"],
  "subject": "Signed today",
  "text": "Hi Ravi, signing the contract today.",
  "html": "<p>Hi Ravi, signing the contract today.</p>",
  "attachments": [{ "filename": "contract.pdf", "contentType": "application/pdf", "content": "<base64>" }]
}'
```

Also `cc`, `bcc`, `fromName` and `headers` (your own `X-` headers). To answer a message, send `replyTo` with its `id` instead of `to` and `subject`: Pigeonhole fills in the recipient, `Re:`, and the headers that keep it in the same thread. The answer is `202` with the new `messageId` and any recipients the server turned down. IMAP accounts save a copy in their Sent folder; Gmail and Microsoft do that themselves.

**Errors** are JSON with an `error` in plain words, such as `imap.fastmail.com didn't accept the user name or password for ops@northwind.io.` A `409` means the account has to be connected again.

## Webhooks

Add your app's address in the dashboard, under **Webhooks**, and choose the events. Pigeonhole posts each one as JSON:

| Event | When |
| --- | --- |
| `message.new` | A new message arrived in an inbox. |
| `message.reply` | That new message answers one your app sent through Pigeonhole. `data.repliesTo` is the Message-ID it answers. |
| `message.bounce` | That new message is a bounce. `data.bounce` has the `recipient`, the `status` (such as `5.1.1`) and the `reason`, and `data.original` the Message-ID that bounced, when Pigeonhole sent it. |
| `message.sent` | Your app sent a message. |

```json
{ "id": "evt_…", "type": "message.reply", "createdAt": "2026-12-18T10:05:00.000Z", "account": "dana@gmail.com", "accountId": "acc_…", "data": { "subject": "Re: Contract draft v2", "repliesTo": "…", "…": "the message, in the list shape" } }
```

Each request has a `Pigeonhole-Signature` header, `t=<seconds>,v1=<hex>`, where `v1` is the HMAC-SHA256 of `t`, a dot, and the body, with the webhook's signing secret. Check it before you trust the request:

```js
import { verifyWebhook } from './src/crypto.js'; // or copy the 15 lines into your app
const ok = await verifyWebhook(process.env.PIGEONHOLE_WEBHOOK_SECRET, rawBody, req.headers['pigeonhole-signature']);
```

Answer with any `2xx` within 10 seconds. If your app doesn't, Pigeonhole tries again after 1 minute, 5 minutes, 30 minutes, 2 hours and 6 hours, then gives up and says so in the logs. Use the event `id` to ignore one you've seen.

## Settings

| Setting | What it does |
| --- | --- |
| `PIGEONHOLE_PASSWORD` | Your dashboard password. Needed on any server. Without it, the dashboard only answers on the computer Pigeonhole runs on. |
| `PIGEONHOLE_SECRET` | Seals the accounts' passwords and tokens, and signs dashboard sign-ins. Set a long random value and keep it. |
| `PIGEONHOLE_PUBLIC_URL` | The `https` address of this server, for Google and Microsoft sign-in. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google app, for Gmail accounts. |
| `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Your Microsoft app, for Microsoft 365 and Outlook.com accounts. |
| `MICROSOFT_TENANT` | `common` (the default), `organizations`, `consumers`, or your tenant id. |
| `PIGEONHOLE_POLL_SECONDS` | How often to check each inbox for new mail. Default 60, at least 10. |
| `PIGEONHOLE_ALLOW_HTTP_WEBHOOKS` | Set to `1` to allow `http://` webhook addresses on your own network. |
| `PIGEONHOLE_DATA_DIR` | Where everything is kept. Default `./data`. |
| `PIGEONHOLE_TRUST_PROXY` | Set to `1` behind a proxy such as Render's. |
| `PORT`, `HOST` | Where to listen. Default `127.0.0.1:8080`; use `HOST=0.0.0.0` on a server. |

## Making changes

```bash
npm test        # against pretend IMAP and SMTP servers, Gmail and Microsoft
npm run build   # copy src/ into the demo after you change it
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Reports from real mail servers are the most useful thing you can send.

## Want help?

Pigeonhole is made by **Aman Dudeja**. If you'd like it set up for your app, get in touch at **[amandudeja.com](https://amandudeja.com)**.

## Licence

Pigeonhole is released under the [GNU Affero General Public Licence, version 3](LICENSE). If you offer a changed version to others as a service, you must share your changes under the same licence. Your own app, which only calls Pigeonhole's API, isn't affected.

The fonts are under the SIL Open Font Licence (see [site/fonts](site/fonts/README.md)). The demo's accounts, people and messages are made up. Gmail, Google, Microsoft and Microsoft Graph are trademarks of their owners, and Pigeonhole isn't connected with them. The Pigeonhole name and logo identify this project; see [docs/brand.md](docs/brand.md) for how to use them.

## Contributing

Bug reports, ideas and fixes are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md).
