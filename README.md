<p align="center">
  <img src="assets/icon.svg" width="72" height="72" alt="Personal AI Assistant icon">
</p>

<h1 align="center">Personal AI Email Assistant</h1>

<p align="center">
  A private, <strong>$0 / free-tier</strong> AI assistant for <strong>Google Chat</strong> that manages your Gmail, Google Calendar, and Google Drive — with daily briefings, full-mailbox search, voice-matched reply drafts, past &amp; upcoming calendar checks, reminders, and persistent self-correction memory.
</p>

<p align="center">
  <strong>Built with:</strong> Next.js App Router · Vercel Chat SDK (<code>chat</code> + <code>@chat-adapter/gchat</code>) · Gemini API (free tier) · Google Apps Script · Upstash Redis
</p>

---

## Screenshots

### Web Status Dashboard
Live status page served from your Vercel deployment showing every connected service and available command.

![Web status dashboard showing connected Gmail, Calendar, Drive, Google Chat, Gemini AI, Redis, and daily cron badges](assets/screenshots/web-dashboard.png)

### Daily Briefing in Google Chat
Automated morning summary in Google Chat with prioritized emails, reasons, and inbox overview. *(All personal names, email subjects, and account details blurred for privacy.)*

![Real Google Chat daily briefing screenshot with all personal and email details blurred](assets/screenshots/chat-briefing.png)

### Recruiter & Hiring Manager Search
Ask natural questions like *"did any recruiter or hiring manager message me in last 1 month"* — the assistant searches Gmail live using Gemini tool-calling and separates direct outreach from automated job digests. *(All sender names, companies, and subjects blurred.)*

![Real Google Chat recruiter search screenshot with all recruiter names, companies, and email contents blurred](assets/screenshots/chat-recruiter-search.png)

### Writing-Voice Learning (`learn my voice`)
Studies up to 25 recent sent emails (stripping quoted replies) and summarizes your tone, sentence rhythm, greetings, sign-offs, and writing habits. *(Personal details and quoted phrases blurred.)*

![Real Google Chat learn my voice screenshot showing writing style profile with personal phrases blurred](assets/screenshots/chat-voice.png)

### Draft-Only Email Creation (`draft saved in Gmail`)
Creates replies and new drafts right in Gmail in your learned voice — **never sends email on its own**. *(Recipient email and names blurred.)*

![Real Google Chat draft confirmation screenshot with recipient email and names blurred](assets/screenshots/chat-draft.png)

---

## What It Can Do

| Capability | Description |
| --- | --- |
| **Daily briefing** (`brief me`) | Summarizes unread emails, flags urgent items (deadlines, bills, security, **interview invites &amp; recruiter outreach**), shows next 48h Calendar events, Drive edits (last 24h), and due reminders. |
| **Important alerts** (`important` + cron) | Scans for urgent emails &amp; upcoming meetings and proactively messages your Google Chat DM. |
| **Full mailbox access** | Reads your **entire** inbox, sent mail, and drafts (`read all my emails`, `inbox`, `sent`, `drafts`, `search <query>`) with live totals and direct Gmail links — not just unread messages. |
| **Draft-only replies (never sends)** | Auto-drafts replies for actionable important emails and drafts replies or new emails on request. Only `users.drafts.create` is ever called — there is **no send or delete code** anywhere in this repo. |
| **Learns your writing voice** (`learn my voice`) | Reads up to 25 recent sent emails (stripping quoted reply chains), learns your tone, greetings, sign-offs, sentence rhythm, and vocabulary, and caches the profile in Redis for 7 days. |
| **Past &amp; future Calendar** | Checks upcoming events (`calendar`) **and** past windows (e.g. *"any meetings or interviews in the last 30 days?"*), cross-referencing Gmail for invites, prescreens, and cancellations. |
| **Google Drive monitoring** | Lists recent files and searches Drive by name or full text (`drive`, `search drive <query>`). |
| **Persistent reminders** | Say *"remind me on Jan 19th"* (even using recent chat context) or check `reminders`. Reminders are saved in Redis and delivered in Google Chat on the due date during your daily check. |
| **Learns from mistakes** (`lessons`) | Saves durable rules whenever you correct it in chat (*"you forgot..."*, *"remember to always..."*), plus rolling chat history per space so follow-up questions keep full context. |
| **Free-tier Gemini fallback** | Uses the best available free-tier model with automatic per-model cooldowns (`gemini-3.8-flash` → `3.7-flash` → `3.6-flash` → `3.5-flash` → `3.5-flash-lite` → `3.1-flash-lite` → local heuristics), so overloaded (`503`) or rate-limited (`429`) models fail over in seconds. |

---

## Architecture

```mermaid
flowchart LR
  U[You in Google Chat DM] -->|webhook| W["/api/webhooks/gchat"]
  W --> B[Vercel Chat SDK Bot]
  B --> A[assistant.ts & agent.ts]
  A --> AI["Gemini API (free tier)<br/>3.8 → 3.7 → 3.6 → 3.5 → flash-lite"]
  A --> S[("Upstash Redis<br/>state · voice · reminders · lessons · history")]
  A -->|shared-secret POST| P["Google Apps Script bridge<br/>apps-script/Code.gs"]
  P --> G[Gmail API]
  P --> C[Google Calendar API]
  P --> D[Google Drive API]
  V["Vercel Cron (0 12 * * *)"] -->|Bearer CRON_SECRET| K["/api/cron/daily"]
  K --> A
  A -->|proactive DM| U
```

**Why Google Apps Script?** For personal `@gmail.com` accounts, standard OAuth apps in *Testing* mode expire refresh tokens every 7 days. The tiny Apps Script web app runs as you behind a shared secret, giving durable, free access to Gmail, Calendar, and Drive with zero paid services.

---

## Prerequisites ($0 Free Tiers)

You do **not** need a credit card or paid plan for any of these:

1. **Node.js 20+** and a **GitHub** account
2. **Google account** (`@gmail.com`) + a **Google Cloud project with NO billing account attached**
3. **Google AI Studio** free-tier Gemini API key
4. **Vercel** account (**Hobby** plan — free)
5. **Upstash Redis** (**Free** tier via the Vercel Marketplace)

---

## Step-by-Step Installation

### 1. Fork or clone the repository

```bash
git clone https://github.com/akhil27/personal-ai-assistant-bot.git
cd personal-ai-assistant-bot
npm install
cp .env.example .env.local
```

### 2. Create a free Google Cloud project & Gemini API key

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (do **not** link a billing account).
2. Enable the **Google Chat API** (and note your **Project Number** from Project Settings).
3. Go to [Google AI Studio](https://aistudio.google.com/apikey) and create a free API key tied to that project → save it as `GEMINI_API_KEY`.
4. Under **IAM &amp; Admin → Service Accounts**, create a service account, generate a **JSON key**, and save the single-line JSON as `GOOGLE_CHAT_CREDENTIALS`.

### 3. Deploy the Google Apps Script bridge (Gmail, Calendar & Drive)

1. Go to [script.google.com](https://script.google.com/) → **New project**, and name it (e.g. `Personal Email Assistant Bridge`).
2. Open **Project Settings** and enable **Show `appsscript.json` manifest file in editor**.
3. Replace `appsscript.json` with [`apps-script/appsscript.json`](apps-script/appsscript.json) (enables Gmail v1, Calendar v3, and Drive v3 advanced services with read-only Calendar/Drive scopes and Gmail draft access).
4. Replace `Code.gs` with [`apps-script/Code.gs`](apps-script/Code.gs), and replace `REPLACE_WITH_LONG_RANDOM_SECRET` with a long random string (e.g. `openssl rand -hex 24`).
5. Click **Deploy → New deployment → Web app**:
   - **Execute as:** Me
   - **Who has access:** Anyone
6. Authorize the requested permissions (you may see Google's standard *"Google hasn't verified this app"* notice because it's your own private script — click **Advanced → Go to project**).
7. Copy the deployed `/exec` URL into `GMAIL_APPS_SCRIPT_URL` and your secret into `GMAIL_APPS_SCRIPT_SECRET`.

> Supported bridge actions: `listMessages`, `listMailbox`, `getMessages`, `mailboxStats`, `getMessage`, `getThread`, `createDraft`, `listCalendarEvents`, `listDriveFiles`.

### 4. Deploy to Vercel & connect GitHub

1. Push your fork/repo to GitHub.
2. In [Vercel](https://vercel.com/new), import the GitHub repository (**Hobby** plan). Every future push to `main` will auto-deploy.
3. In the Vercel project → **Storage / Integrations**, add **Upstash for Redis (Free tier)** so `REDIS_URL` is configured automatically.
4. Generate a cron secret (`openssl rand -hex 24`) and set it as `CRON_SECRET`.
5. In Vercel → **Settings → Environment Variables**, add all variables listed in the [Environment Variables](#environment-variables) table below (Production &amp; Preview).
6. Redeploy so the environment variables take effect.

### 5. Connect the Google Chat app

1. In Google Cloud Console → **APIs &amp; Services → Google Chat API → Configuration**:
   - **App name:** `Email Assistant` (or your choice)
   - **Connection settings:** HTTP endpoint URL → `https://<your-vercel-app>.vercel.app/api/webhooks/gchat`
   - **Visibility:** Restrict strictly to your own Google email address.
2. Set `GOOGLE_CHAT_PROJECT_NUMBER` and `GOOGLE_CHAT_WORKSPACE_ADDON_SERVICE_ACCOUNT_EMAIL` (`service-<PROJECT_NUMBER>@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`) in Vercel if using Workspace Add-on mode.
3. Open [Google Chat](https://chat.google.com/), start a DM with your app, and send **`status`**!

---

## Commands & Examples

You can use short commands **or** plain English:

| Command / Example | What it does |
| --- | --- |
| `brief me` | Daily briefing: due reminders, important emails, draft links, Calendar (48h), Drive changes (24h) |
| `important` | Check important unread emails &amp; upcoming events right now |
| `read all my emails` | Mailbox overview with live totals + recent inbox, sent &amp; drafts |
| `inbox [N]` / `sent [N]` / `drafts [N]` | Browse messages in a specific folder with direct Gmail links |
| `search <query>` / `search sent <query>` | Search your entire mailbox (or one folder) |
| `did any recruiter or hiring manager message me in last 1 month?` | Live tool-calling Gmail search separating real human outreach from automated job alerts |
| `calendar` / `agenda` | Next 48 hours of Calendar events |
| `any meetings or interviews in the last 30 days?` | Queries **past** Google Calendar events + cross-checks Gmail |
| `drive` / `search drive <query>` | Lists recent Drive files or searches by name / content |
| `remind me on jan 19th` | Saves a contextual reminder in Redis (pings you during the daily check on that date) |
| `reminders` | List all active reminders |
| `learn my voice` | Studies up to 25 sent emails to learn your writing style |
| `my writing style` | Shows your cached writing voice profile |
| `draft a reply to <name\|email\|latest> [about ...]` | Creates a Gmail reply draft in your voice (never sends) |
| `draft an email to <address> about <topic>` | Creates a new Gmail draft in your voice (never sends) |
| `lessons` | Displays rules learned from past corrections |
| `status` / `help` | Connection checks and command list |

---

## Environment Variables

See [`.env.example`](.env.example) for a clean template.

| Variable | Required | Description |
| --- | --- | --- |
| `OWNER_EMAIL` | yes | Your Google email address (strict owner allowlist) |
| `OWNER_NAME` | yes | Your first name used in greetings &amp; sign-offs |
| `OWNER_TIMEZONE` | no | IANA timezone (default `America/Chicago`) |
| `BOT_USERNAME` | yes | Handle used to strip `@mentions` (default `EmailAssistant`) |
| `GOOGLE_CHAT_CREDENTIALS` | yes | Google Chat service account JSON (single line) |
| `GOOGLE_CHAT_PROJECT_NUMBER` | yes | GCP project number for webhook verification |
| `GOOGLE_CHAT_WORKSPACE_ADDON_SERVICE_ACCOUNT_EMAIL` | yes | Workspace Add-on service account email for OIDC token verification |
| `GMAIL_APPS_SCRIPT_URL` | recommended | Deployed Apps Script Web App `/exec` URL |
| `GMAIL_APPS_SCRIPT_SECRET` | recommended | Shared secret matching `SHARED_SECRET` in `Code.gs` |
| `GEMINI_API_KEY` | yes | Free-tier Gemini API key |
| `GEMINI_MODEL` | no | Primary model (default `gemini-3.8-flash`) |
| `GEMINI_FALLBACK_MODELS` | no | Comma-separated fallback ladder (default `gemini-3.7-flash,gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite`) |
| `REDIS_URL` | prod | Upstash Redis URL (in-memory fallback for local dev) |
| `CRON_SECRET` | yes | Protects `/api/cron/daily` |
| `AUTO_DRAFT` | no | Set `false` to turn off automatic draft creation during briefings |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REFRESH_TOKEN` | fallback | Optional direct OAuth fallback (Testing tokens expire after 7 days) |
| `APP_URL` | no | Auto-detected on Vercel; defaults to `http://localhost:3000` locally |

> `GOOGLE_APPS_SCRIPT_URL` and `GOOGLE_APPS_SCRIPT_SECRET` are also accepted as aliases for `GMAIL_APPS_SCRIPT_*`.

---

## HTTP Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /` | Web status dashboard (connection badges + command guide) |
| `GET /api/health` | JSON health &amp; configuration check |
| `POST /api/webhooks/gchat` | Verified Google Chat webhook |
| `GET/POST /api/cron/daily?task=brief\|important` | Daily cron entrypoint (`Authorization: Bearer $CRON_SECRET` or `?secret=`) |
| `GET /api/auth/google` → `/api/auth/google/callback` | Optional local Gmail OAuth fallback |

Manual test for the briefing cron:

```bash
curl "https://<your-vercel-app>.vercel.app/api/cron/daily?task=brief&secret=$CRON_SECRET"
```

---

## Local Development

```bash
npm run dev        # http://localhost:3000
npm run typecheck  # TypeScript check
npm test           # Vitest unit tests
npm run build      # Production build
```

---

## Security & Free-Tier Notes

- **Draft-only guarantee:** Only `users.drafts.create` is ever called. There is no code path to send or delete email.
- **Owner-only access:** Requests are verified via Google Chat OIDC/JWT and restricted to `OWNER_EMAIL`. Never enable `ALLOW_UNVERIFIED_SENDERS=true` or `GOOGLE_CHAT_DISABLE_SIGNATURE_VERIFICATION=true` in production.
- **Apps Script bridge:** Protected by a shared secret in every POST body.
- **Strictly $0:** Vercel Hobby allows 1 daily cron (`0 12 * * *` = 6:00 AM CST / 7:00 AM EST), so reminders notify on their due date during the daily check rather than to the exact minute. Keep GCP billing disabled (`billingEnabled: false`) to stay guaranteed free.
- **Secrets:** `.env.local`, `.env.*`, and `.vercel` are git-ignored.

---

## Project Layout

```text
assets/
  icon.svg                app icon
  screenshots/            README preview screenshots (web dashboard + sample Chat UI)
apps-script/
  Code.gs                 Gmail + Calendar + Drive bridge (placeholder secret)
  appsscript.json         Apps Script manifest (advanced services + scopes)
src/
  app/
    page.tsx              web status dashboard
    api/
      health/route.ts
      cron/daily/route.ts
      auth/google/{route,callback/route}.ts
      webhooks/[platform]/route.ts
  lib/
    agent.ts              Gemini tool-calling agent (Gmail, Calendar, Drive, reminders, lessons, drafts)
    ai.ts                 free-tier Gemini fallback ladder with per-model cooldowns + heuristics
    assistant.ts          briefings, important scans, cron tasks, command routing
    bot.ts                Vercel Chat SDK setup + Google Chat owner check
    config.ts             environment configuration & feature flags
    format.ts             command parser + Google Chat formatting
    gmail.ts              Gmail API + Apps Script bridge client
    google.ts             Google Chat / OAuth clients & proactive messaging
    memory.ts             persistent learned lessons + rolling chat history
    reminders.ts          persistent reminders delivered on due date via cron
    state.ts              Upstash Redis / in-memory state adapter
    voice.ts              learns & caches writing voice profile from sent mail
    workspace.ts          Google Calendar (past & future) + Drive client
    types.ts
    core.test.ts          Vitest unit tests
```
