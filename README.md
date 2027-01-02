# Horizon (famOS)

A self-hosted family dashboard for a wall-mounted touchscreen and for everyone's phone.

![Home on a wall screen, with today's events, the week, chores and cash](docs/screenshot.png)

| Page | What it does |
|---|---|
| **Home** | Your own photo of the house (**Settings > Family**, or the one from Smart), with the clock, weather, today and this week, chore progress, cash, countdowns, timers, and an optional AI summary |
| **Calendar** | A family calendar kept in Horizon, plus your Google, Outlook, CalDAV and link (ICS) calendars. Horizon and CalDAV events can be added, repeated, edited and deleted, one repeat at a time or all of them |
| **Chores** | A board per kid, for every day, chosen weekdays, weekly or once. Checking off a chore can pay a reward, and unchecking takes it back until it is spent |
| **Tasks** | The adults' side of Chores: a board per adult with the last seven days, kept in Horizon or in [Vikunja](https://vikunja.io) |
| **Cash** | Balances, weekly earnings, savings goals, and a reward store where kids ask and adults approve |
| **Notes** | Typed or drawn notes, private to each person unless they share one with the family |
| **Countdowns** | Birthdays, holidays and your own dates |
| **Cameras** | Live view from [Frigate](https://frigate.video), one large or all equal, with recent events |
| **Smart** | Lights and devices in photos of your rooms and on a floor plan, opened from the house on Home ([setup](docs/smart.md)) |
| **Flights** | Aircraft around home, where they are going and where to look ([setup](docs/smart.md#flights)) |
| **Music** | Music Assistant players ([setup](docs/music-assistant.md)) |
| **Homelab** | Status of the integrations |

## Install

One container serves everything on port 8080 and keeps its data in `/data`. This works in Portainer too:

```yaml
services:
  horizon:
    image: ghcr.io/dodgerbluee/famos:latest
    restart: unless-stopped
    ports:
      - "8080:8080"
    volumes:
      - horizon:/data
    environment:
      TZ: America/New_York
      # The address you type in the browser.
      FRONTEND_URL: http://192.0.2.10:8080

volumes:
  horizon:
```

The image runs on Intel/AMD and ARM (a Raspberry Pi 4 or 5) and reports its health at `/healthz`. It starts as root only to give its own files in the data folder to its own user (10001), then runs without root. Anything else you keep in that folder stays as it is. With `user: "1000:1000"` it runs as that user from the start, who must then be able to write to the folder. For a folder that another user owns, stop Horizon and run this once first:

```sh
docker compose run --rm --user root --entrypoint sh horizon -c 'mkdir -p /data/backups && chown -hR 1000:1000 /data'
```

Where the container may not change owners or users, as with `cap_drop: ALL`, Horizon keeps running as root and logs a warning. To drop root there too, add `cap_add: [CHOWN, DAC_OVERRIDE, SETGID, SETUID]`.

## First run

1. Open the address and create the family with your own account. You are its admin.
2. Add people under **Settings > People**, or send them an invite link.
3. Open `/kiosk/setup` on a wall screen and scan its code with your phone.
4. Connect calendars under **Settings > Calendars** and other services under **Settings > Integrations**. All of them are optional.

### Where things are

| Page | What is there |
|---|---|
| **Settings > Family** | Family name, screensaver, clock, units, first day of the week, currency symbol, timezone |
| **Settings > Cash**, **Friends and family**, **Kiosks**, **Calendars** | Each part of the app |
| **Settings > People** | Family members, what they can do, invites |
| **Settings > Integrations** | Weather, Frigate, MQTT, Vikunja, Gatus, Overseerr, Immich, Music Assistant, AI, and Home Assistant for an admin. Test, change or disconnect each one. If your Gatus has a sign-in, add `metrics: true` to its config |
| **Settings > Appearance** | Light, dark, or as the device does. A wall screen starts dark |
| **Settings > Account**, **Your data** | Profile, password, single sign-on, other devices; download or delete what is yours |
| **Admin** | Users, sign-in providers, server logs, background jobs |

The account menu shows the version, which links to the releases.

### Environment Variables

These can also be set as env vars (useful for Docker). In-app settings override env vars.

| Variable | Default | Description |
|---|---|---|
| `DATABASE_PATH` | `./data/famos.db` | Path to SQLite database (`/data/famos.db` in the image). One that is called `sandershome.db`, as in earlier versions, keeps that name and is found by itself |
| `PORT` | `8080` | API server port |
| `SESSION_SECRET` | made by the server | Signs session cookies. Without one, the server makes a random one on first start and keeps it in `session-secret` beside the database. Changing it signs everyone out |
| `TRUSTED_PROXIES` | this machine and `172.16.0.0/12` | Addresses or networks, separated by commas, whose `X-Forwarded-For` is believed when counting failed sign-ins. Set it if your reverse proxy runs on another machine |
| `BACKUP_DAYS` | `7` | How many daily database copies to keep. `0` turns them off |
| `STATIC_DIR` | | Folder with the built frontend, when the server should serve it |
| `OAUTH_PROVIDER` | | Env-var OIDC provider type (`authentik` or `generic_oidc`) |
| `OAUTH_CLIENT_ID` | | OIDC client ID (with `OAUTH_PROVIDER`) |
| `OAUTH_CLIENT_SECRET` | | OIDC client secret |
| `OAUTH_ISSUER_URL` | | OIDC issuer URL |
| `OAUTH_SCOPES` | `openid,profile,email` | Comma-separated OIDC scopes. `openid` is always sent |
| `OAUTH_AUTO_REGISTER` | `false` | Create a **parent** account for anyone the sign-in service lets through |
| `OAUTH_ALLOW_LOCAL_LOGIN` | `true` | `false` puts "Use a password" behind single sign-on on the login page. Passwords keep working for everyone who has one, so nobody is locked out when single sign-on is down |
| `FRONTEND_URL` | `http://localhost:5173` | The address you type in the browser. Needed when a reverse proxy changes the host name: changes from an address that Horizon does not know are refused |
| `AI_PROVIDER` | `ollama` | AI provider (`ollama`) |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server URL |
| `OLLAMA_MODEL` | `llama3.1` | Ollama model name |
| `LOCATION_LAT` | `0` | Default latitude |
| `LOCATION_LON` | `0` | Default longitude |
| `TZ` | `UTC` | Timezone (IANA name like `America/New_York`). The first account sets it from the browser, and Settings > Family changes it at any time; both win over this |

The `OAUTH_*`, AI and location variables are kept for installs that already use them. In a new one, set these in the app: single sign-on under **Admin > Sign-in**, AI and weather under **Integrations**. `OAUTH_ALLOW_LOCAL_LOGIN` is the one choice without a setting in the app. A `PORT` that is not a port number stops the start; other values that cannot be read are named in the log and their default is used.

Frigate and MQTT are set only under **Settings > Integrations**, and Cameras stays out of the menu until Frigate has an address. If an older setup used `FRIGATE_URL` or `MQTT_*` variables, the first start after updating copies them into the settings that are still empty. After that they are ignored and can be deleted.

## People and kiosks

| Role | Can do |
|---|---|
| **admin** | Everything. Only an admin can add, change or remove another admin, set up single sign-on, or make exceptions for one person |
| **parent** | Run chores, tasks, cash and the calendar, approve rewards, manage kids and other parents, and change settings |
| **kid** | See the family pages, check off chores, set savings goals, and ask for rewards or take a request back |
| **kiosk** | A shared wall screen: view pages, check off chores and switch smart home devices, but not approve rewards. After a few minutes without a touch it goes back to today on Home |

An admin can make exceptions for one person, such as letting a kid see the cameras or a parent use the Smart page, under **Settings > People > Permissions**. **Admin > Users** is where an admin makes another adult an admin, sets a new password for someone, disconnects a single sign-on provider of theirs, or stops an account signing in. Disconnecting needs the person to have a password, and signs them out everywhere; wall screens stay signed in, and invites they made keep working. Removing someone also deletes their private notes; shared ones stay. To set up a wall screen, open `/kiosk/setup` on it and scan the code with a signed-in phone. Browsers stay silent until someone touches the page, so start a wall screen's Chromium with `--autoplay-policy=no-user-gesture-required` if timers should ring after it restarts by itself.

There can be several single sign-on providers, and each person can connect any of them under **Settings > Account**. A connection belongs to the address of its provider: with a new address everyone connects again with their password. Removing a provider deletes everyone's connection to it, and adding it again connects nobody. Accounts, passwords and open sessions stay. To pause one, turn it off instead. A provider set with the `OAUTH_` variables works beside those in Admin, and its connections are kept while the variables are gone.

### Lost password, or none yet

An admin sets a new one under **Admin > Users**. Someone who only uses single sign-on has no password. They need one to change their username, email or password, to connect or disconnect single sign-on, or to delete their account, and an admin sets the first one for them in the same place. An admin who has none asks another admin.

Setting someone else's password, adding, making or inviting an admin, and adding a sign-in provider, turning one on or changing where it leads, asks for your own current password first. So a phone that was left signed in cannot be used to make a lasting way in, and whoever has no password cannot do these until they get one.

If the only admin forgot theirs or never had one, run this on the server. The username is under **Settings > Account**. It prints a new password and signs them out everywhere:

```bash
docker compose exec horizon ./famos reset-password <username>
```

## Backup and upgrade

Horizon copies its database to `data/backups/daily-<date>.db` once a day and keeps the last 7. These copies are on the same disk, so also copy them somewhere else now and then. To make one yourself:

```bash
docker compose exec horizon ./famos backup
```

This writes a complete copy of the database to `data/backups/`, also while Horizon is running. Don't copy the database file itself while it runs: recent changes live in a second file next to it. Uploaded photos are in `data/uploads`; copy that folder too. A photo that nothing shows any more moves to `data/uploads/removed` and is deleted 30 days later. Photos can take 5 GB in all, and one person can add 200 MB a day.

To restore, stop Horizon, put the copy in place of the database file, delete any `-wal` and `-shm` files next to it, and start again. When a new version has to update the database, it first saves a copy next to it named `<database>.before-v<number>`, and checks that the copy is complete. If it cannot make one, for example because the disk is full, it stops and changes nothing: make room and start again. An earlier copy is never replaced; the next one gets the date in its name. Delete them yourself once the new version works for you. The update that encrypts saved keys then makes a second copy to clear old keys out of the database file. If there is no room for that, or it is cut short, Horizon starts anyway, writes a warning to the log and tries again at a later start.

Back up `encryption-key`, next to the database, with it. Passwords and keys for other services, and the addresses of calendars, are encrypted with it, so a database without its key works but asks for those again.

To upgrade, pull the new image and start it: `docker compose pull && docker compose up -d`. Versions cannot go back over a database that a newer one updated; put the `.before-v<number>` copy in place first.

## Security

- Horizon is made for a home network. To reach it from outside, put it behind HTTPS or a VPN.
- New passwords need 10 characters, or 4 for kids. They are stored hashed with Argon2id. Older passwords keep working and are rehashed at the next sign-in.
- Keys for other services and calendar addresses are encrypted in the database and are never sent to a browser. Copies from before this version still hold them readable, so treat old backups as secret.
- Wrong passwords are limited per address and per account, for 15 minutes. A browser or address that signed in to the account before is not held up by guesses from elsewhere. If someone keeps an account locked for every new browser, restart Horizon, which clears the counts, and sign in at once; if the password is lost too, use `reset-password` first. A new password signs out that person's other devices.

## Development

Prerequisites: Go 1.26+, Node 24+

**1. Start the API server:**

```bash
cd server
go build -o famos ./cmd/famos/
DATABASE_PATH=../data/famos.db \
  PORT=8080 \
  SESSION_SECRET=dev-secret \
  FRONTEND_URL=http://localhost:5173 \
  AI_PROVIDER=ollama \
  OLLAMA_URL=http://localhost:11434 \
  OLLAMA_MODEL=llama3.1 \
  ./famos
```

**2. Start the frontend dev server (separate terminal):**

```bash
cd web
npm install
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The Vite dev server proxies `/api` and `/ws` to the Go backend on port 8080.

To run it in containers from source instead: `docker compose up --build`, then open [http://localhost:3000](http://localhost:3000). `VERSION` is the build argument that names the version; without it the app says `dev`.

### Checks

```bash
cd server && go vet ./... && go test ./...
cd web && npm run lint && npm test && npm run build

# Clicks through the real app and checks accessibility. Needs the build above and Go.
cd web && npx playwright install chromium webkit && npm run test:browser
```

Pull requests run the same checks, and an image is published only after they pass.

### Project Structure

```
server/          Go backend (chi router, SQLite, WebSocket)
  cmd/famos/   Entrypoint
  internal/          Business logic (api, service, caldav, frigate, ai)
web/             React frontend (Vite, TypeScript, Tailwind)
  src/components/    UI components
  src/pages/         Route pages
data/            SQLite database (created on first run)
docker-compose.yml   Builds from source, as two containers
```

## Licence

Source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE): free for noncommercial use. See [NOTICE](NOTICE) for the copyright and the parts with their own licence.
