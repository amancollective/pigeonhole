# Contributing to Pigeonhole

Thanks for helping. Pigeonhole is for product teams adding an inbox, a CRM sync or a helpdesk to their own app. Every mail server has its quirks, so reports from real servers are the most useful thing you can send: which server, what Pigeonhole sent, and what came back.

## Before you start

- **Bugs:** open an issue with the "Something's broken" form. Say what you did, what you expected and what you saw.
- **Ideas:** open an issue with the "Idea" form before writing code, so we can agree on the shape first.
- **Small fixes** (typos, docs, a clear bug) can go straight to a pull request.

## Working on the code

You need [Node.js](https://nodejs.org) 22 or newer. There's nothing to install from npm: Pigeonhole uses only what comes with Node, including its own IMAP and SMTP clients.

```bash
npm run dev     # the dashboard at http://localhost:8080
npm test        # against pretend IMAP and SMTP servers, Gmail and Microsoft
npm run build   # after changing src/, copy it into the demo
```

How it fits together:

| Path | What it does |
| --- | --- |
| `server.mjs` | The HTTP routes: your app's API, the Google and Microsoft sign-in, and the dashboard. |
| `src/core.js` | Accounts, the message API over every provider, new-mail checks and webhooks. |
| `src/api.js` | The routes for /v1 and the dashboard, shared by the server and the demo. |
| `src/providers/` | One file each for IMAP and SMTP, Gmail and Microsoft Graph. |
| `src/imap.js` | The IMAP client. |
| `src/smtp.js` | The SMTP client. |
| `src/mime.js` | Reading and writing email messages. |
| `src/oauth.js` | Signing in with Google and Microsoft, and keeping tokens fresh. |
| `src/crypto.js` | Sealing account secrets, API keys and webhook signatures. |
| `src/sim.js` | Pretend mailboxes, for the demo. |
| `site/app/` | The dashboard. Also the demo. |
| `test/` | Tests, with pretend IMAP and SMTP servers and a pretend Google and Microsoft. |

## Guidelines

- **No copy of the mail.** Pigeonhole reads messages from the provider when you ask, and keeps only what it needs to notice new mail.
- **Secrets sealed.** Passwords and tokens are encrypted on disk, and never sent back to the browser.
- **One shape.** Every provider's messages come back the same way.
- **No dependencies.** Pigeonhole uses only Node.
- **Plain language.** Messages and docs are read by people who aren't developers. Say what to do, not what went wrong inside.
- Add or update tests with your change, and run `npm test` before opening a pull request.

## Pull requests

Keep each one to a single change, describe what someone would see before and after, and add a screenshot for anything visual.

By contributing, you agree that your contribution is licensed under the [GNU Affero General Public Licence, version 3](LICENSE).

## Be kind

Assume good intent, keep feedback about the work, and help newcomers. Harassment of any kind isn't welcome here.
