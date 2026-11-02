# Deploy Dotbox on GMI Cloud

Dotbox runs as two images:

| Image | What it is | Where it runs |
|---|---|---|
| `dotbox` (root `Dockerfile`, target `dotbox`) | The server, the Agentbox adapter and the Discord bridge, started by `server/dotbox-launcher.ts` | A GMI **container instance** (CPU is enough), or any Docker host |
| `dotbox-sandbox` (`sandbox/Dockerfile`) | A bot's computer: Ubuntu 24.04, XFCE on Xvfb, Chrome, agent-desktop, noVNC | GMI **Agentbox** sandboxes, one per bot, launched on demand |

```
Phone (Discord) ─► dotbox container ─► GMI inference (api.gmi-serving.com/v1)
                     ├ server :8799 (loopback)
                     ├ adapter :8790 (loopback) ─► GMI Agentbox API ─► dotbox-sandbox (per bot)
                     └ Discord bridge ─► discord.com (outbound only)
```

## Keys you need

| Key | Where to get it | Goes in |
|---|---|---|
| GMI **inference** API key | Console → Inference → API Keys | `OPENAI_COMPAT_API_KEY` |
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

Register it as an Agentbox **Agent** (Console → Agentbox → Register, or the SDK's `agents.create`). Use runtime
`sandbox`, your data center, and port **6080** for the live view. Set `VNC_PASSWORD` as a secret env var, so the live
view needs a password. Wait for the image build to be `ready`, then note the Agent's slug. That slug is
`DOTBOX_AGENTBOX_AGENT`.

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
OPENAI_COMPAT_API_KEY=…            # inference key
OPENAI_COMPAT_MODEL=x-ai/grok-4.5
GMI_AGENTBOX_API_KEY=…             # compute key
DOTBOX_AGENTBOX_AGENT=…            # slug from step 1
DOTBOX_AGENTBOX_RESUME_CMD=/usr/local/bin/dotbox-desktop-start
DISCORD_BOT_TOKEN=…
DISCORD_APP_ID=…
DISCORD_OWNER_IDS=…
OMB_LOOPBACK_TRUST=service         # recommended once your bot exists: see "Hardening"
```

No inbound port is needed for Discord. To reach the web app, use Tailscale or a tunnel. Don't expose port 8799.

**On any Docker host:** `cp .env.example .env`, fill it in, then `docker compose -f compose.dotbox.yml up -d --build`.
The web app is at <http://localhost:8080>.

The launcher logs what it turned on, for example `Cloud computers: GMI Agentbox through the local adapter.` and
`Discord: on.`. On first boot it mints the bridge's client-scope token into `/data/.openmausbot/dotbox/`.

## 4. Make the bot

Open the web app, or use the CLI inside the container:

```sh
node dist-server/openmausbot.js new-bot Dotbox --title "Your agent, with its own computer" --model openaiCompat/x-ai/grok-4.5
```

In the bot's settings, set **Computer → Cloud** and the approval mode to **Ask**. Then mention the bot on Discord.

## Hardening

- **Loopback trust.** The server trusts loopback callers as the owner by default. After setup, set
  `OMB_LOOPBACK_TRUST=service` so a process inside the container gets only the service routes (docs/self-hosting.md).
  The bridge uses its own client token, so it keeps working. The launcher can only mint that token while loopback is
  trusted: mint it first, or pair with a code from Settings → Phone into `OPENMAUSBOT_TOKEN_FILE`.
- **Ask, always, from Discord.** Every conversation the bridge opens uses approval mode Ask. Owners' taps are the only
  approvals.
- **The public bot gets no computer.** If you set `DOTBOX_PUBLIC_BOT_ID`, keep that bot's computer off.
- **Billing.** Agentbox bills sandboxes while they run. The server puts idle computers to sleep (pause). Paused
  sandboxes are deleted by GMI after 7 days, and a bot gets a fresh one the next time it needs a computer.
- **Egress.** Sandboxes share a data-center egress IP, and some sites block cloud IPs.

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
