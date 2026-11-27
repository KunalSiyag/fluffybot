# Local Docker Compose

From the repository root, build the server image from this checkout, then
start the stack on it:

```sh
docker build --target server -t fluffybot-server .
docker compose up -d --build
```

Then open http://localhost:8080. Docker with Linux containers is required.
`compose.yaml` layers the engines on `FLUFFYBOT_BASE_IMAGE`, which defaults to the
`fluffybot-server` image built above; nothing is pulled from a registry. Compose
supplies the other defaults.

This stack is the plain server. For the FluffyBot image (the server, the
cloud-computer adapter and the Discord bridge), use `compose.fluffybot.yml`:
[docs/fluffybot/DEPLOY.md](../../docs/fluffybot/DEPLOY.md).
The application container uses Docker's init process to reap orphaned agent
subprocesses.

To customize, copy `.env.example` to `.env` in the repository root.
The `.env` file is ignored by Git. Shell environment variables take precedence.
`FLUFFYBOT_HTTP_PORT` changes the host port and the default public URL.
Internal service ports remain fixed inside the shared network namespace.
`ENGINES` selects space-separated npm packages; an empty value skips installation.
The image also carries Grok Build, pinned by `GROK_VERSION` in
`deploy/local/Dockerfile`; Grok and Codex sign in from the app's engine setup
with a one-time code, no terminal needed.

For Tailscale Serve, set `FLUFFYBOT_PUBLIC_URL` to your HTTPS URL and
`FLUFFYBOT_HTTPS_HOST` to its hostname without scheme or path. Configure Tailscale
Serve on the host to forward to the chosen localhost HTTP port.
Keep the default `FLUFFYBOT_BIND_ADDRESS=127.0.0.1`. Caddy refuses to start when
`FLUFFYBOT_HTTPS_HOST` is set with any other bind address, so direct remote HTTP
clients cannot claim HTTPS semantics by supplying that hostname.
The hostname mapping preserves HTTPS
semantics for that host while localhost access continues to use HTTP.
Private tailnet webhook URLs are only reachable by callers on that tailnet.
Without `FLUFFYBOT_HTTPS_HOST`, the bind address can be changed for HTTP access.
Only use HTTPS hostname mapping with a trusted local TLS-terminating proxy.

Sign in and pair a browser:

```sh
docker compose exec fluffybot codex login --device-auth
docker compose exec fluffybot node dist-server/fluffybot.js pair
```

On Windows, `./fluffybot.ps1` forwards arguments to Compose using the repository
directory. It respects Docker's selected context and `DOCKER_CONTEXT`.

Data and engine credentials persist in the named data volume. For an existing
volume, set `FLUFFYBOT_DATA_VOLUME` to its name and `FLUFFYBOT_DATA_EXTERNAL=true`.
Fresh installs create their volume automatically. The volumes keep the names
installs have always had (`openmausbot_data`, `openmausbot_caddy_data`,
`openmausbot_caddy_config`); an install that set `COMPOSE_PROJECT_NAME` sets
`FLUFFYBOT_VOLUME_PREFIX` to the same name. Settings in an older `.env` under
`OMB_*` names still apply.

Update by building both again: `docker build --target server -t fluffybot-server .`,
then `docker compose up -d --build`.
Stop with `docker compose stop`. `docker compose down -v` deletes managed volumes.
