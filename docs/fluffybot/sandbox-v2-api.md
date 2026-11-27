# GMI Sandbox API v2 (for a v2 adapter)

Read on 2026-11-04 from https://docs.gmicloud.ai/agentbox-api/sandbox/overview, the OpenAPI spec
https://docs.gmicloud.ai/api-spec/sandbox_api.yaml (version 2.0) and the Python SDK `gmi-sandbox-sdk`
docs. The v1 notes in [agentbox-api.md](agentbox-api.md) describe the `/v1/agents` gateway the adapter calls today.

## Two planes, two credentials

| | Control plane | Data plane |
|---|---|---|
| Base URL | `https://console.gmicloud.ai/api/v2` | `https://{sandbox_key}.{domain}`, one host per sandbox |
| Auth | `Authorization: Bearer <Compute API key>` | `X-Access-Token: <sandbox_access_token>` |
| Endpoints | `/sandboxes`, `/templates`, `/snapshots`, `/products` | `/executions`, `/files`, `/shell` |
| Responses | `{request_id, data}`; lists have `items`, `total` | flat JSON with `request_id`, or raw bytes; errors `{code, message, request_id}` |

The two credentials are not interchangeable. `sandbox_key`, `domain`, `sandbox_access_token` and
`traffic_access_token` come back from create and from `POST /sandboxes/{id}/connect`. Never build `domain` yourself.
Call connect again after a resume or a lifetime extension, and overwrite all cached values.

The key is a Console Compute API key (Compute → Access → API Keys). A key the Compute service rejects answers
`401 {"group":"api-key","message":"Invalid API key."}` here, and `422 upstream_auth_failed` through the v1 gateway.

## Templates (replace v1 Agents)

`POST /templates` (needs an `Idempotency-Key`): `{name (^[A-Za-z0-9_-]+$, ≤64), idc_name?, resources:{type:"preset",
product:"gmi.sandbox.small"}, build:{source:{type:"image", image}, commands?, envs?, start_cmd?, default_user?},
description?, labels?}` → `201 {data:{id, build_id, status}}`. `default_user` goes inside `build`: at the top level
the API answers 400 `unknown field "default_user"`. Poll `latest_build_status` until `ready`. Sizing is fixed by the build. `default_user`
overrides the image's final `USER`, not its `WORKDIR`. Sizes: `GET /products?idc_name=...` (IDC required).

## Sandboxes

`POST /sandboxes` (`Idempotency-Key` makes retries safe, 24 h window) → `201 {data:{id, sandbox_key, template_id,
domain, sandbox_access_token, traffic_access_token}}`. Body:

| Field | Notes |
|---|---|
| `template_id` or `snapshot_id` | exactly one |
| `idc_name` | defaults to the organization's IDC |
| `timeout` | lifetime in seconds, ≤ 86400 in most IDCs |
| `env_vars`, `metadata` | string maps; metadata is filterable (`metadata[k]=v`) and can be updated (`PATCH /sandboxes/{id}`) |
| `secure` | `true` requires a `traffic-access-token` header on every port URL |
| `auto_pause` | `true` pauses instead of deleting when `timeout` expires |
| `egress_control`, `egress` | deny-all plus an allowlist; fixed at creation |
| `default_user` | OS user for exec and files; not in every IDC |

Other calls: `GET /sandboxes` (states `provisioning running pausing paused resuming failed`, `deleted` on request),
`GET /sandboxes/{id}`, `POST /sandboxes/{id}/connect` (optional `timeout`, extend-only, returns `end_at`),
`POST /sandboxes/{id}/timeout`, `POST /sandboxes/{id}/pause`, `POST /sandboxes/{id}/resume`, `DELETE /sandboxes/{id}`.
Pause keeps disk except `/tmp`; resume is a cold start and does not re-run `start_cmd`.

Errors worth handling: 409 `IDC.UnderMaintenance`, 409 `Snapshot.NotReady`, 429 `Resource.QuotaExceeded` (needs a
quota change), 429 `RateLimit.Exceeded` (with `Retry-After` when it is the concurrent-create limit).

## Exposed ports and the live view

Every port is served at `https://{port}-{sandbox_key}.{domain}`; with `secure:false` anyone holding the URL reaches
the port, and the proxy reaches loopback-bound listeners too. The app's interactive viewer therefore does NOT use a
port URL: the sandbox's `fluffybot-vnc-relay` dials OUT to the FluffyBot server (single-use token, exec'd on demand), and
the server splices the browser's session-authed WebSocket onto it; the VNC password crosses only inside that
channel (read from `/var/lib/fluffybot/vnc-password` over the exec API). The public noVNC page
(`https://6080-{sandbox_key}.{domain}/vnc.html`) is off by default; `FLUFFYBOT_NOVNC=1` on the Template re-enables it
for debugging — keep `VNC_PASSWORD` set then. With `secure:true` each request needs the `traffic-access-token`
header, which a phone browser cannot add, so a link needs a proxy that adds it.

## Data plane

- `POST /executions` `{action:"exec", parameters:{command, envs?, cwd?}}`, with `wait`, `wait_timeout_seconds`
  (1–25) and `execution_timeout_seconds` (1–3600, default 300; past it the command ends as `timed_out` with no
  output). `200` finished, `202` still running. Poll `GET /executions/{id}`, cancel `POST /executions/{id}/cancel`.
  At most 10 unfinished executions per sandbox (429 `Execution.ConcurrencyLimitExceeded`). stdout/stderr capped at
  1 MiB each. Cancel or timeout kills the command's process group; `setsid` children survive.
- `POST /shell` `{}` opens the sandbox's single PTY session (`202` while it is being created, then
  `connect_url`); attach a WebSocket to `connect_url` with the `x-access-token` header. Frames are binary PTY bytes
  both ways, and the PTY echoes input until `stty -echo`. One attach at a time; the session outlives a disconnect
  and ends only with `POST /shell/control` `{action:"close"}`. A round trip over it is about 50 ms against
  about 400 ms for an exec, and reads through it run at about 1 MB/s.
- `GET /files?path=` downloads (`Range` support varies by IDC), `POST /files?path=` multipart `file` uploads, no
  resumable upload, `507` when the disk is full.

## Seen live (2026-11-04, us-central-iowa16, gmi.sandbox.small)

- Sandbox IDCs (`GET /v1/agents/idcs?runtime=sandbox`): `us-central-iowa16` available, `us-central-iowa2` in maintenance.
  `us-central-iowa1` has no sandbox route (400 `Parameter.Invalid`). Sizes: small 1 vCPU/2 GB/20 GB, medium 2/4/20,
  large 4/8/40.
- The `fluffybot-sandbox` image built as a Template in 104 s. A sandbox reached `running` in about 1.4 s, healthy desktop
  at once. `domain` was `us-central-iowa16.gmicloud.ai`; the hostname inside is `gmi.local`; commands run as root.
- Port URL confirmed: `https://6080-{sandbox_key}.{domain}/vnc.html` answered 200 with `secure:false`.
- User namespaces work, so Chrome keeps its own sandbox. On 1 vCPU, Chrome needs about 10 s before CDP answers.
- Pause took 3 s, resume was immediate, and in this IDC running processes survived the pause (the desktop was still
  healthy; `fluffybot-desktop-start` returned in 220 ms). Do not rely on it: the docs say a resume is a cold start.
- The detail response carries `lifecycle:{auto_resume, on_timeout:"kill"}`, `end_at` and `latest_operation`.
- The per-port URL `https://{port}-{sandbox_key}.{domain}` passes WebSocket upgrades (h1 → 101, binary subprotocol
  flows; noVNC's `/websockify` connects, seen 2026-11-08). It also reaches **loopback-bound** listeners: binding a
  service to 127.0.0.1 in the sandbox does NOT hide it from the public per-port URL. Treat every listening port as
  public and give each its own auth — a passwordless x11vnc on 127.0.0.1 was reachable and offered RFB security
  type 1 (None) to the internet until the image was fixed to always set a password. Chrome's CDP (127.0.0.1:9222)
  is saved only by Chrome's own Host-header guard (500 "Host header is specified..."), not by the binding.
- Template limits seen live: `description` ≤ 256 chars (400 otherwise); delete is 409 `still referenced by an active
  resource` while any sandbox launched from it exists, even paused; after a delete the name stays reserved for ~10 s.

## Snapshots

`POST /snapshots` (from a running sandbox; not from a paused one), poll to `ready`, launch with `snapshot_id`.
`env_vars` are not kept in a snapshot.

Seen live on `fluffybot-desktop` (2026-11-08): `POST /snapshots` `{sandbox_id, name?, metadata}` (optional
`Idempotency-Key`) answered `creating` and was `ready` in ~7 s; a launch from it was running in ~10 s with the files
kept. A launch with `snapshot_id` needs `idc_name` when the organization has no default IDC (400 otherwise). The
restored sandbox has not run the image's start command, so the desktop is down until `fluffybot-desktop-start` runs.
`GET /snapshots` pages with `page`/`page_size` (≤ 100) and filters by `source_sandbox_id` and `status` (`creating
ready error deleting delete_failed`). `DELETE /snapshots/{id}` is `202`, or `409` while a sandbox launched from that
snapshot is still active. Paused sandboxes are kept for 7 days (`paused_expire_at` on the detail), then reclaimed.
