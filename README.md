# Horizon (famOS)

A family dashboard for a wall-mounted touchscreen, and for everyone's phone. It is self-hosted: one Go server, one SQLite file.

| Page | What it does |
|---|---|
| **Home** | Clock, weather, today and this week, chore progress, cash, countdowns, timers, and an optional AI summary |
| **Calendar** | A family calendar kept in Horizon, plus your Google, Outlook, CalDAV and link (ICS) calendars. Horizon and CalDAV events can be added, repeated, edited and deleted, one repeat at a time or all of them |
| **Chores** | A board per kid, for every day, chosen weekdays, weekly or once. Checking off a chore can pay a reward, and unchecking takes it back until it is spent |
| **Tasks** | Each adult's to-do list, kept in Horizon or in [Vikunja](https://vikunja.io) |
| **Cash** | Balances, weekly earnings, savings goals, and a reward store where kids ask and adults approve |
| **Notes** | Typed or drawn notes, private to each person unless they share one with the family |
| **Countdowns** | Birthdays, holidays and your own dates |
| **Cameras** | Live view from [Frigate](https://frigate.video) |
| **Smart** | Lights and devices on a floor plan ([setup](docs/smart.md)) |
| **Music** | Music Assistant players ([setup](docs/music-assistant.md)) |
| **Homelab** | Status of the integrations |

## Quick Start (Docker)

```bash
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000).

Everything is configurable from the **Settings** page in the app — no env vars required to get started.

## Quick Start (Local Dev)

Prerequisites: Go 1.25+, Node 22+

**1. Start the API server:**

```bash
cd server
go build -o sandershome ./cmd/sandershome/
DATABASE_PATH=../data/sandershome.db \
  PORT=8080 \
  SESSION_SECRET=dev-secret \
  FRONTEND_URL=http://localhost:5173 \
  AI_PROVIDER=ollama \
  OLLAMA_URL=http://localhost:11434 \
  OLLAMA_MODEL=llama3.1 \
  ./sandershome
```

**2. Start the frontend dev server (separate terminal):**

```bash
cd web
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The Vite dev server proxies `/api` and `/ws` to the Go backend on port 8080.

## Configuration

Most settings are managed in-app via **Settings**:

| Setting | Where to configure |
|---|---|
| Weather location | Settings > Integrations > Weather: search for your town |
| Frigate camera URL + credentials, or the secret it shares with a sign-in proxy (`proxy.auth_secret`) | Settings > Integrations > Frigate |
| Clock, units, first day of the week, currency symbol, timezone, Christmas scene | Settings > Display |
| Calendars | Settings > Calendars |
| AI briefing provider (Ollama) | Settings > Integrations > AI |
| Family members | Settings > Family Members |
| Vikunja (optional) | Settings > Integrations. Open chores and tasks move there when you connect it |
| Screensaver photos (Immich) | Settings > Integrations > Photos. Anyone at the screen can report a photo, and an adult reviews it there to ignore it or take it out of the album in Immich. The photo stays in the Immich library; removing it needs the albumAsset.delete permission on the album's API key |
| Music, smart home | Settings > Integrations |
| MQTT broker (motion alerts) | Settings > Integrations > MQTT |
| SSO / OpenID Connect | Settings > SSO |

### Environment Variables

These can also be set as env vars (useful for Docker). In-app settings override env vars.

| Variable | Default | Description |
|---|---|---|
| `DATABASE_PATH` | `./data/sandershome.db` | Path to SQLite database |
| `PORT` | `8080` | API server port |
| `SESSION_SECRET` | made by the server | Signs session cookies. Without one, the server makes a random one on first start and keeps it in `session-secret` beside the database. Changing it signs everyone out |
| `TRUSTED_PROXIES` | this machine and `172.16.0.0/12` | Addresses or networks, separated by commas, whose `X-Forwarded-For` is believed when counting failed sign-ins. Set it if your reverse proxy runs on another machine |
| `BACKUP_DAYS` | `7` | How many daily database copies to keep. `0` turns them off |
| `STATIC_DIR` | | Folder with the built frontend, when the server should serve it |
| `OAUTH_PROVIDER` | | Env-var OIDC provider type (`authentik` or `generic_oidc`) |
| `OAUTH_CLIENT_ID` | | OIDC client ID (with `OAUTH_PROVIDER`) |
| `OAUTH_CLIENT_SECRET` | | OIDC client secret |
| `OAUTH_ISSUER_URL` | | OIDC issuer URL |
| `OAUTH_SCOPES` | `openid,profile,email` | Comma-separated OIDC scopes |
| `OAUTH_AUTO_REGISTER` | `false` | Create a **parent** account for anyone the sign-in service lets through |
| `OAUTH_ALLOW_LOCAL_LOGIN` | `true` | Show username/password on the login page |
| `FRONTEND_URL` | `http://localhost:5173` | The address you type in the browser. Needed when a reverse proxy changes the host name: changes from an address that Horizon does not know are refused |
| `AI_PROVIDER` | `ollama` | AI provider (`ollama`) |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `llama3.1` | Ollama model name |
| `LOCATION_LAT` | `0` | Default latitude |
| `LOCATION_LON` | `0` | Default longitude |
| `TZ` | `UTC` | Timezone (IANA name like `America/New_York`). The first account sets it from the browser, and Settings > Display changes it at any time; both win over this |

Frigate and MQTT are set only under **Settings > Integrations**, and Cameras stays out of the menu until Frigate has an address. If an older setup used `FRIGATE_URL` or `MQTT_*` variables, the first start after updating copies them into the settings that are still empty. After that they are ignored and can be deleted.

## People and kiosks

| Role | Can do |
|---|---|
| **admin** | Everything. Only an admin can add, change or remove another admin, set up single sign-on, or make exceptions for one person |
| **parent** | Run chores, tasks, cash and the calendar, approve rewards, manage kids and other parents, and change settings |
| **kid** | See the family pages, check off chores, set savings goals, and ask for rewards or take a request back |
| **kiosk** | A shared wall screen: view pages, check off chores and switch smart home devices, but not approve rewards. After a few minutes without a touch it goes back to today on Home |

An admin can make exceptions for one person, such as letting a kid see the cameras or a parent use the Smart page, under **Settings > Family > Edit**. That is also where an admin makes another adult an admin. Removing someone also deletes their private notes; shared ones stay. To set up a wall screen, open `/kiosk/setup` on it and scan the code with a signed-in phone. Browsers stay silent until someone touches the page, so start a wall screen's Chromium with `--autoplay-policy=no-user-gesture-required` if timers should ring after it restarts by itself.

## Checks

```bash
cd server && go vet ./... && go test ./...
cd web && npm run lint && npm test && npm run build

# Clicks through the real app and checks accessibility. Needs the build above and Go.
cd web && npx playwright install chromium webkit && npm run test:browser
```

Pull requests run the same checks, and an image is published only after they pass.

## Project Structure

```
server/          Go backend (chi router, SQLite, WebSocket)
  cmd/sandershome/   Entrypoint
  internal/          Business logic (api, service, caldav, frigate, ai)
web/             React frontend (Vite, TypeScript, Tailwind)
  src/components/    UI components
  src/pages/         Route pages
data/            SQLite database (created on first run)
docker-compose.yml
```

## Production (Docker Compose)

```bash
docker compose up -d --build
```

The web container serves the built frontend on port 3000 via nginx, which proxies API requests to the Go backend on port 8080. Data persists in the `./data` volume.

A single-container image is also published to GitHub's registry from the root `Dockerfile`. It serves the frontend and API together on port 8080, runs on Intel/AMD and ARM (a Raspberry Pi 4 or 5), keeps its data in `/data`, and reports its health at `/healthz`.

The containers run as root unless you choose a user: add `user: "1000:1000"` to the `api` service, and make sure that user can write to the `data` folder.

### Backups

Horizon copies its database to `data/backups/daily-<date>.db` once a day and keeps the last 7. These copies are on the same disk, so also copy them somewhere else now and then. To make one yourself:

```bash
docker compose exec api ./sandershome backup
```

This writes a complete copy of the database to `data/backups/`, also while Horizon is running. Don't copy the database file itself while it runs: recent changes live in a second file next to it. Uploaded photos are in `data/uploads`; copy that folder too. A photo that nothing shows any more moves to `data/uploads/removed` and is deleted 30 days later. Photos can take 5 GB in all, and one person can add 200 MB a day.

To restore, stop Horizon, put the copy in place of the database file, delete any `-wal` and `-shm` files next to it, and start again. When a new version has to update the database, it first saves a copy next to it named `<database>.before-v<number>`.

## Security notes

- Horizon is made for a home network. To reach it from outside, put it behind HTTPS or a VPN.
- New passwords need 8 characters, or 4 for kids. They are stored hashed. The keys for other services (Vikunja, Frigate, calendars, and so on) are stored readable in the database, because Horizon has to use them, so treat the `data` folder and its backups as secret. The app never sends those keys to a browser.
- Wrong passwords are limited per address and per account. A new password signs out that person's other devices.
