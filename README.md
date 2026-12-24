<img src="assets/icon.svg" width="64" height="64" alt="">

# personal-ai-assistant-bot

A personal AI assistant for **Google Chat** that briefs you on Gmail, Google Calendar and Google Drive, alerts you when something important needs attention (e.g. interview invites, deadlines, upcoming meetings), and saves AI-drafted replies as **Gmail drafts — it never sends email for you**.

Built with **Next.js App Router**, the **Vercel Chat SDK** (`chat` + `@chat-adapter/gchat`), **Upstash Redis** (free tier), **Gemini API** (free tier), and a small **Google Apps Script bridge** that proxies Gmail, Calendar and Drive on the owner's behalf.

---

## Features

- **Daily briefing** (`brief me`): unread inbox summary with AI-ranked priorities, ready-to-review Gmail draft links, next 48 hours of calendar events, and Drive files changed in the last 24 hours.
- **Important alerts** (`important` + cron): flags important unread emails (direct asks, deadlines, security/finance, **interview invites / recruiter outreach / assessments / offers**) and upcoming calendar events, and proactively notifies your Chat DM.
- **Auto-drafts**: saves replies for up to 5 important actionable emails per briefing. Everything is a draft; the Gmail send endpoint is never called.
- **Full mailbox access** (`read all my emails`, `inbox`, `sent`, `drafts`, `search <query>`): browses and searches the entire inbox, sent mail, and drafts (with live folder counts and direct Gmail links) — not just unread emails.
- **Writing-voice learning** (`learn my voice`, `my writing style`): studies your sent emails (stripping quoted replies) and builds a cached profile of your tone, sentence rhythm, greetings, sign-offs, vocabulary, and habits. Every draft created uses your voice automatically.
- **Manual drafting**: `draft a reply to <sender|email|latest> [about ...]` (including older emails outside the last 14 days) and `draft an email to <address> about <topic>`.
- **Calendar & Drive monitoring**: Calendar events (next 48h; next 24h for alerts) and Drive listing/search (`drive`, `search drive <query>`), excluding the apps-script bridge project itself.
- **Commands**: `read all my emails`, `inbox`, `sent`, `drafts`, `search <query>`, `drive`, `learn my voice`, `my writing style`, `brief me`, `important`, `calendar`, `draft ...`, `status`, `help`, plus a freeform chat fallback.
- **Resilient AI**: newest free-tier Gemini model first (`gemini-3.8-flash`), then free fallbacks (`gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`) with automatic per-model cooldowns (skips temporarily `503`/timed-out/`429` models and retries them once recovered), then deterministic heuristics if all models are unavailable.
- **Owner-only**: verifies the Google Chat webhook (OIDC / service-account JWT) and restricts commands to `OWNER_EMAIL` (or the first bound Chat user when email is absent).

---

## Architecture

```mermaid
flowchart LR
  U[You in Google Chat DM] -->|webhook| W["/api/webhooks/gchat"]
  W --> B[Chat SDK bot]
  B --> A[assistant.ts]
  A --> AI[Gemini API free tier<br/>3.8 Flash → 3.7 Flash → 3.5 Flash-Lite → heuristics]
  A --> S[(Upstash Redis<br/>state + seen IDs + owner space)]
  A -->|shared-secret POST| P[Google Apps Script bridge<br/>Personal Email Assistant Bridge]
  P --> G[Gmail API]
  P --> C[Google Calendar API]
  P --> D[Google Drive API]
  V[Vercel Cron 12:00 UTC / 7am ET] -->|Bearer CRON_SECRET| K["/api/cron/daily"]
  K --> A
  A -->|Chat API proactive message| U
```

- **Google Chat**: Workspace add-on mode, HTTP endpoint `/api/webhooks/gchat`; webhook verified against the Workspace add-on service account.
- **Apps Script bridge** (`apps-script/Code.gs`): Web App running as the owner with a shared secret. This avoids the 7-day expiry of Google OAuth refresh tokens in **Testing** mode and keeps Gmail, Calendar and Drive on Google's free infrastructure.
- **State**: Upstash for Redis via Vercel Marketplace (`REDIS_URL`), with memory fallback locally. Keys are prefixed `email-assistant:`.

---

## Google APIs, scopes & credentials

| Capability | Transport | Scopes |
| --- | --- | --- |
| Gmail read + drafts | Apps Script bridge (preferred); OAuth fallback | `gmail.modify` |
| Google Calendar read | Apps Script bridge | `calendar.readonly` |
| Google Drive read | Apps Script bridge | `drive.readonly` |
| Google Chat bot | Service account JSON + Workspace add-on OIDC | Chat bot scopes |

The bridge project is named **Personal Email Assistant Bridge** and lives in your Google Drive (Apps Script). Source copy is in [`apps-script/Code.gs`](apps-script/Code.gs) and [`apps-script/appsscript.json`](apps-script/appsscript.json) — replace `REPLACE_WITH_LONG_RANDOM_SECRET` with a long random secret before deploying, and set the same value as `GMAIL_APPS_SCRIPT_SECRET`.

### Deploying the Apps Script bridge

1. Create an Apps Script project, enable **Project Settings → Show `appsscript.json` manifest file**.
2. Paste `apps-script/appsscript.json` (enables Advanced Services **Gmail v1**, **Calendar v3**, **Drive v3** and scopes above).
3. Paste `apps-script/Code.gs`, set `SHARED_SECRET`.
4. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**. Authorize the requested Gmail/Calendar/Drive read permissions.
5. Copy the `/exec` URL and secret into `GMAIL_APPS_SCRIPT_URL` and `GMAIL_APPS_SCRIPT_SECRET`.

Supported bridge actions: `listMessages`, `listMailbox`, `getMessages`, `mailboxStats`, `getMessage`, `getThread`, `createDraft`, `listCalendarEvents`, `listDriveFiles`. The apps-script POST responds with a `302` to a one-time echo URL; the TypeScript client follows it manually with a `GET`.

---

## Environment variables

Copy `.env.example` to `.env.local` for local development and configure the same variables in Vercel (Production + Preview).

| Variable | Required | Notes |
| --- | --- | --- |
| `OWNER_EMAIL` / `OWNER_NAME` / `OWNER_TIMEZONE` / `BOT_USERNAME` | yes | Owner identity, timezone (default `America/Chicago`), and bot handle |
| `GOOGLE_CHAT_CREDENTIALS` | yes | Service account JSON (single line/escaped) |
| `GOOGLE_CHAT_PROJECT_NUMBER` | yes | GCP project number for webhook auth |
| `GOOGLE_CHAT_WORKSPACE_ADDON_SERVICE_ACCOUNT_EMAIL` | yes | `service-<project-number>@gcp-sa-gsuiteaddons.iam.gserviceaccount.com` |
| `GMAIL_APPS_SCRIPT_URL` / `GMAIL_APPS_SCRIPT_SECRET` | recommended | Apps Script bridge for Gmail + Calendar + Drive |
| `GEMINI_API_KEY` | yes | Free-tier Google AI Studio key |
| `GEMINI_MODEL` | no | Default `gemini-3.8-flash` |
| `GEMINI_FALLBACK_MODELS` | no | Default `gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite` |
| `REDIS_URL` | prod | Upstash Redis (free tier via Vercel Marketplace) |
| `CRON_SECRET` | yes | Protects `/api/cron/daily`; Vercel Cron sends it as Bearer |
| `AUTO_DRAFT` | no | Set `false` to disable automatic draft creation |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REFRESH_TOKEN` | fallback | Optional Gmail OAuth fallback (Testing-mode tokens expire after 7 days) |
| `APP_URL` | no | Defaults to Vercel production URL / `http://localhost:3000` |

> `GOOGLE_APPS_SCRIPT_URL` / `GOOGLE_APPS_SCRIPT_SECRET` are accepted as aliases for the `GMAIL_APPS_SCRIPT_*` names.

---

## Free-tier only

This setup is designed to stay at **$0**:

- **Vercel**: Hobby plan (no billing / upgrade). Cron is a single daily job at `0 12 * * *` (7:00 AM ET); functions allow up to 300s.
- **Upstash Redis**: free plan connected through Vercel Marketplace.
- **Google Apps Script**: free with a personal Gmail account; no GCP billing.
- **Gemini API**: free-tier API key on a GCP project with **no billing account attached** (`billingEnabled: false`). Paid-only models are not used; when free models are overloaded or rate-limited the bot falls back to another free model and then to local heuristics.
- **Gmail / Calendar / Drive / Chat**: no paid Google Workspace or Cloud APIs; Chat app visibility is restricted to the owner's email.

Do **not** add a billing account to the GCP project or upgrade Vercel/Upstash to keep this strictly free.

---

## Bot commands

| Command | What it does |
| --- | --- |
| `read all my emails` | Mailbox overview: live totals + recent items from inbox, sent, and drafts |
| `inbox [N]` / `sent [N]` / `drafts [N]` | Lists messages in that folder with direct Gmail links |
| `search <query>` / `search sent <query>` | Searches your whole mailbox (or a specific folder) |
| `drive` / `search drive <query>` | Lists recent Drive files or searches by name/content |
| `learn my voice` | Studies your sent emails and updates your cached writing style profile |
| `my writing style` | Displays your learned writing voice profile |
| `brief me` | Daily briefing: important emails, calendar (48h), Drive changes (24h), low-priority summary, draft links |
| `important` | Important unread emails + upcoming events (24h) now |
| `calendar` / `agenda` / `what's on my calendar?` | Next 48 hours of calendar events (ask naturally for past meetings too, e.g. last 30 days) |
| `reminders` | List active reminders (say `remind me on Jan 19 about ...` to set one; pings on the due date during the daily check) |
| `lessons` | Show rules learned from past mistakes & corrections |
| `draft a reply to <name\|email\|latest> [about ...]` | Creates a Gmail draft reply in your voice (never sends) |
| `draft an email to <address> about <topic>` | Creates a new Gmail draft in your voice (never sends) |
| `status` | Shows Gmail, Calendar, Drive, Chat, Gemini, Redis, writing voice, auto-draft, notification space, last briefing |
| `help` | Command list |

---

## HTTP endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health` | Health + configured flags (`gmail`, `calendar`, `drive`, `ai`, `aiModel`, `redis`, `cron`) |
| `POST /api/webhooks/gchat` | Google Chat webhook (verified OIDC / service-account JWT) |
| `GET/POST /api/cron/daily?task=brief\|important` | Vercel Cron entrypoint; requires `Authorization: Bearer $CRON_SECRET` (or `?secret=`) |
| `GET /api/auth/google` → `/api/auth/google/callback` | Optional local OAuth fallback for Gmail |

Example manual cron invocation:

```bash
curl "https://personal-ai-assistant-bot.vercel.app/api/cron/daily?task=brief&secret=$CRON_SECRET"
```

---

## Local development

```bash
npm install
cp .env.example .env.local   # fill in values
npm run dev                  # http://localhost:3000
npm run typecheck
npm test
```

For local Gmail OAuth fallback, add `http://localhost:3000/api/auth/google/callback` as a redirect URI and open `/api/auth/google` in a browser. For production, prefer the Apps Script bridge.

---

## Security notes

- **No auto-send**: only `users.drafts.create` is used; there is no send call anywhere in the codebase.
- **Owner allowlist**: Google Chat messages are only acted on for `OWNER_EMAIL`. If the webhook payload omits sender email, the first Chat user is bound as owner (keep app visibility restricted to your account and never set `ALLOW_UNVERIFIED_SENDERS=true` in production).
- **Webhook verification**: Chat webhook requires a valid OIDC token from the Workspace add-on service account / project. Signature verification is only disabled when `GOOGLE_CHAT_DISABLE_SIGNATURE_VERIFICATION=true` (local tests).
- **Cron**: protected by `CRON_SECRET`.
- **Apps Script bridge**: requires the shared secret in every POST body; it is deployed as "execute as me" so it can only access the owner's Gmail/Calendar/Drive, read-only except for draft creation.
- **Secrets**: `.env.local`, `.env.*`, `.vercel` are git-ignored. Never commit the service account JSON, refresh token, Gemini key, cron secret or bridge secret.

---

## Project layout

```
src/
  app/api/
    health/route.ts
    cron/daily/route.ts
    auth/google/{route,callback/route}.ts
    webhooks/[platform]/route.ts
  lib/
    agent.ts        Gemini tool-calling loop over live Gmail, Calendar, Drive & drafts
    ai.ts           Gemini free models + heuristics + draft generation
    assistant.ts    briefing, important scan, cron tasks, command router
    bot.ts          Chat SDK bot, Google Chat handlers, owner check
    config.ts       env config + feature flags
    format.ts       command parser + message formatting
    gmail.ts        Gmail API + Apps Script bridge transport
    google.ts       OAuth/Chat clients, owner space, proactive Chat messages
    memory.ts       persistent learned lessons + rolling chat history
    reminders.ts    persistent reminders delivered on due date via cron
    state.ts        Upstash Redis / memory state adapter
    voice.ts        learns & caches writing voice profile from sent mail
    workspace.ts    Calendar + Drive via Apps Script bridge
    types.ts
    core.test.ts
apps-script/
  Code.gs           Gmail + Calendar + Drive bridge (placeholder secret)
  appsscript.json   manifest (advanced services + scopes)
```
