# GMI Agentbox REST API (as used by the adapter)

Extracted on 2026-11-03 from the Python SDK `gmi-agentbox-sdk 0.1.0b6` (`agentbox_sdk/client.py`, `errors.py`), the Go SDK
`github.com/GMISWE/agentbox-sdk-go` (`agentbox/*.go`, `docs/`, `examples/`) and https://docs.gmicloud.ai/agentbox-sdk/.
"SDK" = read from SDK source (high confidence). "Docs" = documented prose. "Guess" = not documented anywhere; verify live.

## Transport (SDK)

- Base URL: `GMI_AGENTBOX_BASE_URL` or `https://api.gmi-serving.com/v1/agents`. Paths below are appended to it.
- Auth: `Authorization: Bearer $GMI_AGENTBOX_API_KEY`; `Accept: application/json`; JSON bodies with
  `Content-Type: application/json`. The gateway rejects urllib's default User-Agent with 403, so always send a UA.
- Errors: status ≥ 400 with JSON `{error, message, code?, details?}`. `code` = body `code` if a string, else `error`;
  message = `message` or `error`. 400 bad request, 401 auth, 403 permission, 404, 409 conflict, 410 gone, 413 too large,
  422 unprocessable (`sandbox_only_operation`, locked field), 429 rate limit, 501 not supported, 5xx server.
- The SDK never retries; docs say retry 429/5xx with backoff. Default per-request timeout 30 s.
- Seen live (2026-11-04): `422 upstream_auth_failed` ("the upstream service rejected the platform credentials") from
  `POST /deployments` with `runtime:"sandbox"` and from `GET /idcs?runtime=sandbox` and `GET /products`, while plain
  `GET /deployments`, `GET /tasks` and `GET /idcs` succeed with the same key. It means the account or key is not enabled
  for the sandbox service; it is not retryable.
- Each task carries `capabilities` (`exec`, `files`, `pause`, `snapshots`, `ports`, `public_ip`, ...). Container-runtime
  tasks report `exec:false`, so only sandbox-runtime Agents can be a bot's computer.
- Seen live (2026-11-08): a task launch that the platform rejects can still answer `502` (a Cloudflare HTML page) while
  creating the task anyway; the task then sits in `error` with the real reason in `last_error` (e.g.
  `Inventory.NotConfigured` for `assign_public_ip` without EIP inventory). After a 502, list tasks before retrying.

## Agents (= templates; "deployments" on the wire)

| Call | Wire | Notes |
|---|---|---|
| create | `POST /deployments` `{title, image_url, idc, instance_type, runtime:"sandbox", deployment_type:"gmi-ce", env:[{name,value,secret}], ports:[...], start_cmd, image_credential, short_desc}` | SDK. Sandbox agents need `idc` + `instance_type` (else 422). `ports` entries read back from live container Agents as `{container_port, application_name, protocol}` with protocol `HTTPS/1.1` or `HTTPS/2`. |
| get | `GET /deployments/{slug}` → `{id, slug, idc, runtime, template_build_status, upstream_template_missing, ...}` | SDK. Build status `waiting|building|ready|error`. |
| list sandboxes of agent | `GET /deployments/{slug}/tasks?page&page_size&metadata[k]=v` | SDK. |
| snapshots of agent | `GET /deployments/{slug}/snapshots` → `{snapshots:[{id,name,status,...}]}` | SDK. |

## Sandboxes ("tasks" on the wire)

| Call | Wire | Notes |
|---|---|---|
| launch | `POST /deployments/{slug}/tasks` `{idc_name, instance_type, template_id(=agent.id), metadata, timeout_seconds, snapshot_id, env, display_name, ports, storages, assign_public_ip}` → `202 {task_id, container_id, status:"pending"}` | SDK. `idc_name` + `instance_type` required unless `snapshot_id` (then sizing/IDC come from the snapshot). 404 `snapshot_not_found`, 409 `snapshot_not_ready`. |
| get | `GET /tasks/{id}` → `{id, task_status|status, endpoint_url, deployment_id, deployment_slug, display_name, metadata, last_error, expires_at, sandbox:{state, paused_at, paused_expire_at}, ...}` | SDK. Status = `task_status` or `status`. |
| list | `GET /tasks?deployment_id&status=a,b&page&page_size&metadata[k]=v` → `{items, total, page, page_size}` | SDK. Excludes `stopped`/`deleted` unless `status` given. Metadata filters exact, ANDed. |
| delete | `DELETE /tasks/{id}` | SDK. One-way. |
| set timeout | `POST /tasks/{id}/timeout` `{timeout_seconds ≥ 60}` | SDK. 409 `task_not_running`. |
| pause | `POST /tasks/{id}/pause` → `202 {task_id, state:"pausing"}` | SDK. 409 `task_not_running`. Keeps disk (not `/tmp`, `/dev/shm`), drops processes. Paused ≤ 7 days, then deleted with disk. |
| resume | `POST /tasks/{id}/resume` `[{timeout_seconds}]` → `202 {task_id, state:"resuming", expiry_pinned}` | SDK. 409 `task_not_paused` / `task_not_running`. Cold start: **start command is not re-run**. |
| snapshot | `POST /tasks/{id}/snapshots` `{name?}` → `{snapshot:{id,status:"creating"}}` | SDK. |
| stream | `GET /tasks/{id}/stream` (SSE `status` events) | SDK; unused. |

Statuses seen in SDK source/tests: `pending creating running pausing paused resuming stopping stopped error deleted`.
`wait_until_running` fails on `error deleted stopped stopping`.

Metadata: ≤ 32 keys, key `^[A-Za-z0-9_.-]{1,63}$`, value ≤ 256 chars, `source`/`task_name` reserved, set at launch only
(no update call exists). Lifetime: omit `timeout_seconds` → 24 h default that auto-renews; a value pins it and the sandbox
is **reclaimed** (not paused) at expiry.

## Commands (SDK + Docs)

- `POST /tasks/{id}/executions` `{command, wait:true, wait_timeout_seconds:1..25}` → `200` finished, or `202`
  (`accepted`) with `status:"running"` when the wait ended first. `wait:false` returns at once (`202`).
- Response fields: `execution_id` (or `id`), `status` (`pending running cancelling` = unfinished; `succeeded failed
  cancelled` final), `exit_code` (null until finished), `stdout`, `stderr`, `stdout_truncated`, `stderr_truncated` (each
  stream capped at 1 MiB).
- `GET /tasks/{id}/executions/{eid}` polls; `POST /tasks/{id}/executions/{eid}/cancel` cancels (`202`).
- Commands run as the image `USER` (or root) in `WORKDIR`; `sudo` available; no Docker.

## Files (SDK)

- Upload: `POST /tasks/{id}/files?path=<abs>` multipart field `file` → JSON list. ≤ ~500 MB (413 above).
- Download: `GET /tasks/{id}/files?path=<abs>` → raw bytes, `Content-Disposition: ...filename=`.
- Paths must be absolute without `.`/`..` segments.

## Snapshots (SDK)

`PATCH /snapshots/{id}` `{name}`, `DELETE /snapshots/{id}` → `202 {snapshot_id, status:"deleting"}`. Launch from one with
`snapshot_id` (same Agent only).

## Exposed ports / endpoint URL (Guess)

`endpoint_url` is "the data-plane URL once running" (may be empty briefly after `running`). Neither SDK nor docs say how
an Agent's `ports` map to URLs. The adapter therefore builds the noVNC link from a template,
`FLUFFYBOT_AGENTBOX_DESKTOP_URL` (placeholders `{endpoint}`, `{host}`, `{port}`, `{id}`), defaulting to
`{endpoint}/vnc.html?autoconnect=1&resize=scale`, i.e. it assumes the endpoint routes to the Agent's exposed port 6080.
It also honours a per-port URL if the task payload carries one (`ports`/`endpoints` entries with `port: 6080` and a `url`).
Verify against a live sandbox and set the template accordingly.
