# FluffyBot sandbox image

The bot's computer: a GMI Cloud Agentbox sandbox launched from this image. The server drives it
through the Agentbox exec API (pixel tools, agent-desktop, agent-browser); the app's interactive
desktop view rides `fluffybot-vnc-relay`, an outbound WebSocket the server splices the session-authed
browser onto, so the sandbox listens on nothing public.

## What's inside

| Piece | Details |
|---|---|
| Base | `ubuntu:24.04`, amd64 (arm64 builds, but without a browser) |
| Desktop | Xvfb on `DISPLAY=:0` (`SCREEN_GEOMETRY`, default `1440x900x24`, no X auth, no TCP), XFCE with xfwm4 compositing **off**, D-Bus session bus, AT-SPI bus |
| User | `bot` (uid 1000, passwordless sudo, `HOME=/home/bot`); the desktop runs as `bot` |
| Pixel tools | `xdotool`, `xclip`, `scrot`, `imagemagick` (`import`), `xdg-open`, `base64`, `curl` |
| Fonts | DejaVu, Liberation, Noto CJK, Noto Color Emoji, Indic (`fonts-indic`), so pages in those scripts are readable in screenshots |
| Browser | Google Chrome stable via `/usr/local/bin/fluffybot-browser`, which is also the default browser (`xdg-open`, `x-www-browser`, `$BROWSER`, XFCE menu) |
| Agents | Node 22, `agent-desktop@1.0.2`, `agent-browser@0.37.0` |
| Live view | x11vnc on `127.0.0.1:5900` (always passworded); the app's viewer reaches it via `fluffybot-vnc-relay` (outbound WSS to the server). noVNC/websockify on `:6080` only with `FLUFFYBOT_NOVNC=1` |
| Supervision | supervisord (`supervisord.conf`): Xvfb → dbus → at-spi → xfce → x11vnc → websockify; logs in `/var/log/fluffybot/` |

## Contract for the server

- **Session env:** `/run/fluffybot/session.env` (0644, no secrets) has `DISPLAY=:0`,
  `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/1000/bus` and `XDG_RUNTIME_DIR=/run/user/1000`, plus
  the accessibility variables (`GTK_MODULES`, `NO_AT_BRIDGE`, `QT_ACCESSIBILITY`, `ACCESSIBILITY_ENABLED`).
- **`/usr/local/bin/fluffybot-exec <cmd...>`** sources that file, overriding the caller's values, and
  execs the command. It works under `env -i` and as root. Run desktop tools as
  `fluffybot-exec agent-desktop ...`. Pixel tools (`xdotool`, `scrot`, `xclip`) need only `DISPLAY=:0`.
- **`agent-desktop`** (`/usr/local/bin` shim) always runs as `bot`, because AT-SPI matches apps per
  user. Root callers are switched automatically. Use output paths that `bot` can write (e.g. `/tmp`).
  Chrome's app name in `list-apps` is `chrome`.
- **Browser:** `fluffybot-browser [url]` starts Chrome as `bot` and returns at once (log:
  `~bot/.cache/fluffybot/chrome.log`). Chrome runs with `--force-renderer-accessibility`,
  `--remote-debugging-port=9222 --remote-debugging-address=127.0.0.1`,
  `--user-data-dir=/home/bot/.config/fluffybot-chrome` and `--password-store=basic`. If Chrome is
  already running, the call opens the URL in it. If it is not, the call first clears the profile's
  stale `Singleton*` lock, which after a resume can name another host and block Chrome. Connect with `agent-browser --cdp 9222 ...`.
- **`/usr/local/bin/fluffybot-health`** prints `{"display","dbus","atspi","vnc"}` and exits 0 when
  all four are up. It is also the Docker `HEALTHCHECK`.
- **`/usr/local/bin/fluffybot-desktop-start [timeout=60]`** is idempotent: it (re)starts the stack and
  returns 0 once health passes. An Agentbox resume does not re-run the image command, so call it
  after every resume (`FLUFFYBOT_AGENTBOX_RESUME_CMD`). Launch settings (geometry, VNC password hash)
  persist in `/var/lib/fluffybot/`, so it needs no env.
- Login shells (`/etc/profile.d/fluffybot.sh`), interactive bash and `BASH_ENV` also load the
  session env, as a convenience. `env -i` wrappers bypass all of these, which is why `fluffybot-exec`
  exists.

## Environment

| Variable | Default | Meaning |
|---|---|---|
| `VNC_PASSWORD` | unset (random) | VNC password. x11vnc always uses `-rfbauth`; the plaintext lives at `/var/lib/fluffybot/vnc-password` (0600 root) for the server to read over the exec API and hand to the in-app viewer. Set it only to pin a known password. VNC auth uses the first 8 characters. |
| `FLUFFYBOT_NOVNC` | `0` | `1` = also serve the public noVNC web page + websockify on `0.0.0.0:6080` (debug view; on GMI that port URL is public, so the VNC password is its only lock) |
| `VNC_VIEW_ONLY` | `0` | `1` = viewers cannot send input |
| `SCREEN_GEOMETRY` | `1440x900x24` | Xvfb `WxHxDepth` |
| `FLUFFYBOT_CHROME_SANDBOX` | `auto` | `auto` uses Chrome's sandbox when user namespaces work, else `--no-sandbox --test-type` (Docker's default seccomp blocks the sandbox); `1`/`0` force it |

Startup needs no secrets. With `FLUFFYBOT_NOVNC=1` the noVNC client asks for the password; a link can
also pass it as `vnc.html?autoconnect=1&password=...`, but that puts it in URLs and logs.

## Build and test locally

```bash
docker build -t fluffybot-sandbox:dev sandbox/
FLUFFYBOT_NOVNC=1 docker compose -f sandbox/docker-compose.yml up -d   # noVNC debug page on 6080
docker exec fluffybot-sandbox fluffybot-health
docker exec fluffybot-sandbox bash -c 'exec env -i PATH=/usr/local/bin:/usr/bin:/bin DISPLAY=:0 \
  /bin/bash -c "fluffybot-browser https://example.com; sleep 6; fluffybot-exec agent-desktop snapshot --app chrome -i --compact"'
# open http://127.0.0.1:6080/
docker compose -f sandbox/docker-compose.yml down
```

Without `FLUFFYBOT_NOVNC=1` nothing listens on 6080; x11vnc on loopback serves the app's relay.

## Push and register on GMI Agentbox

```bash
docker build --platform linux/amd64 -t docker.io/<you>/fluffybot-sandbox:<tag> sandbox/
docker push docker.io/<you>/fluffybot-sandbox:<tag>
```

Register it as a Sandbox v2 **Template** (`POST /api/v2/templates`, see docs/fluffybot/sandbox-v2-api.md).
`gmi-template.json` holds the create body; update `build.source.image`. No VNC envs are needed: the
password is random per sandbox and reaches only the app's viewer through the relay. Set
`build.envs.FLUFFYBOT_NOVNC=1` plus a real `build.envs.VNC_PASSWORD` only to expose the debug noVNC
page — on GMI its port URL is public, so the password is the only lock.
Sizing comes from `resources.product` (`gmi.sandbox.medium` recommended). Poll
`GET /api/v2/templates?name=…` until `latest_build_status` is `ready`.
For a private registry, enter its credentials in the GMI console; never put them in this repo.

## Known limits

- Chrome runs with `--no-sandbox` unless the runtime allows user namespaces.
- agent-desktop on Linux cannot read terminal text. Under compositing, full-screen capture fails,
  which is why it is off here.
- `legacy/` holds the old remote-dev container and the agentbox Python experiments. It is not
  part of the build (`.dockerignore`).
