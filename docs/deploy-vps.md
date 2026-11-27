# Deploy FluffyBot on a VPS

This guide runs the plain server (`fluffybot serve`) on a Linux machine of your own. To run FluffyBot with a cloud computer per bot on GMI Cloud, see [fluffybot/DEPLOY.md](fluffybot/DEPLOY.md) instead.

From a blank Linux server to FluffyBot running on it around the clock, reachable from your laptop, the desktop app and your phone, with your bots working while every laptop is closed. It assumes nothing beyond being able to open a terminal and paste commands. About twenty minutes, most of it waiting.

Three ways to make the server reachable are covered. Pick one; the rest of the guide is the same.

| | You need | Who can reach it | Best for |
|---|---|---|---|
| **A. Public address, no domain** (`serve --tunnel`) | an account service you run (`FLUFFYBOT_CONTROL_PLANE_URL`) and an email code | anyone with a pairing code, over HTTPS | a phone on cellular, with no domain of your own |
| **B. Your own domain** (Docker + Caddy) | a domain name, ports 80/443 | anyone with a pairing code, over HTTPS | a permanent address you own |
| **C. Your Tailscale network** (`serve --tailscale`) | Tailscale on the server and your devices | only your tailnet | the most private; nothing public at all |

Whichever you pick, the login is the same: you **pair** each device once with a short code and it stays signed in. A session lasts 30 days; using it with half that or less left renews it to a full 30, up to 180 days from pairing (`FLUFFYBOT_SESSION_TTL_DAYS` and `FLUFFYBOT_SESSION_MAX_DAYS` change both numbers). There is no password.

## What runs on a server, and what does not

Runs fully on the server: every engine CLI (Claude Code, Codex, Grok, custom ACP engines), chats, rooms, bot-to-bot coordination, routines, connected apps and custom MCP servers, webhooks, Company Brain, computer use on cloud or container computers, text-to-speech, and the web UI (the server serves it itself).

Needs the desktop app instead: dictation and controlling the server's own desktop. Bots browse on a server too, once the browser engine is installed (below).

## Before you start

1. **A server.** Any Linux VPS: Ubuntu 22.04 or 24.04, 2 CPUs and 4 GB of RAM is plenty. You need `sudo` or root. Hetzner, DigitalOcean, Lightsail, a Mac mini in a cupboard: all fine.
2. **Node 24 or newer** for paths A and C (`node --version`). On Ubuntu:

   ```sh
   curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - && sudo apt-get install -y nodejs
   ```

   Path B uses Docker instead and needs no Node on the host.
3. **Your engine accounts.** Bots run on the same engine CLIs you use on your laptop, with your subscriptions. You sign them in on the server once, the same way.

Connect to the server for everything below:

```sh
ssh root@YOUR_SERVER_IP
```

For paths A and C, use the same unprivileged Linux account for setup and the
running service. The examples below use `fluffybot` with home `/home/fluffybot`. From an
administrator shell, create it if it does not already exist, then switch to it:

```sh
sudo useradd --create-home --shell /bin/bash fluffybot
sudo -iu fluffybot
```

The login shell also changes into `/home/fluffybot`; run setup there, not from `/root`.
Run the `fluffybot` commands and engine sign-ins below in this account. Keep a separate
administrator shell for system packages and systemd. If you already signed in as
root, sign in again as `fluffybot`; those accounts have different homes and credentials.

FluffyBot is not published to npm. For paths A and C, build the `fluffybot` package from a checkout
([Terminal setup](cli-onboarding.md#install)), copy `fluffybot-<version>.tgz` to the server, and install it in
this account:

```sh
npm install --global --prefix "$HOME/.local" ./fluffybot-<version>.tgz
export PATH="$HOME/.local/bin:$PATH"
```

## Path A: a public address with one command

No domain, no proxy, no open port. The server gets an address of its own through a Cloudflare tunnel; only traffic through the tunnel reaches it, and that traffic still has to pair.

This path needs the account service in `cloudflare/control-plane`, which signs the machine in and reserves its address. FluffyBot runs none, so `login` and `serve --tunnel` work only after you deploy one (its README has the steps) and set `FLUFFYBOT_CONTROL_PLANE_URL` to it in the server's environment. Without one, use path B or C.

```sh
fluffybot setup          # once: choose AI access, connect, and choose a model
fluffybot login          # once: an emailed code signs this machine in and reserves its address
fluffybot serve --tunnel # runs the server there and prints the pairing link with a QR code
```

`setup` connects an AI provider; it is separate from the account `login` signs in to.
Use Codex's device-code option over SSH, or enter a hidden API key for a
chat-only connection. More engines can be added later. See [CLI setup](cli-onboarding.md).

`login` asks for your email, sends an 8-digit code, and prints the address it reserved for this machine. `serve --tunnel` downloads `cloudflared` on the first run (a pinned version with a verified digest, into `~/.fluffybot`), starts the server, connects the tunnel, and after a few seconds prints `tunnel: live at https://…`. Leave it running; see "Keep it running" for a service.

The account credentials live in `~/.fluffybot/tunnel-account.json`, readable only by your user. `fluffybot logout` releases the address.

Skip to "Install and sign the engines in".

## Path B: your own domain, with Docker

One container for the server plus Caddy for HTTPS at `https://fluffybot.example.com`.

1. **Point a name at the server.** In your DNS provider add an **A record** (name `fluffybot`, value the server's public IP). After a few minutes `ping fluffybot.example.com` should answer with that IP. Ports 80 and 443 must be open; most providers open them by default.
2. **Install Docker:**

   ```sh
   curl -fsSL https://get.docker.com | sh
   docker compose version   # prints a version; if "command not found", log out and back in
   ```

3. **Get the deploy files and set the name:**

   Copy your checkout of this repository to the server, then, in its `deploy` folder:

   ```sh
   cp .env.example .env
   nano .env                # DOMAIN=fluffybot.example.com ; ENGINES=@anthropic-ai/claude-code @openai/codex
   ```

   `ENGINES` lists the engine CLIs baked into your image, separated by spaces. Change it later and rebuild if you add one.

4. **Start it:**

   ```sh
   docker compose up -d --build   # builds the image from this checkout
   docker compose ps              # fluffybot "healthy", caddy "running"
   ```

   Caddy requests the certificate on its own; give it a minute. Then `https://fluffybot.example.com` shows a page asking for a pairing code. That is correct: nothing works until you pair.

In this path, every `fluffybot …` command below is run inside the container instead:

```sh
docker compose exec fluffybot node dist-server/fluffybot.js pair --label "My MacBook"
```

## Path C: only your Tailscale network

From the administrator shell, install Tailscale on the server and sign in (`curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up`). Enable HTTPS certificates for your tailnet once in the admin console (DNS → HTTPS Certificates), then run this from the `fluffybot` shell:

```sh
fluffybot serve --tailscale
```

Tailscale terminates HTTPS with its own certificate and the pairing link uses the server's MagicDNS name (`https://fluffybot.tail1234.ts.net`). Only devices on your tailnet can reach it, which is a very good property for a server that can run tools.

## Give the bots a browser (optional)

Bots can browse on a server. Docker (path B) ships the engine and Chrome in
the image. For paths A and C, install Linux system libraries once from the
administrator shell:

```sh
sudo -H /home/fluffybot/.local/bin/fluffybot browser install --with-deps
```

Then install the browser in the service account's home, from the `fluffybot` shell:

```sh
fluffybot browser install
```

The administrator's browser download is in a different home; it does not install
the service account's browser. Both commands must finish successfully.

On Ubuntu 24.04, AppArmor may also require [administrator sandbox setup](#ubuntu-2404-browser-sandbox).
`browser install` downloads the browser; it does not grant these OS permissions.

Then turn the browser on under Settings → Computers, and per bot. Each bot
gets its own isolated session whose logins persist across restarts.

## Install and sign the engines in

The `fluffybot` package does not install model engine CLIs. For paths A and C,
install the engine you use in the service account, then sign it in. For example,
from the `fluffybot` shell, for Claude:

```sh
npm install --global --prefix "$HOME/.local" @anthropic-ai/claude-code
export PATH="$HOME/.local/bin:$PATH"
claude
```

For Codex, use `@openai/codex` as the npm package and run `codex login --device-auth`
to sign in from a headless server. Complete the CLI's account flow in your browser. Repeat only for the
engines you use. For path B, run the installed CLI inside the container, for
example `docker compose exec fluffybot claude`.

Engine logins belong to the service user's home (for example `~/.codex` and
`~/.claude`), separately from FluffyBot's `~/.fluffybot`. Keep that home when
restarting or upgrading. The systemd example below includes `~/.local/bin` in PATH.

## Pair your first device

`serve` already printed a pairing link and QR code when it started. For another device later:

```sh
fluffybot pair --label "Kitchen iPad"
```

```
pairing code:  RR8Y-BLR6-H939
expires:       10:59:45 AM (single use)
open or scan:  https://fluffybot.example.com/pair#code=RR8Y-BLR6-H939
```

- **A browser:** open the link. The code is filled in; press **Connect**. That browser is paired for 30 days, renewed on use as above.
- **The desktop app:** copy the link, then in the app's **Server** menu choose **Add Server from Copied Pairing Link…**. The menu switches between your own machine and every server you added.
- **The phone:** open the link in the phone's browser, or in the FluffyBot phone app (`apps/phone`) choose **Scan pairing QR** or paste the whole link into its address field.

Worth knowing: a code works **once** and expires after **five minutes**; the link only works on that address (typing the code by hand: open `…/pair` and enter it); ten wrong codes in a minute from one address pause pairing for that address for a minute; `--client` mints a code for a device that may chat and approve but not change settings or pair others.

## Manage devices

Every paired device is a session:

```sh
fluffybot sessions              # id, device, scope, last seen, expires
fluffybot sessions revoke ID    # signs that device out and closes its stream at once
fluffybot status                # what the server says about itself
```

## Keep it running

`fluffybot serve` is a plain foreground process. For systemd (paths A and C), the
service runs the package you installed under `/home/fluffybot/.local`.

Stop the foreground server with Ctrl-C before enabling the service. From the
administrator shell, save this as `/etc/systemd/system/fluffybot.service`:

```ini
# /etc/systemd/system/fluffybot.service
[Unit]
Description=FluffyBot server
After=network-online.target

[Service]
User=fluffybot
WorkingDirectory=/home/fluffybot
Environment=HOME=/home/fluffybot
Environment=PATH=/home/fluffybot/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/home/fluffybot/.local/bin/fluffybot serve --tunnel --no-pair
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload && sudo systemctl enable --now fluffybot
journalctl -u fluffybot -f            # the server's log, including "tunnel: live at …"
```

Use `--tailscale` instead of `--tunnel` for path C. `--no-pair` skips printing a code at every restart; mint one with `fluffybot pair` when you need it. Docker (path B) restarts on its own (`restart: unless-stopped`).

Adjust the account, home, and PATH if yours differ; Node 24 must be available on
that PATH. The service runs the installed CLI directly, so a restart uses the
same version.

## Update

- **Paths A and C with the service above:** build the new version's package, copy
  it to the server, then run these commands from the administrator shell:

  ```sh
  sudo systemctl stop fluffybot
  sudo -iu fluffybot npm install --global --prefix /home/fluffybot/.local /path/to/fluffybot-<version>.tgz
  sudo systemctl start fluffybot
  ```

  Check that installation succeeded before starting. A service restart by itself
  does not update the installed package.
- **Path B:** update the checkout on the server, then in its `deploy` folder run `docker compose up -d --build`.

Routines and queued work survive a restart. A teammate turn running at that moment runs again once at the next start, told to check what it already did, and the bot that asked for it is told. A person's own turn and a running routine are not run again: the conversation says it was interrupted. Update between runs where you can.

## Back up

Stop the server before copying its SQLite database: Ctrl-C for a foreground
process, or `sudo systemctl stop fluffybot` from the administrator shell for
the service above. Stop any engine processes and managed desktops still writing
files you intend to back up.

For paths A and C, this backs up application state (bots, chats, routines, tunnel
credentials, and paired sessions). Run it from the service account's shell:

```sh
umask 077
backup_dir=$(mktemp -d "$PWD/fluffybot-backup.XXXXXX")
tar czf "$backup_dir/fluffybot-data.tgz" -C "$HOME" .fluffybot
```

A full backup also needs your engine credential/configuration paths, such as
`~/.codex`, `~/.claude` and `~/.claude.json`, and browser session state under
`~/.agent-browser` if used. Include the paths that exist for your installed CLIs,
any configured home/data-directory overrides, and workspaces outside the app
directory. These are not included in the command above.

For path B, the whole `/data` volume includes the container's CLI homes. From
the checkout's `deploy` folder, stop the app before archiving; `deploy_data` is the default
volume name, so use your actual volume name if you changed the Compose project:

```sh
docker compose stop fluffybot
backup_dir=$(mktemp -d "$PWD/fluffybot-backup.XXXXXX")
docker run --rm -v deploy_data:/data:ro -v "$backup_dir":/b alpine sh -c 'umask 077; tar czf /b/fluffybot-data.tgz -C /data .'
```

Each command creates a fresh private folder in the current directory, so it
cannot overwrite an older archive with more permissive access. Keep the
archive inside that folder privately on another machine. Restore with the server stopped,
using the same paths and original ownership. After backup or restore, start the
service with `sudo systemctl start fluffybot`, or `docker compose start fluffybot`.

## The rules the setup relies on

Read this before putting anything else in front of the server.

- The server only ever listens on loopback (`127.0.0.1:8799`). Never publish that port yourself. The tunnel, Caddy and Tailscale each reach it from the same machine.
- A request that arrives through a proxy or the tunnel is treated as remote and needs a session, whatever headers it carries. A proxy of your own (nginx, Traefik, Cloudflare Tunnel) must forward the real `Host` and add `X-Forwarded-For` and `X-Forwarded-Proto`, must not buffer the event stream, and must **not** rewrite `Host` to `127.0.0.1`.
- Pairing is the login. Want a second wall in front of it? Path B's `Caddyfile` has a commented `basic_auth` block for a shared password.
- The session cookie is marked `Secure`; do not serve this over plain HTTP on the public internet.
- The one thing a stranger can read is `/.well-known/fluffybot/environment` (the server's id, label, version, capabilities) and `/api/health` (only the app name). Everything else answers "pair this device".

## Troubleshooting

**`serve --tunnel` says "no account on this machine yet".** Run `fluffybot login` on this machine first; the credentials are per machine.

**The tunnel stays on "retrying".** The server is running and usable locally; the public hop is not verified yet. Wait a minute (Cloudflare needs a moment on a fresh address), then check `journalctl`/the terminal for the reason. If it never comes up, `fluffybot logout && fluffybot login` issues a fresh address.

**Path B: the page never loads or shows a certificate error.** Caddy could not get a certificate. Check that the name resolves to the server and that ports 80 and 443 are open; `docker compose logs caddy` shows the reason.

**"forbidden: pair this device to use the server remotely" / "this request came through a proxy".** Expected before pairing, and for tools that call the API without a session. Pair the device. Scripts send `Authorization: Bearer <token>` with the token from the pairing response instead of a cookie.

**Pairing code refused.** It expired (five minutes) or was used. Mint a new one. "Too many failed pairing attempts" means wait a minute.

**A bot says the engine is not signed in.** Sign that engine in again on the server.

**What does the server think it is?** `https://<address>/.well-known/fluffybot/environment` is public and shows its id, label, version and capabilities; `fluffybot status` prints the same on the server.

**Something else.** `journalctl -u fluffybot --since -10m` (or `docker compose logs fluffybot --tail 100`) shows the server's startup lines.

### Ubuntu 24.04 browser sandbox

If Chrome reports `No usable sandbox!` and `sudo journalctl -k --since -10m`
shows an AppArmor `DENIED` for `userns`, the browser download is installed but
Ubuntu is blocking its sandbox. [Chromium documents this restriction](https://chromium.googlesource.com/chromium/src/+/main/docs/security/apparmor-userns-restrictions.md).
Do not add `--no-sandbox` or disable `kernel.apparmor_restrict_unprivileged_userns` globally.

For paths A and C, an administrator can allow only a trusted, root-owned Chrome
copy. Find the service user's downloaded executable:

```sh
find /home/fluffybot/.agent-browser/browsers -type f -name chrome -executable
```

Use its actual `chrome-VERSION` directory in every path below; `VERSION` is a
placeholder, not a fixed Chrome release. Copy the whole directory, including its
libraries, to a new location that the service user cannot modify:

```sh
sudo install -d -o root -g root -m 0755 /opt/fluffybot-browser
sudo cp -R /home/fluffybot/.agent-browser/browsers/chrome-VERSION /opt/fluffybot-browser/
sudo chown -R root:root /opt/fluffybot-browser/chrome-VERSION
sudo chmod -R go-w /opt/fluffybot-browser/chrome-VERSION
```

Save this as the root-owned `/etc/apparmor.d/fluffybot-chrome`, replacing
`VERSION` with the same value. Keep the exact executable path: a wildcard under
the writable service home would also allow replacement executables.

```text
abi <abi/4.0>,
include <tunables/global>

profile fluffybot-chrome /opt/fluffybot-browser/chrome-VERSION/chrome flags=(unconfined) {
  userns,
}
```

Load the profile:

```sh
sudo apparmor_parser -r /etc/apparmor.d/fluffybot-chrome
```

Add the following line under `[Service]` in the systemd unit above, again using
the exact installed version, then run `sudo systemctl daemon-reload` and
`sudo systemctl restart fluffybot`:

```ini
Environment=AGENT_BROWSER_EXECUTABLE_PATH=/opt/fluffybot-browser/chrome-VERSION/chrome
```

For a foreground server, export `AGENT_BROWSER_EXECUTABLE_PATH` to that same
path in the `fluffybot` shell before starting `serve`. After a Chrome update, copy the
new version and update both the AppArmor profile and service environment; the
root-owned copy is not updated by the browser installer. Keep
`kernel.apparmor_restrict_unprivileged_userns=1`.
