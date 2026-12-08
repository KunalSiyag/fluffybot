# FluffyBot on instabox

[instabox](https://instabox.sh) runs Linux VMs ("boxes"). FluffyBot uses it two ways, separately or together:

1. **Bots' cloud computers.** Each bot's computer is an instabox machine, run by the instabox adapter beside the
   server, as the GMI Agentbox adapter does on GMI.
2. **Hosting FluffyBot itself.** The FluffyBot Docker image runs on a box, with its home on the box's persistent
   `/data` disk.

On the free plan an account holds **one** box (4 vCPU / 8 GiB, `agent-browser` only), so the free plan can do one of
the two, not both: hosting FluffyBot leaves no room for a bot's computer.

## 1. Bots' cloud computers

`server/instabox/adapter.ts` answers the same Boat v1 API the Agentbox adapter does ([boat-contract.md](boat-contract.md)),
over instabox's HTTP API (`https://api.instabox.sh/v1`, spec at `https://api.instabox.sh/v1/openapi.json`):

| Boat call | instabox call |
|---|---|
| `POST /sandboxes`, then `PATCH` with the name | `POST /v1/machines` once the server names the computer, `Idempotency-Key: fluffybot-create-<boat id>`, metadata `{fluffybot: "1", boat_id, boat_name}`, `vault: false`, `secrets: []` |
| `GET /sandboxes`, `GET /sandboxes/{id}` | `GET /v1/machines?metadata=fluffybot:1[&metadata=boat_id:…]`, `GET /v1/machines/{id}` |
| `PATCH` (rename) | `PATCH /v1/machines/{id}` with the metadata (the machine keeps its name, `fluffybot-<boat id>`) |
| `POST /stop` | `POST /v1/machines/{id}/suspend` (running programs are kept) |
| `POST /resume` | `POST /resume` on a paused machine, `POST /start` on a stopped one |
| `DELETE` | `DELETE /v1/machines/{id}` with `X-Confirm-Delete` |
| `POST /commands` | `POST /v1/machines/{id}/exec` with `envs: {DISPLAY: ":1"}`, at most 600 s |
| `GET /artifacts`, `GET /files`, `PUT /files` | `GET /v1/machines/{id}/files/content`, `PUT /v1/machines/{id}/files?parents=true` |
| `POST /desktop` | `POST /v1/machines/{id}/desktop {action: "start"}`, then `POST …/desktop/stream` for a link |

States: `running` (and `runtime.ready`) is ready; `creating`, `starting`, `resuming` are starting; `suspending`,
`stopping` are going to sleep; `suspended`, `stopped` are asleep; `error` is failed; `deleting` and a 404 are gone.

The adapter keeps no state of its own that matters: a restarted adapter finds every computer again by its metadata.
A new computer reads as starting until its desktop runs (and `FLUFFYBOT_INSTABOX_SETUP_CMD` has run once, if set;
the metadata key `boat_setup=1` marks a computer whose setup has not finished, so a restart still runs it).

### Turn it on

1. Create an instabox API key with the scopes `machines:read`, `machines:write` and `machines:delete`: the dashboard's
   **API keys** page, or `instabox keys create --name fluffybot --scope machines:read --scope machines:write --scope machines:delete`.
   It is shown once.
2. Give it to the FluffyBot container as `INSTABOX_API_KEY` (compose: in `.env`). The launcher then starts the
   instabox adapter on loopback and points the server at it; `Cloud computers: instabox through the local adapter.`
   in the logs says so. When `INSTABOX_API_KEY` is set, GMI Agentbox is not used for computers.
3. In a bot's settings, set **Computer → Cloud**.

Without the container: `INSTABOX_API_KEY=… FLUFFYBOT_ADAPTER_TOKEN=<16+ characters> pnpm instabox-adapter`, then run
the server with `FLUFFYBOT_BOAT_API=http://127.0.0.1:8790` and `BOX_TOKEN` set to the same token.

| Setting | Default | |
|---|---|---|
| `INSTABOX_API_KEY` | — | required |
| `INSTABOX_API_URL` | `https://api.instabox.sh` | |
| `FLUFFYBOT_INSTABOX_TEMPLATE` | instabox's default, `agent-browser` | the free plan creates from `agent-browser` only |
| `FLUFFYBOT_INSTABOX_SNAPSHOT` | — | start each computer from this snapshot instead (any plan) |
| `FLUFFYBOT_INSTABOX_VCPUS`, `FLUFFYBOT_INSTABOX_MEM_MIB` | the plan's default (4 / 8192) | both or neither; a size the plan offers |
| `FLUFFYBOT_INSTABOX_AUTO_SUSPEND_SECONDS` | instabox's 1800 | paid plans: 300–1800 in whole minutes, or 0 |
| `FLUFFYBOT_INSTABOX_SETUP_CMD` | — | run once on each new computer before it reads ready |
| `FLUFFYBOT_INSTABOX_DISPLAY` | `:1` | the X display of `agent-browser`'s desktop |
| `FLUFFYBOT_INSTABOX_DESKTOP_VIEW_ONLY` | false | true makes desktop links watch-only |
| `FLUFFYBOT_INSTABOX_DESKTOP_TTL_SECONDS` | 900 | how long a desktop link can be opened |
| `FLUFFYBOT_ADAPTER_COMMAND_MAX_SECONDS` | 600 | instabox's own limit is 600 |

### What a bot gets

`agent-browser` is Debian 13 with Chromium, `scrot` and `xdotool` and an Xfce desktop on display `:1`, so commands,
files, screen frames and the desktop view work as they come. The `agent-desktop` tools and the `fluffybot-*`
commands of the GMI sandbox image (`sandbox/`) are not on it: install what a bot needs with
`FLUFFYBOT_INSTABOX_SETUP_CMD`, or prepare one box by hand, `instabox snapshot save` it, and set
`FLUFFYBOT_INSTABOX_SNAPSHOT`.

### Security

- A bot's computer is created with `vault: false` and `secrets: []`, so none of the account's Vault items or org
  Secrets reach it.
- The desktop link is instabox's dashboard viewer: **anyone holding the link** can watch, and unless
  `FLUFFYBOT_INSTABOX_DESKTOP_VIEW_ONLY` is set, use, the desktop until the link expires; a session opened before
  then lasts until the viewer leaves. The server mints a new link each time the desktop is opened and hands it only
  to the signed-in owner.
- `INSTABOX_API_KEY` reaches the adapter alone; the launcher strips it from the server's and the bridge's environment.

### instabox limits a bot meets

- **Idle pause.** A machine pauses after 30 idle minutes (instabox's own, beside FluffyBot's sleep); it reads asleep
  and wakes on the next use.
- **Free plan run limit.** A free machine pauses after 120–480 running minutes and then refuses to wake for a cooldown
  (`machine_cooldown`, 5–135 minutes); the person sees instabox's message saying until when.
- **One box.** A second computer on the free plan is refused with instabox's `quota_exceeded` message.

## 2. Hosting FluffyBot on a box

`scripts/fluffybot/instabox-host.mjs` runs the FluffyBot image on an `agent-browser` box (it has Docker) with the
instabox CLI you are signed in with:

```sh
node scripts/fluffybot/instabox-host.mjs up --box fluffybot [--image IMAGE] [--env-file .env]
node scripts/fluffybot/instabox-host.mjs status --box fluffybot
node scripts/fluffybot/instabox-host.mjs stop --box fluffybot
```

`up` creates the box when there is none (metadata `fluffybot-host=1`), pulls the image (default: the current release,
`FLUFFYBOT_RELEASE.image`), and runs it as:

```sh
docker run -d --name fluffybot --restart unless-stopped --init --shm-size 512m \
  -v /data/fluffybot:/data -p 127.0.0.1:8080:8080 -e FLUFFYBOT_PUBLIC_URL=http://127.0.0.1:8080 \
  [--env-file /data/fluffybot.env] IMAGE
```

- **Data.** FluffyBot's home is `/data/fluffybot` on the box's persistent `/data` disk; the image itself is on the
  root disk. Both survive `instabox stop` / `start` and suspend / resume. Docker starts with the box and the restart
  policy starts FluffyBot again, so nothing is needed after a start.
- **Settings and keys.** `--env-file` copies a local env file to `/data/fluffybot.env` (mode 600) and the container
  reads it; the same names as `.env.example` (`OPENAI_COMPAT_*`, `DISCORD_*`, `INSTABOX_API_KEY`, …). Without one,
  FluffyBot starts with inference waiting for a key and cloud computers off.
- **Reaching it.** The web app listens on the box's loopback only. From your computer:

  ```sh
  instabox port-forward fluffybot 8080
  ```

  then open `http://127.0.0.1:8080/pair` and type the pairing code `up` printed (or
  `instabox exec fluffybot -- "docker logs fluffybot 2>&1 | grep 'pairing code'"`; a code is single use and expires
  after five minutes, and a restart logs a new one). Remote requests without a paired session are refused
  (`403 … pair this device`), but keep the port private anyway: `instabox port publish` would put the pairing page
  on a public URL.
- **Uptime.** instabox pauses an idle box after 30 minutes, and on the free plan after 120–480 running minutes
  whatever it does, with a cooldown before it may run again. A paused FluffyBot answers nobody, Discord included, until
  the box wakes (`instabox resume fluffybot`, or any `exec`/`ssh`/tunnel after an idle pause). For an always-on
  FluffyBot use a paid plan, where the idle pause can be turned off (`instabox auto-suspend fluffybot 0`) and runs
  are not capped.
- **Building the image yourself.** `instabox push fluffybot . /data/home/fluffybot-src`, then
  `instabox exec --background fluffybot -- 'docker build --target fluffybot -t fluffybot:local /data/home/fluffybot-src'`
  and `up --image fluffybot:local`. The build needs several GiB of the 16 GiB root disk.
