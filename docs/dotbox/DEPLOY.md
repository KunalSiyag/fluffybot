# Deploy Dotbox on GMI Cloud

Dotbox runs as two images:

| Image | What it is | Where it runs |
|---|---|---|
| `dotbox` (root `Dockerfile`, target `dotbox`) | The server, the Agentbox adapter and the Discord bridge, started by `server/dotbox-launcher.ts` | A GMI **container instance** (CPU is enough), or any Docker host |
| `dotbox-sandbox` (`sandbox/Dockerfile`) | A bot's computer: Ubuntu 24.04, XFCE on Xvfb, Chrome, agent-desktop, x11vnc + the outbound VNC relay (noVNC web page opt-in) | GMI **Sandbox v2** instances, one per bot, launched on demand |

```
Phone (Discord) ─► dotbox container ─► GMI inference (api.gmi-serving.com/v1)
                     ├ server :8799 (loopback)
                     ├ adapter :8790 (loopback) ─► GMI Agentbox API ─► dotbox-sandbox (per bot)
                     └ Discord bridge ─► discord.com (outbound only)
```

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
docker build -t docker.io/<you>/dotbox-sandbox:<tag> sandbox/
docker push docker.io/<you>/dotbox-sandbox:<tag>
```

Register it as a Sandbox **Template** on the v2 API (see [sandbox-v2-api.md](sandbox-v2-api.md);
`sandbox/gmi-template.json` holds the body — update `build.source.image`; `build.envs.VNC_PASSWORD` only if you want a fixed VNC password, `build.envs.DOTBOX_NOVNC=1` to expose the debug noVNC page):

```sh
curl -X POST https://console.gmicloud.ai/api/v2/templates \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" \
  -H "Idempotency-Key: dotbox-desktop-$(date +%Y%m%d)" \
  -H 'content-type: application/json' \
  -d @sandbox/gmi-template.json
```

Size comes from the Template's `resources.product` (`gmi.sandbox.medium` recommended; Chrome is slow to start on
`small`). Wait for `latest_build_status` to be `ready` (`GET /api/v2/templates?name=dotbox-desktop`). The Template
**name** is `DOTBOX_AGENTBOX_AGENT`. The live view is the per-port URL
`https://6080-{sandbox_key}.{domain}/vnc.html`, reachable by anyone holding it, so `VNC_PASSWORD` is the only lock —
set it.

## 2. The Dotbox image

```sh
docker build --target dotbox -t docker.io/<you>/dotbox:<tag> .
docker push docker.io/<you>/dotbox:<tag>
```

## 3. Run it

**On a GMI container instance:** launch a CPU container from `docker.io/<you>/dotbox:<tag>` with a persistent volume
at `/data` and these env vars:

```sh
OPENAI_COMPAT_URL=https://api.gmi-serving.com/v1
OPENAI_COMPAT_MODEL=openai/gpt-6-astra
GMI_AGENTBOX_API_KEY=…             # compute key
GMI_AGENTBOX_API_VERSION=v2        # default; v1 is the legacy Agentbox gateway
DOTBOX_AGENTBOX_AGENT=…            # template name from step 1
DOTBOX_AGENTBOX_RESUME_CMD=/usr/local/bin/dotbox-desktop-start
DISCORD_BOT_TOKEN=…
DISCORD_APP_ID=…
DISCORD_OWNER_IDS=…
DOTBOX_BOT_TITLE=Dotbox            # optional; the first-boot bot's name
```

**Signing in is a GMI key, not a URL.** The desktop app (Settings → Server → "Sign in with GMI") takes a GMI API
key, finds the deployment's current endpoint through the GMI agents API (the endpoint rotates on every redeploy; the
key does not), and trades the key for a standard pairing code at `POST /api/auth/gmi` — the server verifies the key
by reading the deployment from GMI with it, so only someone whose key can see the deployment gets in. The app stores
the key in the OS credential store and re-connects silently when a redeploy moves the endpoint. Opening the endpoint
in a browser works the same way: the /pair page on a GMI-configured deployment (advertised as `gmiSignIn` in the
environment descriptor) asks for the GMI API key instead of a pairing code.

The inference key arrives as `GMI_MAAS_API_KEY` (and the endpoint as `GMI_MAAS_BASE_URL`), injected by GMI into every
container task; the launcher maps them onto `OPENAI_COMPAT_API_KEY`/`OPENAI_COMPAT_URL`. Off GMI, set those two
yourself. (The task object's `maas_key_injected` flag reads `false` even when injection happened — trust the
launcher's `Inference:` log line, not the flag.)

On GMI the deploy is two v1 calls (the v2 SDK manages sandboxes, not long-running containers):

```sh
# once: the deployment (image + env)
curl -X POST https://api.gmi-serving.com/v1/agents/deployments \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" -H 'content-type: application/json' -d '{
    "title": "dotbox", "image_url": "docker.io/<you>/dotbox:<tag>",
    "idc": "us-central-iowa1", "instance_type": "gmi.container.intel.x4660.large",
    "runtime": "container", "deployment_type": "gmi-ce", "assign_public_ip": false,
    "env": [{"name": "DISCORD_BOT_TOKEN", "value": "…", "secret": true}, …]}'

# the running container (bills until the task is deleted); the web port gives the task its public URL
curl -X POST https://api.gmi-serving.com/v1/agents/deployments/dotbox/tasks \
  -H "Authorization: Bearer $GMI_AGENTBOX_API_KEY" -H 'content-type: application/json' -d '{
    "idc_name": "us-central-iowa1", "instance_type": "gmi.container.intel.x4660.large",
    "display_name": "dotbox-1"}'

# the deployment carries the port map (PATCH it in, or include it in the create body); the public
# ct-…-web.caas-us1.gmicloud.ai URL comes from the map alone:
#   "ports": [{"container_port": 8080, "application_name": "web", "protocol": "HTTPS/1.1"}]
# Keep assign_public_ip false: an Elastic IP needs inventory this org does not have, and a task
# launch with it fails with Inventory.NotConfigured (seen 2026-11-08).

# watch it: GET /v1/agents/deployments/dotbox/tasks, then GET /v1/agents/tasks/<task_id>/logs
```

No inbound port is needed for Discord. The web app — where you create more bots with their own instructions, watch
the screen panel and approve cards — is served by the image's own Caddy edge on **8080** (the server itself stays on
loopback; never map 8799). On GMI, map 8080 as the `web` port with `assign_public_ip` (below); the endpoint URL the
task gets is the app. Remote sign-in is a one-time pairing code: the launcher logs one at every boot (`pairing code
for the web app: …` in the task logs), you open `<endpoint>/pair` and type it. A code expires five minutes after it
is minted; when the boot code is gone, DM the Discord bot `pair` and it answers with a fresh one (owner-only; minted
over owner loopback trust, never through the bridge's client token). Off GMI, use Tailscale or a tunnel.

The desktop app (AppImage from `pnpm package:linux`) connects to the same server: Settings → Connect to a server
accepts the endpoint address or a full `<endpoint>/pair#code=…` link.

**On any Docker host:** `cp .env.example .env`, fill it in, then `docker compose -f compose.dotbox.yml up -d --build`.
The web app is at <http://localhost:8080>.

The launcher logs what it turned on, for example `Cloud computers: GMI Agentbox through the local adapter.` and
`Discord: on.`. On first boot it mints the bridge's client-scope token into `/data/.openmausbot/dotbox/` and, on a
home with no bots, creates the Dotbox bot (name from `DOTBOX_BOT_TITLE`, model from `OPENAI_COMPAT_MODEL`, computer
**Cloud**, approvals **Ask**) — GMI containers have no exec, so this can't be a manual step. A marker file keeps a bot
the owner deleted from being recreated.

## 4. Make the bot

First boot makes it (above). To make another one by hand, open the web app, or use the CLI inside the container:

```sh
node dist-server/openmausbot.js new-bot Dotbox --title "Your agent, with its own computer" --model openaiCompat/openai/gpt-6-astra
```

In the bot's settings, set **Computer → Cloud** and the approval mode to **Ask**. Then mention the bot on Discord.

## Run it on each person's own key

A container needs no keys of ours. Launch it with only the settings above that are not secrets (`OPENAI_COMPAT_URL`,
`OPENAI_COMPAT_MODEL`, `GMI_AGENTBOX_API_VERSION`, `DOTBOX_AGENTBOX_AGENT`, `DOTBOX_AGENTBOX_RESUME_CMD`,
`DOTBOX_BOT_TITLE`) and the data disk mounted at `/data`. The first GMI key someone signs in with (phone or desktop)
is saved on that disk, readable by the server alone, and the container restarts once to run inference and the cloud
computers on it; other engines use the person's own sign-ins (Settings → AI). One container serves one person.

## 5. The phone app, with no laptop

The image carries the phone app (`apps/phone`) as Expo Go loads it: the build runs its Expo server once, offline, and
saves the manifests, the production bundles and every asset (`apps/phone/scripts/snapshot-expo-go.mts`). The edge
serves those files for Expo Go's three requests; no dev server runs in the container and it costs no memory.

1. Install **Expo Go** from the App Store or Play Store.
2. In Expo Go, choose **Enter URL manually** and open `exps://<this deployment's address>`, the host of the
   deployment's endpoint, for example `exps://ct-1234-web.caas-us1.gmicloud.ai`. The address changes on every
   redeploy; Expo Go keeps the last one under **Recently opened**.
3. Sign in once with your GMI key. The app finds the server again by itself after a redeploy.

A new version of the app reaches phones with the next image: rebuild, push and redeploy, then reopen it in Expo Go.

## Hardening

- **Loopback trust.** The server trusts loopback callers as the owner by default, and first boot depends on that: the
  launcher mints the bridge's token and creates the bot over loopback, and on GMI there is no exec to do either by
  hand. With no inbound port published, loopback is reachable only from inside the container, so leave
  `OMB_LOOPBACK_TRUST` unset there. On a Docker host you control, you can set `OMB_LOOPBACK_TRUST=service` after the
  token file and the bot exist (docs/self-hosting.md); the bridge keeps working on its own client token.
- **Ask, always, from Discord.** Every conversation the bridge opens uses approval mode Ask. Owners' taps are the only
  approvals.
- **The public bot gets no computer.** If you set `DOTBOX_PUBLIC_BOT_ID`, keep that bot's computer off.
- **Billing.** Agentbox bills sandboxes while they run. The server puts idle computers to sleep (pause). A
  paused sandbox keeps its disk for GMI's pause-retention window (7 days). With snapshots on (the v2 default,
  `DOTBOX_AGENTBOX_SNAPSHOTS`), the adapter snapshots each computer's disk as it goes to sleep and again
  `DOTBOX_AGENTBOX_SNAPSHOT_LEAD_SECONDS` (default 1800) before its lifetime ends; once GMI reclaims the sandbox, the
  computer reads as asleep and its next wake launches the newest snapshot under the same id, so a bot keeps its
  files indefinitely. Each computer keeps one snapshot (two briefly, while it runs from the older one), and deleting
  the computer deletes them. Snapshots are stored by GMI and may bill as storage. With snapshots off, a bot gets a
  fresh computer after the retention window.
- **Lifetime.** v2 sandboxes get a 24 h lifetime (`DOTBOX_AGENTBOX_TIMEOUT_SECONDS`, max 86400) with
  `auto_pause`, so an expiry pauses the computer instead of deleting it; waking it pins a fresh 24 h. Set
  `DOTBOX_AGENTBOX_AUTO_PAUSE=false` only if expiry should delete. Optional v2 knobs: `DOTBOX_AGENTBOX_IDC`
  (data center, defaults to the Template's), `DOTBOX_AGENTBOX_SECURE=true` (token-gated port URLs; breaks plain
  phone links — leave off).
- **Size.** On v2, `DOTBOX_AGENTBOX_INSTANCE` is ignored: sizing is fixed by the Template's product.
- **Speed.** On v2 the adapter keeps one persistent shell per running computer (`DOTBOX_AGENTBOX_SHELL_CHANNEL`,
  default on) and runs the bot's commands and small file reads through a helper inside it, instead of one HTTPS
  exec per action: about 0.4 s per click or screenshot instead of 0.9 s. Any shell failure falls back to the exec
  API. When the shell opens, it runs `DOTBOX_AGENTBOX_WARM_CMD` (default: start Chrome if it is not running, since
  a cold Chrome needs about 20 s on 2 vCPUs); set it empty to skip.
- **Egress.** Sandboxes share a data-center egress IP, and some sites block cloud IPs.
- **The desktop view is in-app and session-authed.** Opening a cloud computer in the app never leaves the Dotbox
  origin: the sandbox's `dotbox-vnc-relay` dials out to the server with a single-use token and the server splices
  the browser's WebSocket onto it (the container deployment's proxy passes WebSocket upgrades; verified
  2026-11-08). The VNC password (random per sandbox, or `DOTBOX_VNC_PASSWORD` when the launch environment carries
  it; first 8 characters only) is read from the sandbox over the exec API and handed to the viewer page inside the
  owner's session — it is never logged and never touches a public URL. The old public noVNC page
  (`https://6080-{sandbox_key}.{domain}/vnc.html`, keyboard and mouse for anyone holding the URL) is off by
  default; set `DOTBOX_NOVNC=1` on the Template to re-enable it for debugging, and treat the 6080 URL itself as a
  secret then.

## Test without keys

`scripts/dotbox/fake-gmi.mjs` (GMI inference) and `scripts/dotbox/fake-stack.ts` (the real adapter over an in-memory
Agentbox) let the whole chain run locally:

```sh
FAKE_GMI_CALL_TOOL=desktop_list_apps node scripts/dotbox/fake-gmi.mjs &
node --experimental-strip-types scripts/dotbox/fake-stack.ts &
OPENAI_COMPAT_URL=http://127.0.0.1:18080/v1 OPENAI_COMPAT_API_KEY=x OMB_BOAT_API=http://127.0.0.1:18790 \
  BOX_TOKEN=fake-stack-token-0123456789 OMB_PORT=18799 pnpm dev:server
```

Give a bot `computer: cloud` and send it `!desktop what apps are open?`. The model calls `desktop_list_apps`, the
approval card appears, and once it's allowed the adapter runs `agent-desktop list-apps` in the fake sandbox.
