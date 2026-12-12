# Count Me In — Expo version (web · iOS · Android)

The same app as the Python version in the parent folder, rebuilt with **React Native + Expo** so one
codebase runs as a **website**, an **iPhone app** and an **Android app**, all sharing one server and database.

Every feature of the original is here: typing availability in plain words ("weekdays after 6 except
Friday"), drag-to-select grid, quick Yes/No poll, heatmap, ranked best times (with drop-in events and partial attendance), lock-in with calendar
buttons and email invites, reply deadlines, organizer settings, "your events" list, time-zone hints.

## How it's put together (and why)

```
┌──────────── one Expo codebase (src/) ───────────┐
│  Web (react-native-web)   iOS app    Android app │
└───────────────┬─────────────────────────────────┘
                │ JSON over HTTPS (same API as the Python server)
┌───────────────▼────────────────┐      ┌───────────────────────┐
│  Node server (server/)         │─────▶│  Postgres             │
│  • /api/*  (port of server.py) │      │  Neon / Supabase /    │
│  • serves the built website    │      │  Render / any Postgres│
└────────────────────────────────┘      └───────────────────────┘
```

- **One server does both jobs**: it serves the API *and* the exported website, like the Python app did.
  That's one thing to deploy (a Docker image or `npm run build && npm run start:prod`), on any host.
- **Postgres** is the database everywhere. Hosted, it's whatever `DATABASE_URL` points at;
  [Neon](https://neon.tech)'s free tier is the recommended default (serverless, doesn't expire).
  **Locally there's nothing to install**: without `DATABASE_URL` the server runs
  [PGlite](https://pglite.dev), the real Postgres compiled to WebAssembly, inside the Node process
  (data in `.data/pglite`). Same SQL in development and production.
- **Phones talk to the same server.** The apps are built in the cloud with Expo's build service
  (EAS), so no Xcode or Android Studio is needed. Set `EXPO_PUBLIC_API_URL` to your server's address.
- The API is the same as the Python server's, so the original `tests_e2e.py` passes against it
  (copied here as `tests/api_test.py`).

## Run it on your computer

Needs Node.js 22+.

```bash
cd expo-app
npm install
npm run dev
```

That starts the API (http://localhost:8787, embedded Postgres) and the Expo dev server. Then:

- **Web:** press `w` (opens http://localhost:8081).
- **Your phone:** install **Expo Go** from the App Store / Play Store and scan the QR code (same Wi-Fi).
  The app finds the API on your computer automatically.
- **Simulators:** press `i` (needs Xcode) or `a` (needs Android Studio).

To try the production build locally (what gets deployed):

```bash
npm run build          # exports the website to dist/ and bundles the server to dist-server/
npm run start:prod     # http://localhost:8787 serves the website + API
```

## Put it online

### 1. Database (2 minutes)

Create a free Postgres database at [neon.tech](https://neon.tech) (or Supabase → Project settings →
Database → connection string). Copy the connection string, e.g.
`postgres://user:pass@ep-xxx.neon.tech/neondb?sslmode=require`. Tables are created automatically on first start.

### 2. Website + API

**Render (simplest):** the repo has a `render.yaml` at its root. In Render choose
*New → Blueprint*, pick this repo, paste the `DATABASE_URL` when asked, and deploy.
You get `https://count-me-in.onrender.com` (or similar), serving the website and the API.

**Cloudflare (auto-deploys on every push to GitHub, free, never sleeps):** the website is served
from Cloudflare's edge and the API runs as a Worker ([`worker/index.ts`](worker/index.ts),
config in [`wrangler.jsonc`](wrangler.jsonc)); the data stays in your Postgres.

1. In the Cloudflare dashboard: **Workers & Pages → Create → Import a repository**, connect GitHub
   and pick this repo. Then set:
   - **Project name:** `count-me-in` (must match `name` in `wrangler.jsonc`)
   - **Root directory** (under advanced settings): `expo-app`
   - **Build command:** `npm run build:web`
   - **Deploy command:** `npx wrangler deploy`
2. Open the new Worker → **Settings → Variables and Secrets** and add, each as type **Secret**:
   - `DATABASE_URL`: the connection string from step 1
   - `PUBLIC_URL`: your address, e.g. `https://countmein.yourdomain.com` (used in email links)
3. **Settings → Domains & Routes → Add → Custom domain**, e.g. `countmein.yourdomain.com`.
   If the domain is already on Cloudflare, the DNS record and HTTPS certificate are made for you.
4. Push to `main` (or click **Retry build**). Every later push to `main` deploys by itself; pushes to
   other branches get their own preview link.

Check it at `https://countmein.yourdomain.com/api/health`. To deploy from your computer instead:
`npx wrangler login`, then `npm run deploy:cloudflare`.

*Email alerts on Cloudflare* go through [Cloudflare Email Service](https://developers.cloudflare.com/email-service/)
(the `EMAIL` binding in `wrangler.jsonc`):

1. **Compute → Email Service → Email Sending → Onboard Domain**, and pick your domain.
   Cloudflare adds the DNS records it needs (SPF, DKIM, bounce handling) by itself.
2. Add the secret `EMAIL_FROM`, an address on that domain, e.g. `countmein@yourdomain.com`.

On the **Workers Free** plan, Cloudflare only delivers to addresses you've verified under
**Email Routing → Destination Addresses**, which is fine for trying it out but not for friends'
addresses. The **Workers Paid** plan ($5/month) sends to anyone, with 3,000 emails a month included.
Failed sends show in the Worker's logs with Cloudflare's reason (e.g. `E_RECIPIENT_PLAN_RESTRICTED`).

Prefer [Resend](https://resend.com) (free for 3,000 emails a month to anyone)? Add your domain in
Resend and also set the secret `RESEND_API_KEY`: emails then go through Resend instead. Without
`EMAIL_FROM` or `RESEND_API_KEY`, lock-ins still work and emails are only logged.

*Faster database (optional):* every request opens a new database connection. Cloudflare
[Hyperdrive](https://developers.cloudflare.com/hyperdrive/) keeps them open near your database:
`npx wrangler hyperdrive create count-me-in-db --connection-string="postgres://…"`, then
uncomment the `hyperdrive` line in `wrangler.jsonc` with the id it prints, and push.

**Anywhere that runs Docker** (Fly.io, Railway, Google Cloud Run, a VPS):

```bash
docker build -t count-me-in .
docker run -p 8787:8787 -e DATABASE_URL='postgres://…' count-me-in
```

**Without Docker:** `npm ci && npm run build && DATABASE_URL=… npm run start:prod`.

| Setting | Meaning |
|---|---|
| `DATABASE_URL` | Postgres connection string. Unset → embedded PGlite in `PGLITE_DIR` (fine for trying it; use a volume) |
| `PORT` | default `8787` |
| `PUBLIC_URL` | address used for links in emails (defaults to the address the request came in on) |
| `EMAIL_FROM` | sender address. On Cloudflare this turns on Cloudflare Email Service (the `EMAIL` binding) |
| `RESEND_API_KEY` | email alerts through Resend's web API instead (works everywhere, Cloudflare included) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` | email alerts through any SMTP service (Resend, Postmark, SendGrid, Gmail app password). Neither set → emails are saved as `.eml` files in `OUTBOX_DIR` |
| `PGLITE_DIR`, `OUTBOX_DIR`, `WEB_DIR` | where the embedded database, unsent emails and the website build live |

### 3. iPhone and Android apps

1. Put your server's address in `eas.json` → `build.base.env.EXPO_PUBLIC_API_URL`
   (and optionally `EXPO_PUBLIC_WEB_URL` if the website lives somewhere else). Shared links point there.
2. Change the bundle id `app.countmein.mobile` in `app.json` to one you own.
3. Build in the cloud (free Expo account; no Mac needed for Android, and none needed for iOS either):

```bash
npx eas-cli@latest login
npx eas-cli@latest build --platform android --profile preview     # an .apk to install directly
npx eas-cli@latest build --platform all --profile production       # store builds
npx eas-cli@latest submit --platform ios                           # App Store (needs an Apple developer account)
npx eas-cli@latest submit --platform android                       # Play Store (needs a Play developer account)
```

Shared links are normal web links, so friends without the app just use the website. People with the
app can paste a link on its home screen ("Got an invite link?") to open it in the app.

## Tests

```bash
npm run typecheck
npm run server &                                     # API on :8787
python3 tests/api_test.py http://127.0.0.1:8787      # 97 API checks (same as the Python version's)
npm run build:web && ../.venv/bin/python tests/e2e.py   # end-to-end UX run in Chrome
```

`tests/e2e.py` plays an organizer on a laptop and two friends on phones (touch, dark mode, another
time zone) through the whole flow, about 60 checks, and saves screenshots to `tests/e2e-shots/`.
It needs Playwright and Google Chrome:
`python3 -m venv ../.venv && ../.venv/bin/pip install playwright`.

## Layout

```
src/app/          screens (Expo Router): index.tsx = create page, e/[id].tsx = event page
src/components/   grid, calendar, organizer settings, buttons/inputs/toasts
src/lib/          API client, formatting, storage, share/copy helpers, quicktype.ts (typed-text parser)
server/           Node server: logic.ts (port of server.py), db.ts (Postgres/PGlite), email.ts, app.ts (routes)
tests/            api_test.py, e2e.py
Dockerfile, eas.json, app.json
```
