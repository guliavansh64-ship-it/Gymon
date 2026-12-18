# GymOn Setup, Admin Dashboard, User Panel & Free Deployment Guide

This is the complete single-stop guide to running, administering, and deploying **GymOn** with **zero paid services**. All core features, including non-guest authentication, Gmail and phone contact storage, automatic logo/splash/theme customization, free self-serve subscriptions, the Built-in Free AI Coach, and the standalone Admin Dashboard, work out of the box without paid API keys, paid SMS/email gateways, paid payment processors, or paid cloud hosting.

---

## Table of Contents

1. [Direct Access Links](#1-direct-access-links)
2. [Admin Dashboard Access & Walkthrough (`/admin`)](#2-admin-dashboard-access--walkthrough-admin)
3. [User Panel Access & Walkthrough (`/`)](#3-user-panel-access--walkthrough-)
4. [Complete Free Local Setup](#4-complete-free-local-setup-zero-paid-services)
   - [Method A: Direct Node.js (Zero Docker: Linux, macOS, Termux/Android, Free VPS)](#method-a-direct-nodejs-zero-docker)
   - [Method B: Docker Compose (Recommended Stack)](#method-b-docker-compose)
5. [Free Public HTTPS Deployment (Zero Paid Hosting)](#5-free-public-https-deployment-zero-paid-hosting)
   - [Option 1: Cloudflare Tunnel (Free Tier, No Open Ports)](#option-1-cloudflare-tunnel-free-tier)
   - [Option 2: Tailscale Serve (Free Tier, Private HTTPS)](#option-2-tailscale-serve-free-tier)
   - [Option 3: Free VPS (Oracle Cloud Always Free) + Caddy or Nginx + Let's Encrypt](#option-3-free-vps-with-caddy-or-nginx-lets-encrypt)
   - [Option 4: Free Container Platforms (Render / Fly.io)](#option-4-free-container-platforms-render--flyio)
6. [Complete Free `.env` Configuration Reference](#6-complete-free-env-configuration-reference)
7. [Backups & Verification](#7-backups--verification)
8. [Troubleshooting](#8-troubleshooting)

---

## 1. Direct Access Links

### Admin Dashboard Direct URLs

| Deployment Mode | Admin Dashboard URL |
|---|---|
| **Docker Compose (local)** | `http://localhost:8080/admin` |
| **Node + Vite dev server (local)** | `http://localhost:5173/admin` |
| **Production HTTPS domain** | `https://<your-domain>/admin` |

> Note: Visiting `/admin/` automatically redirects to `/admin`.

### User Panel Direct URLs

Replace `<base>` with `http://localhost:8080`, `http://localhost:5173`, or `https://<your-domain>`:

| Screen | Direct URL |
|---|---|
| **User App Root / Sign-in / Home** | `<base>/` and `<base>/#/home` |
| **Weekly Plan & Routines** | `<base>/#/plan` |
| **Active Workout** | `<base>/#/workout` |
| **Stats & Analytics** | `<base>/#/stats` |
| **Workout History** | `<base>/#/history` |
| **Exercise Library** | `<base>/#/library` |
| **Settings Root** | `<base>/#/settings` |
| **Look & Home (Logo, Splash & Theme)** | `<base>/#/settings/look` |
| **Seasonal Themes** | `<base>/#/settings/themes` |
| **Account & Security** | `<base>/#/settings/account` |
| **Contacts & Notifications (Gmail & Phone)** | `<base>/#/settings/contacts` |
| **Subscription Page (Free Self-Serve)** | `<base>/#/settings/subscription` or `<base>/#/subscription` |
| **AI Coach Chat** | `<base>/#/coach` |
| **AI Coach Intake / Plan Setup** | `<base>/#/coach/intake` |
| **AI Coach Settings (Mobile/Local)** | `<base>/#/coach/setup` |

---

## 2. Admin Dashboard Access & Walkthrough (`/admin`)

### Security & Isolation Architecture

GymOn uses a **standalone Admin Portal** (`api/admin-auth.js`) that is completely isolated from User Panel accounts:

- **Separate credentials store**: The single operator admin record is stored in `DATA_DIR/admin.json` (never in `DATA_DIR/db.json` with user profiles).
- **Separate session cookie**: Signing in to `/admin` issues `gymon_admin` (or `__Host-gymon_admin` when `ORIGIN` uses `https://`). Regular user-app sessions (`gymsid`) never grant access to `/api/admin/*` or `/admin`.
- **No user-app elevation**: `FIRST_USER_ADMIN` and `ADMIN_UIDS` do not promote user-app signups to admin portal access.

### Option 1: First-Visit Setup via Browser UI

1. Start GymOn and open the Admin Dashboard URL:
   - Docker: `http://localhost:8080/admin`
   - Vite dev: `http://localhost:5173/admin`
   - Production: `https://<your-domain>/admin`
2. On first visit (before `DATA_DIR/admin.json` exists), the **Set up admin login** screen appears.
3. Choose **Passkey** (on `localhost` or `https://`) or **Password** (works on any HTTP or HTTPS browser):
   - Enter an **Admin username** (2 to 40 characters).
   - If using a password, enter a strong **Password** of **at least 10 characters** (common weak passwords like `password123`, `1234567890`, or `opengym123` are rejected).
4. Submit **Create Admin Account** (or **Create Admin with Passkey**). You are signed in immediately.

### Option 2: Zero-Touch `.env` Bootstrap

To provision the admin login automatically on server boot without using the browser setup form, set these variables in `.env` before starting the API (only applies if `DATA_DIR/admin.json` does not exist yet):

```dotenv
ADMIN_USERNAME=gymonadmin
ADMIN_PASSWORD=replace-with-a-strong-12plus-char-passphrase
```

On startup, `api/admin-auth.js` hashes `ADMIN_PASSWORD` with `scrypt` and writes `DATA_DIR/admin.json`. You can then sign in immediately at `/admin`.

### Overview of All 6 Admin Dashboard Tabs

Once signed in at `/admin`, the dashboard displays KPI summary tiles (`Users`, `Training now`, `Synced 7 days`, `Disabled`) and six tabs:

1. **Users (`People & Live Sessions`)**
   - Monitor users currently training live, filter accounts by name or email, and open any user's detail sheet.
   - View synced counts (`Workouts`, `Weigh-ins`, `Measurements`, `Routines`, `Last sync`, `On disk`) and stored contact info (email / phone).
   - Disable or re-enable accounts, issue one-time **password reset codes** (`POST /api/admin/user/password-reset`), issue **passkey recovery codes** (`POST /api/admin/user/recovery`), or delete an account (which first saves a private recovery snapshot under `DATA_DIR/admin-deletion-backups/`).
2. **Access (`Invites & Portal Security`)**
   - Under **Portal credentials**, open **Manage passkeys & password** to add/remove admin passkeys or update the admin password.
   - Under **Invite codes**, generate or revoke one-time signup invite codes (enforced when `INVITE_ONLY=1`).
3. **Modules (`AI Coach & Add-ons`)**
   - **AI Coach**: Enabled out of the box using **Built-in Free Coach (Local)** with zero API keys required. You can also switch providers (Ollama/LM Studio local endpoints, Google AI Studio Gemini, OpenRouter, OpenAI, Anthropic, or `Fixture`), adjust daily per-profile/instance caps, or toggle the Coach off.
   - Shows **Identity provider (OIDC)** status when `OIDC_ISSUER` is configured, **Community** moderation when `LIBRARY=on`, and **Gyms** management when `TRAINERS=on`.
4. **Notifications (`Notification Services`)**
   - Contains five sub-tabs:
     - **Notification Services**: Optional SMS Gateway Official, SendDesk WhatsApp, and IndiaMail status (not required for free operation).
     - **Templates & Channels**: Event channel rules, automatic subscription reminders, and message template editor.
     - **Announcements**: Queue announcements to selected users.
     - **Delivery History**: Filterable log of queued/delivered notifications.
     - **Subscriptions & Trial**: View subscriber stats, configure trial availability and trial length (`trialEnabled`, `trialDays`), add/edit visible plans (`Weekly`, `Monthly`, `6 Months`, `Yearly`, or custom plans), manually grant/extend/cancel access, and inspect subscription history.
5. **Activity (`Audit & Privacy`)**
   - Browse the append-only audit log (`DATA_DIR/audit.log`), filter by `All`, `Sign-ins`, `Admin`, or `Failed`, and review the server's `ADMIN_DATA_VIEW` privacy status.
6. **Analytics (`Usage analytics`)**
   - Aggregate active-user, subscription, notification, and backend readiness metrics computed from saved instance records.

---

## 3. User Panel Access & Walkthrough (`/`)

### Step 1: Non-Guest Registration & Login (Plus Guest Mode)

1. Open `<base>/` (for example `http://localhost:8080/` or `http://localhost:5173/`).
2. **Password sign-in is enabled by default** (`PASSWORD_LOGIN=1`), so every browser, including plain `http://` LAN URLs and browsers without WebAuthn, can create a real synced profile:
   - Tap **Create new profile**.
   - Choose **Passkey** (if supported on `localhost` or `https://`) or **Password**.
   - Enter your profile name and (for Password) a passphrase of at least 10 characters. If `INVITE_ONLY=1` is set on the server, enter an invite code from the Admin Dashboard.
3. Returning users can sign in with **Sign in with passkey**, **Sign in with password** (using profile name or sign-in email), **Sign in with {OIDC provider}** (if configured), or **Continue without account** (Guest mode, when `ALLOW_GUEST=1`).
4. **Android & iOS mobile app ("Connect to my server")**: On the **Connect to my server** sheet, choose either **Pairing code** (minted from a signed-in browser under **Settings -> Account -> Pair the mobile app**) or **Password** (**Sign in** or **Create profile** directly from the phone, exchanging credentials for a cookie-less mobile bearer token).

### Step 2: Gmail Address & Phone Number Collection

- Right after a signed-in non-guest user logs in or boots without a stored Gmail address or phone number, GymOn opens the **contact collection prompt**.
- Enter your **Gmail address** (e.g. `name@gmail.com`) and **phone number** (e.g. `+15551234567` or local 7–15 digit format) and save.
- This saves directly to your account via `PUT /api/account/contacts` with **zero paid SMS or email gateways required**, permanently dismissing the missing-info prompt once both are saved.
- You can update your Gmail address, phone number, or notification preferences anytime at `<base>/#/settings/contacts` (**Settings -> Account -> Contacts & notifications**).

### Step 3: Automatic App Logo, Splash Screen & Theme Customization

1. Open `<base>/#/settings/look` (**Settings -> Set once -> Look & Home**):
   - **Theme**: Switch between **Dark**, **Light**, and **System** (follows OS `prefers-color-scheme`).
   - **Accent color**: Pick any preset swatch or your own custom hex color.
   - **GymOn Logo Picker**: Keep **Auto** for automatic calendar/festival logo and accent updates, or tap any available logo tile to override the active brand logo immediately. Toggle **Match accent color to active logo** (`Auto` / `On` / `Off`) to coordinate the app accent with the selected logo.
2. Changes propagate automatically across:
   - The main app header/login brand logo
   - Browser favicon and Apple touch icon
   - The pre-paint splash screen (`localStorage['gym_brand_v1']` read before React mounts)
   - The active UI theme and accent color
3. Open `<base>/#/settings/themes` (**Settings -> Look & Home -> Seasonal themes**) to configure individual seasonal/festival overlays (`Auto` / `On` / `Off`), workout decorations, and seasonal colors. (Note: December-only holiday themes stay hidden outside December.)

### Step 4: Free Self-Serve Subscriptions

1. Open `<base>/#/settings/subscription` or `<base>/#/subscription` (also accessible via **Settings -> Account -> Subscription**).
2. Signed-in users can:
   - **Start free trial**: Once your Gmail address and phone number are saved (either via the contact prompt or `/#/settings/contacts`), tap **Start free trial** (`POST /api/subscription/trial`) to activate the server's configured free trial immediately.
   - **Activate or switch any plan**: Tap **Activate plan** / **Switch plan** on any enabled plan (`Weekly`, `Monthly`, `6 Months`, `Yearly`, or admin-defined plans) via `POST /api/subscription/activate` without any payment gateway or credit card.
   - **Cancel anytime**: Tap **Cancel plan** (`POST /api/subscription/cancel`) and review your **Subscription history** below.
3. Guest users who open `/#/subscription` see the available plans along with a direct prompt to sign in or create a profile to activate one.

### Step 5: Free Built-in AI Coach

1. Open `<base>/#/coach` (or tap the **AI Coach** card on `<base>/#/plan`, or go straight to `<base>/#/coach/intake`).
2. The **Built-in Free Coach (Local)** works automatically out of the box for both signed-in accounts and browser guests, with no API key or paid subscription required.
3. Use it to:
   - **Build a training plan** (`/coach/intake`): Generates a multi-day weekly split matched to your equipment, days per week, session length, and focus.
   - **Refine a plan**: Ask to swap exercises, adjust volume, or rebalance days.
   - **Review recent training**: Analyzes logged workouts and bodyweight trends to propose progressions or deloads.
   - **Session debrief & mid-workout adapt**: Summarizes completed sessions and adapts today's session for pain, short time, or fatigue.
   - **Ask training questions**: Answers questions about rest times, progressive overload, splits, recovery, and exercise alternatives from your library.

---

## 4. Complete Free Local Setup (Zero Paid Services)

> **Package Manager Note**: This repository uses `package-lock.json` and **`npm`**. On Termux/Android, Node.js and `npm` run directly without needing Docker; never run automated OS package-manager installs without checking your local environment first.

### Method A: Direct Node.js (Zero Docker)

Works on **Linux, macOS, Windows (WSL/Node), Termux/Android, or any bare-metal VPS** with Node.js (v20+ recommended; tested on Node 26).

1. **Clone the repository and install dependencies**:

```bash
git clone https://github.com/DuarteSantos8/openGym GymOn
cd GymOn
cd api && npm ci
cd ../frontend && npm ci
cd ..
```

2. **Create your `.env` (or export environment variables)** for local direct-Node execution. Notice `DATA_DIR=./data` keeps all data inside the project folder instead of `/data`:

```dotenv
PORT=3000
DATA_DIR=./data
RP_ID=localhost
ORIGIN=http://localhost:5173
RP_NAME=GymOn
PASSWORD_LOGIN=1
ALLOW_GUEST=1
ADMIN_USERNAME=gymonadmin
ADMIN_PASSWORD=replace-with-a-strong-12plus-char-passphrase
```

3. **Start the API server** (in terminal 1):

```bash
set -a && . ./.env && set +a
node api/server.js
```

You should see: `gym-api on :3000 (rpID=localhost, origin=http://localhost:5173)`

4. **Run the Frontend** (in terminal 2):

   - **Option A1 - Vite dev server (quickest on Termux, macOS, Linux)**:
     ```bash
     cd frontend
     API_ORIGIN=http://localhost:5173 API_TARGET=http://127.0.0.1:3000 npm run dev -- --host 127.0.0.1 --port 5173
     ```
     Open:
     - User Panel: `http://localhost:5173/`
     - Admin Dashboard: `http://localhost:5173/admin`

   - **Option A2 - Production static build + Node/Caddy/Nginx**:
     ```bash
     cd frontend
     npm run build
     ```
     Serve `frontend/dist` (and `catalogue/media` mounted at `/exercise-media/`) behind any free static/reverse proxy (such as Caddy or Nginx) that proxies `/api/` to `http://127.0.0.1:3000`, `/admin` to `/admin.html`, and sets `ORIGIN` to match the proxy's URL (e.g. `http://localhost:8080` or `https://gym.example.com`).

### Method B: Docker Compose

Requires Docker Engine + Compose plugin. No local Node.js installation is needed.

1. **Clone and create `.env`**:

```bash
git clone https://github.com/DuarteSantos8/openGym GymOn
cd GymOn
cp .env.example .env
```

2. **Edit `.env`** (defaults work out of the box on `http://localhost:8080`; add your standalone admin credentials if you want zero-touch bootstrap):

```dotenv
RP_ID=localhost
ORIGIN=http://localhost:8080
WEB_PORT=8080
RP_NAME=GymOn
PASSWORD_LOGIN=1
ALLOW_GUEST=1
ADMIN_USERNAME=gymonadmin
ADMIN_PASSWORD=replace-with-a-strong-12plus-char-passphrase
```

3. **Build and start**:

```bash
docker compose up -d --build
# Or pull prebuilt multi-arch images:
# docker compose pull && docker compose up -d
```

4. **Open GymOn**:
   - User Panel: `http://localhost:8080/`
   - Admin Dashboard: `http://localhost:8080/admin`

---

## 5. Free Public HTTPS Deployment (Zero Paid Hosting)

Passkeys (WebAuthn) and Web Push notifications require **HTTPS** on a real hostname (only `http://localhost` is exempt). All four methods below give you valid HTTPS without paying for cloud hosting.

### Option 1: Cloudflare Tunnel (Free Tier)

Run GymOn at home (Docker or Direct Node) with **no open router ports** and automatic Cloudflare HTTPS:

1. Point a domain you manage on Cloudflare to a free **Cloudflare Tunnel** (`cloudflared`) routing `https://gym.example.com` -> `http://127.0.0.1:8080` (Docker) or your local web server port.
2. Update `.env`:

```dotenv
WEB_PORT=127.0.0.1:8080
RP_ID=gym.example.com
ORIGIN=https://gym.example.com
CF_CONNECTING_IP='$http_cf_connecting_ip'
PASSWORD_LOGIN=1
ALLOW_GUEST=1
ADMIN_USERNAME=gymonadmin
ADMIN_PASSWORD=replace-with-a-strong-12plus-char-passphrase
```

3. Apply changes: `docker compose up -d` (note: `docker compose restart` does not reload `.env`).
4. Do **not** put Cloudflare Access in front of `/api/` (GymOn handles its own authentication and mobile bearer tokens).
5. Open `https://gym.example.com/` and `https://gym.example.com/admin`.

### Option 2: Tailscale Serve (Free Tier)

Private HTTPS across your own phone and laptop with **no public domain** and **no internet exposure**:

1. Enable **MagicDNS** and **HTTPS Certificates** in your Tailscale DNS settings.
2. Run on the host running GymOn:

```bash
tailscale serve --bg http://127.0.0.1:8080
tailscale serve status
```

3. Copy the assigned `https://<host>.tailXXXX.ts.net` address into `.env`:

```dotenv
WEB_PORT=127.0.0.1:8080
RP_ID=<host>.tailXXXX.ts.net
ORIGIN=https://<host>.tailXXXX.ts.net
```

4. Run `docker compose up -d` and open `https://<host>.tailXXXX.ts.net/admin` and `https://<host>.tailXXXX.ts.net/`.

### Option 3: Free VPS with Caddy or Nginx (Let's Encrypt)

On an always-free VM (such as **Oracle Cloud Always Free** ARM/AMD instances) with ports 80 and 443 open:

1. Run GymOn bound to loopback (`WEB_PORT=127.0.0.1:8080`).
2. Install Caddy and configure `/etc/caddy/Caddyfile` for automatic free Let's Encrypt TLS:

```caddy
gym.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

3. Set `.env` with `RP_ID=gym.example.com` and `ORIGIN=https://gym.example.com`, then run `docker compose up -d`.
4. If using Nginx in front of GymOn instead of Caddy, set `client_max_body_size 112m;` and `proxy_read_timeout 300s;` (and do **not** add duplicate `Access-Control-Allow-*` headers, since the API emits them itself). See [`docs/SELF_HOSTING.md`](SELF_HOSTING.md) for full proxy examples.

### Option 4: Free Container Platforms (Render / Fly.io)

You can deploy the API + web service on container platforms that offer free tiers or free allowances, provided you attach a persistent volume for `DATA_DIR`:

- **Required environment variables**:
  - `PORT=3000` (or platform-assigned port)
  - `DATA_DIR=/data` (mounted to persistent storage so `db.json`, `admin.json`, `secret`, and `state-*.json` survive restarts)
  - `RP_ID=<your-app-hostname>` (bare hostname, no `https://`)
  - `ORIGIN=https://<your-app-hostname>` (full HTTPS origin, no trailing slash)
  - `PASSWORD_LOGIN=1`
  - `TRUST_PROXY=1`
  - `ADMIN_USERNAME` and `ADMIN_PASSWORD` (for zero-touch admin setup)
- Keep in mind free-tier cold starts/sleep limits and persistent disk availability can change by provider.

---

## 6. Complete Free `.env` Configuration Reference

| Variable | Default | Purpose in Free Setup |
|---|---|---|
| `PORT` | `3000` | Port the Node API server listens on |
| `WEB_PORT` | `8080` | Host port mapped to the Docker `web` Nginx container |
| `DATA_DIR` | `/data` (Docker) / set `./data` for Direct Node | Directory storing `db.json`, `admin.json`, `secret`, `coach.json`, `state-*.json`, `uploads/` |
| `RP_ID` | `localhost` | Bare hostname bound to WebAuthn passkeys (e.g. `gym.example.com`) |
| `ORIGIN` | `http://localhost:8080` | Exact browser origin without trailing slash (e.g. `https://gym.example.com`) |
| `RP_NAME` | `GymOn` | Display name shown in passkey prompts |
| `PASSWORD_LOGIN` | `1` (on by default) | Enables name/email + password signup and login alongside passkeys (`0` disables) |
| `ALLOW_GUEST` | `1` (on by default) | Shows "Continue without account" guest mode (`0` requires an account) |
| `INVITE_ONLY` | *(off)* | Set `1` to require an admin-generated invite code for new signups |
| `ADMIN_USERNAME` | *(unset)* | Optional zero-touch standalone admin username (2–40 chars) for `/admin` |
| `ADMIN_PASSWORD` | *(unset)* | Optional zero-touch standalone admin password (>= 10 chars, non-common) for `/admin` |
| `COACH_DISABLED` | *(unset)* | Built-in Free AI Coach is enabled by default; set `1` only to force-disable it |
| `TRUST_PROXY` | `1` in Compose | Reads client IP from proxy headers (`X-Forwarded-For` / `CF-Connecting-IP`) |
| `SESSION_DAYS` | `90` | Cookie & mobile token lifetime in days |

---

## 7. Backups & Verification

### Backup `DATA_DIR`

Everything your instance owns lives in `DATA_DIR` (`./data`):

```bash
tar czf gymon-backup-$(date +%F).tar.gz data/
```

To exclude custom uploaded exercise photos/videos (`data/uploads/`) for a smaller archive:

```bash
tar czf gymon-backup-$(date +%F).tar.gz --exclude=data/uploads data/
```

Restore by unpacking `data/` back into the project directory while the server is stopped. Always preserve `data/secret` together with `data/db.json` and `data/admin.json`.

### Reproducible Health & Readiness Verification

Run these checks against your running instance (replace `http://localhost:8080` with `http://localhost:5173` for Vite dev or `https://<your-domain>` in production):

```bash
# 1. API health
curl -sf http://localhost:8080/api/health
# Expected: {"ok":true,...}

# 2. Public config (verifies password_login and allow_guest; authenticated sessions also receive the coach block)
curl -sf http://localhost:8080/api/config
# Unauthenticated expected JSON: {"invite_only":false,"allow_guest":true,"signed_in":false,"password_login":true,...}
# Authenticated sessions (cookie/bearer) also receive "coach":{"enabled":true,"provider":"builtin",...};
# or inspect Coach readiness directly via GET /api/admin/coach when signed in to /admin.

# 3. Standalone Admin Portal status
curl -sf http://localhost:8080/api/admin/auth/status
# Expected JSON with "configured":true/false and "methods":{"passkey":...,"password":true}

# 4. Admin Portal HTML reachable
curl -sfI http://localhost:8080/admin
# Expected: HTTP 200 OK
```

### Automated End-to-End & Documentation Verification

From the repository root (after building `frontend` with `cd frontend && npm run build`), run the zero-dependency end-to-end verification script. It spawns `api/server.js` against a fresh temporary `DATA_DIR` with zero paid services, exercises admin setup/login, session isolation, user registration/login, mobile cookie-less password registration/login + bearer auth, Gmail + phone contact saving, free trial & free plan activation/cancellation, Built-in AI Coach plan + ask jobs, `frontend/dist` static + `/admin` serving, and documentation completeness:

```bash
node scripts/ci/verify-e2e.mjs
```

---

## 8. Troubleshooting

- **Cannot sign in to `/admin` with a User Panel account**: By design, `/admin` uses standalone credentials stored in `DATA_DIR/admin.json`. Create your admin account on first visit to `/admin` or set `ADMIN_USERNAME` and `ADMIN_PASSWORD` in `.env` and recreate the API process/container.
- **"cross-origin request refused" (`origin-mismatch`)**: Ensure `ORIGIN` in `.env` matches the exact URL in your browser's address bar (scheme + host + port, no trailing slash), and `RP_ID` is the bare hostname without scheme or port. With Docker, run `docker compose up -d` (not `restart`) to reload `.env`.
- **Passkey prompt does not appear on LAN IP (`http://192.168.x.x`)**: Browsers allow WebAuthn passkeys only on `https://` or `http://localhost`. Use password sign-in (`PASSWORD_LOGIN=1`, on by default), or expose GymOn over HTTPS using Cloudflare Tunnel, Tailscale Serve, or Caddy.
- **Direct Node run fails to write `/data`**: Set `DATA_DIR=./data` before starting `node api/server.js`.
- **More guides**: See [`docs/SELF_HOSTING.md`](SELF_HOSTING.md) for reverse-proxy/subpath/OIDC/media details, [`docs/AI_COACH.md`](AI_COACH.md) for connecting optional external LLMs, and [`docs/README.md`](README.md) for the full documentation index.
