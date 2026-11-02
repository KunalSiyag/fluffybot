# GMI Cloud — 24/7 Remote Dev Template (Container Instance)

Your Azure setup, ported to GMI: one always-on container = your PC in the cloud.
Code from phone (Termius + browser + Expo Go + OpenCode Mobile) over Tailscale.
Websites still deploy free on Vercel.

## What's inside (one image, all over websockets where it matters)

| Service | Port | URL / use | Mobile |
|---|---|---|---|
| SSH (Termius) | 22 | `ssh root@<EIP or tailnet IP>` | Termius app |
| code-server (VS Code) | 8080 | `http://<ip>:8080` | any mobile browser |
| opencode serve | 4096 | `http://<ip>:4096` | OpenCode Mobile (`user=opencode`) |
| ttyd terminal (websocket) | 7681 | `http://<ip>:7681` | mobile browser, no SSH client needed |
| noVNC desktop (websocket→VNC) | 6080 → 5901 | `http://<ip>:6080/vnc.html` | mobile browser, full XFCE |
| App previews / Expo Metro | 3000, 5173, 8081, 19000-19002 | your dev servers | Expo Go scans Metro QR |

Preinstalled: Node 20, npm/pnpm/yarn, typescript, gh, tmux/mosh, Tailscale, cloudflared, code-server, opencode, ttyd, minimal XFCE+Xvfb+x11vnc+noVNC. No Jupyter, no bun — heavy CLIs (`vercel`, `expo`, `eas`) run via `npx` on demand. Supervisord keeps everything alive 24/7.

## 1) Build + push to a registry (once, from any PC)

GMI pulls your template straight from a registry — Docker Hub (public or private) or GHCR.

```bash
cd remote-dev-template
cp .env.example .env   # fill secrets locally for test only
mkdir -p workspace
docker compose up --build -d
# test: http://localhost:8080  http://localhost:7681  http://localhost:6080/vnc.html  http://localhost:4096/global/health
docker compose down

# Docker Hub (public: free; private: fill credential in gmi-template.json)
docker tag remote-dev:local docker.io/YOUR_USER/remote-dev-247:latest
docker push docker.io/YOUR_USER/remote-dev-247:latest

# ...or GHCR (good if your code already lives on GitHub)
# docker tag remote-dev:local ghcr.io/YOUR_USER/remote-dev-247:latest
# echo $GHCR_PAT | docker login ghcr.io -u YOUR_USER --password-stdin
# docker push ghcr.io/YOUR_USER/remote-dev-247:latest
```

Keep the image lean: it's ~5.3GB (`:latest`) or ~3.9GB (`:slim` — minimal XFCE, no bun, heavy CLIs via npx). That fits the 10GB ephemeral OS disk, but every rebuild re-pushes layers — use `--cache` and don't `apt-get upgrade` inside.

Tags at `kunalsiyag1/remote-dev-247`: `:latest` (full) and `:slim` (recommended for the 4GB box). Same services, same phone setup — slim just pulls faster.

## 2) Register as GMI template

Console → **Container → Templates → Add**, fill from `gmi-template.json`:
- **name**: `remote-dev-247`, **path**: your image URI (`docker.io/...` or `ghcr.io/...`), creds if private → **Add → Publish**.
- Declare ports: `22, 8080, 4096, 7681, 6080` (+ `3000, 5173, 8081, 19000-19002` for web/Expo previews).
- API alternative: `POST https://console.gmicloud.ai/api/v1/templates` with that JSON + `Authorization: Bearer <key>`.

## 3) Launch on the CPU box + network (order matters)

Your screen has exactly one sane 24/7-dev target: **Container → CPU → `gmi.container.intel.x4660.large`** (2 vCPU, 4GB RAM, Iowa). The H200/B200 clusters are 8-GPU monsters — not dev PCs. Bare Metal is gated (contact support), ignore it for now.

1. Launch `gmi.container.intel.x4660.large` **from your `remote-dev-247` template**. Set env: `SSH_PASSWORD / SSH_PUBLIC_KEY / PASSWORD / OPENCODE_SERVER_PASSWORD / VNC_PASSWORD / TAILSCALE_AUTHKEY`.
   Tight on RAM? Add `ENABLE_DESKTOP=0` (kills VNC+noVNC, saves ~500MB). ttyd + code-server + opencode always stay up.
   Workspace auto-lands on the 30GB data disk if GMI mounts one (`/data/...`), else `/workspace`.
2. **Elastic IP → Allocate → Associate** to the container (public IP). Check the price on the EIP page — keep it attached 24/7 only if it's cheap/free; otherwise Tailscale-only (step 4) needs no EIP at all.
3. **Firewall**: if you attached an EIP, create `remote-dev-lockdown` allowing `22,8080,4096,7681,6080` from your IP only. **EIP first, then firewall** (GMI requirement). Avoid `All Open` except for 5-min tests. Tailscale-only setup needs no firewall rules.
4. Note: **Reconfigure wipes the container** and the 10GB OS disk is ephemeral. Never store sole copies inside — push to Git constantly (`backup-workspace.sh`). Treat the 30GB data disk as scratch too until proven persistent.

## 4) Connect from phone (Tailscale primary — zero open ports)

On container: `setup-tailscale.sh <tskey-auth-...>` (or env autostart). Install Tailscale on phone, same account, then:
- **Termius**: `root@100.x.y.z:22` (key or `SSH_PASSWORD`).
- **Browser**: code-server `:8080`, terminal `:7681`, desktop `:6080/vnc.html`.
- **OpenCode Mobile**: `http://100.x.y.z:4096`, user `opencode`, `OPENCODE_SERVER_PASSWORD`. Verify: `/global/health`.
- **Expo Go**: `cd /workspace && setup-expo.sh`, then `npx expo start --tunnel`, scan QR.

Fallbacks (no Tailscale): same URLs via Elastic IP (needs firewall open), or `cloudflared tunnel --url http://127.0.0.1:4096` for a public HTTPS URL.

## 5) Websites → Vercel (free, as before)

Inside container or phone browser terminal:
```bash
npx vercel login && npx vercel --prod   # run from your web project dir in /workspace
```
Anything non-static (APIs, bots, cron): keep running inside this container under tmux/supervisord, expose via Tailscale/Cloudflare — no paid hosting needed.

## 6) Daily habits (keeps the 24/7 PC safe)

- `git push` after every session; `backup-workspace.sh` on a timer.
- Rotate `PASSWORD / OPENCODE_SERVER_PASSWORD / VNC_PASSWORD` if ever exposed via public IP.
- Prefer Tailscale IPs in Termius/OpenCode Mobile over the public EIP.
- `docker compose` file here mirrors GMI so you can rehearse upgrades locally first.

## Files

`Dockerfile  supervisord.conf  entrypoint.sh  docker-compose.yml  .env.example  gmi-template.json  scripts/{setup-tailscale,backup-workspace,setup-expo}.sh`
