# Deploy FluffyBot on GMI Cloud

FluffyBot runs as two images:

| Image | What it is | Where it runs |
|---|---|---|
| `fluffybot` (root `Dockerfile`, target `fluffybot`) | The server, the Agentbox adapter and the Discord bridge, started by `server/fluffybot-launcher.ts` | A GMI **container instance** (CPU is enough), or any Docker host |
| `fluffybot-sandbox` (`sandbox/Dockerfile`) | A bot's computer: Ubuntu 24.04, XFCE on Xvfb, Chrome, agent-desktop, x11vnc + the outbound VNC relay (noVNC web page opt-in) | GMI **Sandbox v2** instances, one per bot, launched on demand |

```
Phone (Discord) ─► fluffybot container ─► GMI inference (api.gmi-serving.com/v1)
                     ├ server :8799 (loopback)
                     ├ adapter :8790 (loopback) ─► GMI Agentbox API ─► fluffybot-sandbox (per bot)
                     └ Discord bridge ─► discord.com (outbound only)
```

Bots' computers can run on instabox instead of GMI Agentbox, and FluffyBot itself can run on an instabox box: see
[instabox.md](instabox.md).

## Keys you need

| Key | Where to get it | Goes in |
|---|---|---|
| GMI **inference** API key | Console → Inference → API Keys | `OPENAI_COMPAT_API_KEY` — on a GMI container deployment the platform injects it as `GMI_MAAS_API_KEY` and the launcher maps it; don't set it yourself |
| GMI **compute** API key | Console → Compute → Access → API Keys | `GMI_AGENTBOX_API_KEY` |
| Discord bot token and app id | Discord developer portal (see [DISCORD.md](DISCORD.md)) | `DISCORD_BOT_TOKEN`, `DISCORD_APP_ID` |
| Your Discord user id | Discord → Developer Mode → Copy User ID | `DISCORD_OWNER_IDS` |

Each secret reaches only the process that uses it. The launcher strips the compute key and the Discord token from the
server's environment, and the inference key from the bridge's and the adapter's.

## 1. The sandbox image (once per change to `sandbox/`)

```sh
docker build -t docker.io/<you>/fluffybot-sandbox:<tag> sandbox/
docker push docker.io/<you>/fluffybot-sandbox:<tag>
```

Register it as a Sandbox **Template** on the v2 API (see [sandbox-v2-api.md](sandbox-v2-api.md);
`sandbox/gmi-template.json` holds the body — update `build.source.image`; `build.envs.VNC_PASSWORD` only if you want a fixed VNC password, `build.envs.FLUFFYBOT_NOVNC=1` to expose the debug noVNC page):

```sh
curl -X POST https://console.gmicloud.ai/api/v2/templates \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" \
  -H "Idempotency-Key: fluffybot-desktop-$(date +%Y%m%d)" \
  -H 'content-type: application/json' \
  -d @sandbox/gmi-template.json
```

The image also answers to the `dotbox-` names of its commands (`/usr/local/bin/dotbox-desktop-start`, …) and of
`/var/lib/fluffybot` and `/var/log/fluffybot`, and the server falls back to those names on a computer or snapshot made
from an older image, whose sandbox metadata `dotbox=1` it still reads.

Size comes from the Template's `resources.product` (`gmi.sandbox.medium` recommended; Chrome is slow to start on
`small`). Wait for `latest_build_status` to be `ready` (`GET /api/v2/templates?name=fluffybot-desktop`). The Template
**name** is `FLUFFYBOT_AGENTBOX_AGENT`. The live view is the per-port URL
`https://6080-{sandbox_key}.{domain}/vnc.html`, reachable by anyone holding it, so `VNC_PASSWORD` is the only lock —
set it.

## 2. The FluffyBot image

```sh
docker build --target fluffybot -t docker.io/<you>/fluffybot:<tag> .
docker push docker.io/<you>/fluffybot:<tag>
```

## 3. Run it

**On a GMI container instance:** launch a CPU container from `docker.io/<you>/fluffybot:<tag>` with a persistent volume
at `/data` and these env vars:

```sh
OPENAI_COMPAT_URL=https://api.gmi-serving.com/v1
OPENAI_COMPAT_MODEL=openai/gpt-6-astra
GMI_AGENTBOX_API_KEY=…             # compute key
GMI_AGENTBOX_API_VERSION=v2        # default; v1 is the legacy Agentbox gateway
FLUFFYBOT_AGENTBOX_AGENT=…            # template name from step 1
FLUFFYBOT_AGENTBOX_RESUME_CMD=/usr/local/bin/fluffybot-desktop-start
DISCORD_BOT_TOKEN=…
DISCORD_APP_ID=…
DISCORD_OWNER_IDS=…
FLUFFYBOT_BOT_TITLE=FluffyBot            # optional; the first-boot bot's name
```

**Signing in is a GMI key, not a URL.** The desktop app (Settings → Server → "Sign in with GMI") and the phone app
take a GMI API key and do the rest (`shared/gmi-fluffybot.ts`):

1. They list what runs in the key's GMI account (`GET /v1/agents/tasks`) and ask each running task's address whether
   it is a FluffyBot. The address changes on every redeploy; the key does not.
2. When the account has no FluffyBot, a sign-in the person started creates the deployment (`FLUFFYBOT_RELEASE`: image,
   data center, size, settings, and the key itself as the secret `GMI_AGENTBOX_API_KEY`), starts one container from
   it and waits for the server to answer. GMI bills the person's account while it runs. A silent reconnect never
   creates anything.
3. They trade the key for a standard pairing code at `POST /api/auth/gmi`.

The server accepts a key only from the GMI account that runs it: the key is the one the container was started with,
or GMI lists, for that key, a task served at the address the request came through (`server/gmi-auth.ts`). A valid
key from any other account is refused. The apps keep the key in the OS credential store (the phone: its keychain) and
re-connect by themselves when a redeploy moves the address or a session ends. Opening the address in a browser works
the same way: the /pair page (advertised as `gmiSignIn` in the environment descriptor) asks for the GMI API key
instead of a pairing code.

A new image needs a new `FLUFFYBOT_RELEASE.title` and `image` in `shared/gmi-fluffybot.ts` (a GMI deployment keeps the image
it was made with), then `node scripts/gen-shared-copies.mjs`.

The inference key arrives as `GMI_MAAS_API_KEY` (and the endpoint as `GMI_MAAS_BASE_URL`), injected by GMI into every
container task; the launcher maps them onto `OPENAI_COMPAT_API_KEY`/`OPENAI_COMPAT_URL`. Off GMI, set those two
yourself. (The task object's `maas_key_injected` flag reads `false` even when injection happened — trust the
launcher's `Inference:` log line, not the flag.)

On GMI the deploy is two v1 calls (the v2 SDK manages sandboxes, not long-running containers):

```sh
# once: the deployment (image + env)
curl -X POST https://api.gmi-serving.com/v1/agents/deployments \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" -H 'content-type: application/json' -d '{
    "title": "fluffybot", "image_url": "docker.io/<you>/fluffybot:<tag>",
    "idc": "us-central-iowa1", "instance_type": "gmi.container.intel.x4660.large",
    "runtime": "container", "deployment_type": "gmi-ce", "assign_public_ip": false,
    "env": [{"name": "DISCORD_BOT_TOKEN", "value": "…", "secret": true}, …]}'

# the running container (bills until the task is deleted); the web port gives the task its public URL
curl -X POST https://api.gmi-serving.com/v1/agents/deployments/fluffybot/tasks \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" -H 'content-type: application/json' -d '{
    "idc_name": "us-central-iowa1", "instance_type": "gmi.container.intel.x4660.large",
    "display_name": "fluffybot-1"}'

# the deployment carries the port map (PATCH it in, or include it in the create body); the public
# ct-…-web.caas-us1.gmicloud.ai URL comes from the map alone:
#   "ports": [{"container_port": 8080, "application_name": "web", "protocol": "HTTPS/1.1"}]
# Keep assign_public_ip false: an Elastic IP needs inventory this org does not have, and a task
# launch with it fails with Inventory.NotConfigured (seen 2026-11-08).

# watch it: GET /v1/agents/deployments/fluffybot/tasks, then GET /v1/agents/tasks/<task_id>/logs
```

No inbound port is needed for Discord. The web app — where you create more bots with their own instructions, watch
the screen panel and approve cards — is served by the image's own Caddy edge on **8080** (the server itself stays on
loopback; never map 8799). On GMI, map 8080 as the `web` port (the `ports` entry above; no public IP); the endpoint URL
the task gets is the app. Remote sign-in is a one-time pairing code: the launcher logs one at every boot (`pairing code
for the web app: …` in the task logs), you open `<endpoint>/pair` and type it. A code expires five minutes after it
is minted; when the boot code is gone, DM the Discord bot `pair` and it answers with a fresh one (owner-only; minted
over owner loopback trust, never through the bridge's client token). Off GMI, use Tailscale or a tunnel.

The desktop app (AppImage from `pnpm package:linux`) connects to the same server: Settings → Connect to a server
accepts the endpoint address or a full `<endpoint>/pair#code=…` link.

**On any Docker host:** `cp .env.example .env`, fill it in, then `docker compose -f compose.fluffybot.yml up -d --build`.
The web app is at <http://localhost:8080>. The compose file keeps the volumes named `dotbox_data`, `dotbox_caddy_data`
and `dotbox_caddy_config`, so an install made under that name keeps its data; one that set `COMPOSE_PROJECT_NAME`
sets `FLUFFYBOT_VOLUME_PREFIX` to the same name.

The launcher logs what it turned on, for example `Cloud computers: GMI Agentbox through the local adapter.` and
`Discord: on.`. On first boot it mints the bridge's client-scope token into `/data/.fluffybot/fluffybot/` and, on a
home with no bots, creates the FluffyBot bot (name from `FLUFFYBOT_BOT_TITLE`, model from `OPENAI_COMPAT_MODEL`, computer
**Cloud**, approvals **Ask**) — GMI containers have no exec, so this can't be a manual step. A marker file keeps a bot
the owner deleted from being recreated.

## 4. Make the bot

First boot makes it (above). To make another one by hand, open the web app, or use the CLI inside the container:

```sh
node dist-server/fluffybot.js new-bot FluffyBot --title "Your agent, with its own computer" --model openaiCompat/openai/gpt-6-astra
```

In the bot's settings, set **Computer → Cloud** and the approval mode to **Ask**. Then mention the bot on Discord.

## Each person's own FluffyBot

Nobody deploys a FluffyBot for someone else: each person's app creates theirs in their own GMI account at their first
sign-in (above), so their key pays for their container, their bots' computers and their inference, and no container
holds anyone else's data. The image must be public on its registry for their account to pull it.

A container launched by hand without `GMI_AGENTBOX_API_KEY` still works: the first key that signs in is saved on the
data disk, readable by the server alone, and the container restarts once to run on it.

Not done yet: the bots' computer Template (`FLUFFYBOT_AGENTBOX_AGENT`) must exist in the person's account.

## Updating a FluffyBot, keeping its data

GMI keeps nothing of a container once it is replaced, and a container the app creates has no data disk. So an update
is a new container that takes the old one's whole home (`/data`: chats, bots, saved keys, connected apps such as
Composio, and the agents' own sign-ins) before it starts:

1. `node scripts/fluffybot/up.mjs` sees that your FluffyBot is an older release (or was made for another Expo account) and
   offers to update it. Yes starts the new release's container beside the old one.
2. The new container, on its first boot with an empty home and `FLUFFYBOT_HANDOVER=previous` (every release sets it),
   lists your GMI account's running FluffyBots with its key and asks each one's `/fluffybot/handover`. One that runs on the
   same GMI key stops its server, adapter and bridge, then sends its home as a gzipped tar. The new one unpacks it,
   confirms, and only then starts. `FLUFFYBOT_HANDOVER_FROM=https://<old address>` names the old one instead.
   When GMI does not list the account's tasks, the new one asks again for about a minute and a half. When it cannot
   reach an older one, it waits for that one's home, and `up.mjs`, which reaches both, carries the home across
   (`relayHome`). The task logs say which of these happened (`handover:` lines).
3. The old one stays stopped and says so in its logs; `up.mjs` checks that the new one took its home and offers to
   delete the old container, which GMI bills until it is deleted. If the new one never confirms, the old one runs
   again by itself after 15 minutes; if the old one never answers, the new one starts empty after 20. When a newer one
   started without the home an older one still holds, `up.mjs` offers to delete the newer one and start this release
   again to take it.

Every route but the status takes a GMI key of the account that runs the FluffyBot: its own key (compared in constant
time), or another key for which GMI lists a task served at the address the request came through, so a person who
replaced their key can still update. Wrong tries are limited to five a minute; the archive holds every credential the
FluffyBot has. A FluffyBot from before this (`dotbox-app-4` and older) has
no handover, so moving off it starts empty once; `up.mjs` says so before it starts anything.

A box released under the name Dotbox (deployments `dotbox-app-<N>`, tasks named `dotbox`) updates the same way, and
its release numbers count on: `fluffybot-app-11` is newer than `dotbox-app-10`. The new box finds it under those
names, asks it at `/dotbox/handover` (every box also answers there), and puts its home, which arrives as
`/data/.openmausbot` with the launcher's state in `dotbox/`, under `/data/.fluffybot` with the state in `fluffybot/`,
leaving a link at each old name. A container started on a disk an older image wrote moves those folders the same way
before anything runs. Settings an existing deployment or `.env` names `DOTBOX_*` or `OMB_*` are read as their
`FLUFFYBOT_*` names, and the container user `fluffy` has the uid and gid (1001) the older image's user had, so the
disk stays its own.

## Backups: a FluffyBot that restarts empty

GMI can restart or replace a FluffyBot's container at any time, and the new one starts with an empty home. So while a
FluffyBot runs, it backs its home up into the person's own GMI account (`server/fluffybot-home-backup.ts`):

- About 30 seconds after something under the home changed (at most every 5 minutes, a renewed engine login
  at once), and once more when the container is told to stop, it packs the home (each SQLite database as a
  consistent copy, caches and the session registry's open marker left out), seals it with AES-256-GCM under a key derived from its GMI key, writes it into a
  short-lived sandbox launched from the bots' computer Template, keeps that sandbox's snapshot (metadata
  `fluffybot_home_backup=1`; backups marked `dotbox_home_backup=1` are read too) and deletes the sandbox. The three
  newest backups are kept.
- A FluffyBot that boots with an empty home, and has no older FluffyBot to take its home from, restores the newest backup
  before its server starts, under the current folder names whatever names the backup has. Its sandbox launches from
  the Template `FLUFFYBOT_AGENTBOX_AGENT` names, else `dotbox-desktop`; an account with neither gets the Template
  registered from `FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE` and restores once GMI has built it. If backups exist but none can be read within 10 minutes, it starts empty and pins the
  newest (`home-backup-pinned.json`), so later backups never prune it.
- Each home has its own backup secret, sealed in every backup's metadata once for each GMI key the FluffyBot knows: the
  one it runs on and up to four more of the same account that signed in to it. A backup opens only with one of those
  keys, so after replacing a key, sign in once with the new one before deleting the old.
- A restore logs one line: the backup's age, the sign-in sessions kept and dropped, and any core file missing
  (`home backup: restored the backup from …`). Once the server answers, it also names the cloud computers that belong
  to no bot, such as one made for a bot created after that backup; GMI bills them until they are deleted under
  Settings, Cloud desktops.
- The last backup on a stop runs within the 18 seconds the launcher gives itself after SIGTERM; a platform that kills
  the container sooner, or a backup sandbox slower to start, loses what changed since the backup before. Backups need `GMI_AGENTBOX_API_VERSION=v2` and
  `FLUFFYBOT_AGENTBOX_AGENT`; `FLUFFYBOT_HOME_BACKUP=0` turns them off. GMI may bill snapshot storage and the minute of
  sandbox time each backup takes.

## 5. The phone app, with no laptop

The image carries the phone app (`apps/phone`) as Expo Go loads it: the build runs its Expo server once, offline, and
saves the manifests, the production bundles and every asset (`apps/phone/scripts/snapshot-expo-go.mts`). The edge
serves those files for Expo Go's three requests; no dev server runs in the container and it costs no memory.

1. Install **Expo Go** from the App Store or Play Store. On an iPhone, sign in to it with your Expo account (the
   account icon, top right); a free account from expo.dev is enough.
2. Get your FluffyBot's address. `node scripts/fluffybot/up.mjs`, run in a terminal, asks for your GMI API key (typed
   hidden), finds your FluffyBot or offers to start one, and prints the address with a QR code. `--find` only looks.
3. In Expo Go, choose **Enter URL manually** and open `exps://<that address>`, for example
   `exps://ct-1234-web.caas-us1.gmicloud.ai`, or scan the QR code with the phone's camera. The address changes on
   every redeploy; Expo Go keeps the last one under **Recently opened**.
4. Sign in once with your GMI key. The app finds the server again by itself after a redeploy.

A new version of the app reaches phones with the next image: rebuild, push, update your FluffyBot (above), then reopen
it in Expo Go at the address `up.mjs` prints.

### iPhones: the Expo account

Expo Go for iOS (since its SDK 57 release, September 2026) opens a development project on a real iPhone only when
the project's manifest names the Expo account Expo Go is signed in to. Otherwise it stops with "You're signed in to
Expo Go as …, but not signed in to Expo CLI". Android phones and simulators are not checked.

A FluffyBot therefore serves its phone app for one Expo account, set as `FLUFFYBOT_EXPO_USERNAME` when its container is
created. `up.mjs` sets it for you: it uses the account Expo's tools on your computer are signed in to
(`cd apps/phone && npx expo login`), or the name you pass with `--expo-user <name>`. A FluffyBot started from the
desktop app or the phone app has no Expo account, and one that is already running keeps the account it was started
with; `up.mjs` tells you when the running one will be refused and offers to move it to one for your account, keeping
its data (see Updating, above).

Expo Go is a developer tool: this route is for you and people who run their own FluffyBot with their own Expo account.
Giving the iPhone app to people at large needs a build of its own through the Apple Developer Program.

## Hardening

- **Loopback trust.** The server trusts loopback callers as the owner by default, and first boot depends on that: the
  launcher mints the bridge's token and creates the bot over loopback, and on GMI there is no exec to do either by
  hand. With no inbound port published, loopback is reachable only from inside the container, so leave
  `FLUFFYBOT_LOOPBACK_TRUST` unset there. On a Docker host you control, you can set `FLUFFYBOT_LOOPBACK_TRUST=service` after the
  token file and the bot exist (docs/self-hosting.md); the bridge keeps working on its own client token.
  A bot's own processes never get that trust: see the next point.
- **Bots run as their own user.** GMI's Docker refuses bubblewrap, so the image's entrypoint starts as root, sets up
  `/data`, starts a small root helper (`server/bot-box/user-helper.ts`) and drops to `fluffy`. Every bot engine and
  shell is started through that helper as `fluffybots`, which cannot read `config.json`, `messages.db`, sign-in tokens
  or anything else in the data folder except its turn folders (`workspaces/`, `task-workspaces/`), and can change
  nothing in `fluffy`'s HOME, where the server runs engines, npm and git. Bots get their own HOME
  (`bot-homes/` in the data folder); the engines' sign-ins are lent to them read-only and copied in by the bots' user,
  never back, so a token a bot's engine refreshes stays the bots' and signing in again on the server replaces it.
  Background calls and keep-warm pings run as `fluffybots` too; MCP app servers stay `fluffy`, since a bot could
  read the environment of any `fluffybots` process. The built-in browser is off here: its engine and Chrome would run
  as `fluffy` with a debugging port on loopback that a bot could drive to open the server's files. When an engine
  ends, the helper kills every `fluffybots` process it left, including any that moved to a new session; tini is PID 1
  and reaps the rest. A loopback request from a bot's process gets `service` trust, never the owner's, and the Claude
  approval socket answers only the proxy holding that turn's token. The Admin's bot box report reads `user` with its
  self-check.
  `FLUFFYBOT_BOT_BOX=off` turns this off: bots then run as `fluffy` again and the browser comes back.
  Known risk: all bots share the one `fluffybots` user, so one bot's process can read another's turn folders, its
  HOME and the environment of its running processes (a conversation's brokered token, for one); keep bots of people
  who must not see each other's work on separate FluffyBots.
- **Ask, always, from Discord.** Every conversation the bridge opens uses approval mode Ask. Owners' taps are the only
  approvals.
- **The public bot gets no computer.** If you set `FLUFFYBOT_PUBLIC_BOT_ID`, keep that bot's computer off.
- **Billing.** Agentbox bills sandboxes while they run. The server puts idle computers to sleep (pause). A
  paused sandbox keeps its disk for GMI's pause-retention window (7 days). With snapshots on (the v2 default,
  `FLUFFYBOT_AGENTBOX_SNAPSHOTS`), the adapter snapshots each computer's disk as it goes to sleep and again
  `FLUFFYBOT_AGENTBOX_SNAPSHOT_LEAD_SECONDS` (default 1800) before its lifetime ends; once GMI reclaims the sandbox, the
  computer reads as asleep and its next wake launches the newest snapshot under the same id, so a bot keeps its
  files indefinitely. Each computer keeps one snapshot (two briefly, while it runs from the older one), and deleting
  the computer deletes them. Snapshots are stored by GMI and may bill as storage. With snapshots off, a bot gets a
  fresh computer after the retention window.
- **Lifetime.** v2 sandboxes get a 24 h lifetime (`FLUFFYBOT_AGENTBOX_TIMEOUT_SECONDS`, max 86400) with
  `auto_pause`, so an expiry pauses the computer instead of deleting it; waking it pins a fresh 24 h. Set
  `FLUFFYBOT_AGENTBOX_AUTO_PAUSE=false` only if expiry should delete. Optional v2 knobs: `FLUFFYBOT_AGENTBOX_IDC`
  (data center, defaults to the Template's), `FLUFFYBOT_AGENTBOX_SECURE=true` (token-gated port URLs; breaks plain
  phone links — leave off).
- **Size.** On v2, `FLUFFYBOT_AGENTBOX_INSTANCE` is ignored: sizing is fixed by the Template's product.
- **Speed.** On v2 the adapter keeps one persistent shell per running computer (`FLUFFYBOT_AGENTBOX_SHELL_CHANNEL`,
  default on) and runs the bot's commands and small file reads through a helper inside it, instead of one HTTPS
  exec per action: about 0.4 s per click or screenshot instead of 0.9 s. Any shell failure falls back to the exec
  API. When the shell opens, it runs `FLUFFYBOT_AGENTBOX_WARM_CMD` (default: start Chrome if it is not running, since
  a cold Chrome needs about 20 s on 2 vCPUs); set it empty to skip.
- **Egress.** Sandboxes share a data-center egress IP, and some sites block cloud IPs.
- **The desktop view is in-app and session-authed.** Opening a cloud computer in the app never leaves the FluffyBot
  origin: the sandbox's `fluffybot-vnc-relay` dials out to the server with a single-use token and the server splices
  the browser's WebSocket onto it (the container deployment's proxy passes WebSocket upgrades; verified
  2026-11-08). The VNC password (random per sandbox, or `FLUFFYBOT_VNC_PASSWORD` when the launch environment carries
  it; first 8 characters only) is read from the sandbox over the exec API and handed to the viewer page inside the
  owner's session — it is never logged and never touches a public URL. The old public noVNC page
  (`https://6080-{sandbox_key}.{domain}/vnc.html`, keyboard and mouse for anyone holding the URL) is off by
  default; set `FLUFFYBOT_NOVNC=1` on the Template to re-enable it for debugging, and treat the 6080 URL itself as a
  secret then.

## Test without keys

`scripts/fluffybot/fake-gmi.mjs` (GMI inference) and `scripts/fluffybot/fake-stack.ts` (the real adapter over an in-memory
Agentbox) let the whole chain run locally:

```sh
FAKE_GMI_CALL_TOOL=desktop_list_apps node scripts/fluffybot/fake-gmi.mjs &
node --experimental-strip-types scripts/fluffybot/fake-stack.ts &
OPENAI_COMPAT_URL=http://127.0.0.1:18080/v1 OPENAI_COMPAT_API_KEY=x FLUFFYBOT_BOAT_API=http://127.0.0.1:18790 \
  BOX_TOKEN=fake-stack-token-0123456789 FLUFFYBOT_PORT=18799 pnpm dev:server
```

Give a bot `computer: cloud` and send it `!desktop what apps are open?`. The model calls `desktop_list_apps`, the
approval card appears, and once it's allowed the adapter runs `agent-desktop list-apps` in the fake sandbox.
