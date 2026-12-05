# Self-hosting Hforge

Hforge is two small containers (a web server and an API) plus a folder of your data.
This guide takes you from "just cloned it" to "using it from my phone over the internet".

## 1. Run it locally (5 minutes)

Requirements: [Docker](https://docs.docker.com/get-docker/) with the Compose plugin.

```bash
git clone https://github.com/h5uarez/hforge hforge
cd hforge
cp .env.example .env
# Set EXERCISE_MEDIA_SOURCE to the flat Hevy media directory, or a legacy directory with images/ and videos/.
docker compose up -d --build
```

- First start copies exercise JPG/PNG/GIF/MP4 files once into `media/img`, `media/gif`, and `media/video`.
- Open **http://localhost:8080** and create a profile with a passkey.
- The default Compose file builds from source; no local Node setup is needed.

Check it's healthy:

```bash
docker compose ps
curl http://localhost:8080/api/health      # {"ok":true,...}
```

Logs: `docker compose logs -f`. Stop: `docker compose down`.

## 2. Configure the instance

`.env.example` is the complete safe operator contract. Set the required media source before the
first start; the remaining values have source-backed defaults.

| Variable | Purpose | Default |
|---|---|---|
| `EXERCISE_MEDIA_SOURCE` | Required local flat Hevy media directory, or legacy directory containing `images/` and `videos/` | *(set this)* |
| `RP_ID` | Hostname bound to passkeys | `localhost` |
| `ORIGIN` | Full browser-facing URL | `http://localhost:8080` |
| `WEB_PORT` | Host port for the web UI | `8080` |
| `RP_NAME` | Name shown in passkey prompts | `Hforge` |
| `ADMIN_UIDS` | Optional comma-separated admin user IDs | *(none)* |
| `INVITE_ONLY` | Optional invite-code requirement for new profiles | *(off)* |
| `IMAGE_TAG` | Optional image tag when using `docker-compose.prod.yml` | `latest` |
| `SESSION_DAYS` | Optional lifetime for newly minted sessions | `90` |

The default Compose file builds from source. `IMAGE_TAG` applies only to the production Compose
file; generated notification credentials are created and stored with the instance data rather
than copied into `.env`.

## 3. Understand the passkey requirement (important)

Hforge signs you in with **passkeys** (WebAuthn). Browsers enforce two rules:

1. Passkeys are bound to an exact **hostname** (`RP_ID`).
2. They only work over **HTTPS** — with one exception: `http://localhost`.

So `http://localhost:8080` works on the machine running Docker, but **another device (your
phone) cannot use `http://<your-LAN-ip>:8080`** — that's neither localhost nor HTTPS, so the
passkey prompt won't appear. To use Hforge from your phone you need a real HTTPS hostname.

(You can still open it over LAN in **guest mode**, which stores data only in that browser.)

## 4. Expose it over HTTPS on your own domain

Put Hforge behind something that terminates TLS for a hostname you control, then point it at
the `web` container. Pick whichever you already run:

### Option A — Cloudflare Tunnel (no open ports)

1. Create a tunnel and route `gym.example.com` → `http://<docker-host>:8080`.
2. Cloudflare gives you HTTPS automatically.

### Option B — Caddy (automatic Let's Encrypt)

```caddy
gym.example.com {
    reverse_proxy localhost:8080
}
```

### Option C — Traefik / nginx / Nginx Proxy Manager

Route `gym.example.com` (HTTPS) → `web:80` (or `<docker-host>:8080`). Any reverse proxy works —
Hforge only needs the browser to reach it over `https://gym.example.com`.

Then set your domain in `.env` and restart:

```bash
# .env
RP_ID=gym.example.com
ORIGIN=https://gym.example.com
WEB_PORT=8080
RP_NAME=Hforge
```

```bash
docker compose up -d
```

Visit `https://gym.example.com`, create your profile, and add it to your home screen
(iOS: Share → Add to Home Screen · Android: ⋮ → Add to Home screen).

> Changing `RP_ID` later invalidates existing passkeys (they were bound to the old hostname).
> Pick your domain before people register.

## 5. Multiple users

Anyone who can reach the URL can create their own profile — each gets isolated data. That's the
default: open signup, no admin.

If you'd rather control who gets in, two optional settings in `.env` turn that around:

```bash
ADMIN_UIDS=youruserid      # comma-separated; these users get the admin dashboard
INVITE_ONLY=1              # new profiles need an invite code
```

Register your own passkey profile first, then find your id in `./data/db.json` under `users[].id`
and put it in `ADMIN_UIDS`. You'll get an **Admin dashboard** link in Settings: who's training
right now, each user's workout history and body weight, the ability to disable an account (signed
out and locked out everywhere until you re-enable it), and — with `INVITE_ONLY=1` — generating and
revoking invite codes. Existing accounts keep working when you switch invite-only on. Admin access
is gated by your passkey and enforced server-side, so it needs no separate login.

Prefer to keep the whole thing off the open internet? A VPN or an auth proxy (Authelia, Cloudflare
Access…) in front still works, and composes with the above.

## 6. Backups

Everything is in `./data`:

```bash
tar czf hforge-backup-$(date +%F).tar.gz data/
```

That archive contains all profiles, passkeys and workout history. Restore by unpacking it back
into the project folder. (Individual users can also export their own data as JSON from Settings.)
For scheduled daily/weekly/monthly backups with pruning, see [docs/BACKUPS.md](BACKUPS.md).

## 7. Notifications

Hforge can push three kinds of alert to your phone/desktop, even when the app isn't open:
rest-timer-over, and a reminder on days you have a workout planned but haven't logged one yet.
While an active workout is open, Hforge also shows one inactivity reminder after 15 minutes without
a record edit; on the Capacitor mobile build that reminder is a one-shot native local notification.
On the browser/PWA path, the reminder is also scheduled durably by the API, so it can arrive after
the browser is hidden or closed. The API stores only the user/session id, deadline, locale and sent
marker; workout contents remain local-only. The browser foreground path owns the event while visible,
and a closed or hidden browser receives one Web Push notification instead.
Web Push requires a signed-in passkey profile, an active browser subscription enabled in **Settings →
Notifications**, and HTTPS (or `localhost` for local development). Guests remain foreground-only.
The service worker must be allowed to register; some browsers additionally require installing the
site as a PWA before background delivery is available.

No setup needed server-side, and nothing to configure per timezone: VAPID keys are generated on
first run and saved to `./data/vapid.json`, and each user's browser reports its own timezone
automatically when they turn the reminder on — it fires at their local time, and follows them if
they travel, regardless of what timezone the server itself runs in.

**Keep screen awake** (Settings → *During a workout*) has the same transport requirement: the
Wake Lock API is only available over HTTPS or on `http://localhost`, so on a plain-LAN-IP
instance the switch shows as unsupported. Nothing to configure server-side either way, and iOS
refuses the lock while the phone is in Low Power Mode.

## 8. Updating

Running the default source-built Compose file:

```bash
git pull                    # picks up compose/config changes
docker compose up -d --build
```

Using the production image Compose file:

```bash
git pull
docker compose -f docker-compose.prod.yml up -d
```

The app shell is versioned (`?v=N`) so clients pick up changes on next load. Your `./data` and the
downloaded media are untouched.

## Troubleshooting

| Symptom | Fix |
|---|---|
| No passkey prompt on my phone | You're on `http://` or an IP, not HTTPS. Set up a domain (section 3). |
| "verification failed" on login | `RP_ID`/`ORIGIN` don't match the URL in the address bar. Make them exact, restart. |
| Media didn't download | `docker compose logs media`. Re-run `docker compose up -d`, or run `./scripts/fetch-media.sh`. |
| Port 8080 already used | Set `WEB_PORT=9090` in `.env` (and update `ORIGIN` for local testing). |
| No "Notifications" option in Settings | Requires a signed-in profile and HTTPS (or `localhost`) — guest mode and plain HTTP over LAN can't subscribe. |
| Day reminder fires at the wrong time | Toggle it off and on in Settings so it re-detects your browser's timezone (also happens automatically on every app load — see section 6). |
| Want to reset a stuck login | Delete the cookie in your browser; sessions are just signed cookies. |
| Production image pull fails with "denied" / "unauthorized" | Use the default source-built Compose file instead (`docker compose up -d --build`). |

## Google Drive (optional)

Set `GOOGLE_DRIVE_CLIENT_ID` to your public web OAuth client ID and authorize the HTTPS origin of your installation in Google Cloud. Enable the Drive API. Signed-in users can connect their Google account in Settings and turn on weekly exchange. The Azure production configuration includes its registered public client ID.

For persistent Google Drive linking, configure the matching OAuth web client secret as `GOOGLE_DRIVE_CLIENT_SECRET` in the API server's private environment. Recreate the API container and reconnect once. Existing folder and plan IDs are retained.
