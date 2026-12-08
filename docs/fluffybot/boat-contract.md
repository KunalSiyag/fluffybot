# Boat API subset the server uses

Source of truth: `server/boat.ts`, `server/boat-deletion.ts`, `server/boat-relay.ts`, `server/included-services.ts` and the
`server/boat*.test.ts` fakes. This is what `server/agentbox/adapter.ts` and `server/instabox/adapter.ts` must answer (routing
and the token check are shared in `server/agentbox/adapter-serve.ts`). Nothing else in `server/` talks to Boat
directly: `routes/computer-usage.ts`, `computer-frames.ts`, `cloud-computer-tools.ts` and `index.ts` only call the exported
functions of `boat.ts`.

## Transport

- Base URL: `account.api ?? boatProviderApi()`; `boatProviderApi()` = env `FLUFFYBOT_BOAT_API` or `https://boat.dev/api/v1`.
  Tests use a base ending in `/api/v1`; the adapter accepts paths with or without that prefix.
- Every request: `authorization: Bearer <cfg.box.token>`, `content-type: application/json` (also on GETs).
- `relayPath`/`relayBody` only rewrite for an *included* credential whose base ends in `/api/box/v1` (legacy `/boxes`
  dialect). An own token pointed at `FLUFFYBOT_BOAT_API` is never rewritten, so the adapter speaks plain v1 only.
- Response JSON is parsed leniently (`res.json().catch(() => null)`). `ok` = `res.ok && body.ok !== false`.
- Error bodies read: `body.message` (shown to people), `body.error.code` or `body.code` (`/^[a-z0-9_]{1,64}$/`),
  `body.error.details.billingUrl` (402), `body.error.details.maxTtlSeconds` (trial).
- Status codes branched on: 401/403 (bad key), 402 (plan), 404/410 (proved absent), 409 (`idempotency_in_progress` on
  create; a racing wake on resume), 429 (rate limit), >=500 (retry/transient).
- Request timeouts are client-side only (`AbortSignal.timeout`): 20 s reads, 45 s create, 30 s desktop, commands
  `timeoutMs` (default 120 s, 60 s screenshot, 5 s browser quiesce). The provider is never told the timeout.

## Ids and names

- Sandbox id must match `^bx_[23456789abcdefghjkmnpqrstuvwxyz]{8}$` or list/find/inspect treat the row as corruption.
- Names: current `fluffybot-<sha256(envId)[0:12]>-<botId prefix ≤8>-<sha256(botId)[0:6]>`; legacy `fluffybot-<prefix>-<hash6>`.
  A bot's computer is found **by name in LIST**; the name is set by `PATCH` right after create (v1 create takes no name).
  Identity checks require `1 ≤ name.length ≤ 100`, no CR/LF, and the GET id equal to the requested id.
- Deletion operation id must match `^bdop_[a-f0-9]{32}$`.

## States

`init provisioning provisioned cloning ready idle running archiving archived error cancelled removing` (anything else is
shown as `unknown`).

- READY = `idle | ready | running` (attach, run commands, desktop).
- SLEEPING = `archived | archiving` (UI "asleep"; `waitReady` POSTs `/resume` on `archived`, waits on `archiving`).
- TERMINAL = `error | cancelled` (never used again; `findBoat` skips them). `cancelled` on GET = absent.
- Anything else (`provisioning`, ...) = starting; `waitReady` keeps polling every ≤2.5 s for up to 90 s.

## Endpoints

| # | Method + path | Request | Response the server reads | Used by |
|---|---|---|---|---|
| 1 | `GET /sandboxes?limit=200[&cursor=c]` | — | `200 {ok, sandboxes:[{id,name,state}], pageInfo:{nextCursor: string|null}}`. Cursor ≤4096 chars, never repeated; ≤10 pages. 401/403 → key rejected; 429. | `findBoat`, `listManagedBoats` |
| 2 | `GET /sandboxes?limit=1` | — | `res.ok` only; 401/403 = rejected token. | `verifyToken` (Settings) |
| 3 | `GET /sandboxes/{id}` | — | `200 {ok, sandbox:{id,name,state,desktopAvailable?}}`; `404`/`410` = absent; `state:"cancelled"` = absent. | `waitReady`, `inspectBoatIdentity`, `findBoat` cache, create recovery |
| 4 | `POST /sandboxes` | headers `Idempotency-Key: <uuid>`; body `{ttlSeconds: 28800, noEnv: true}` (trial retry: smaller ttl, new key) | `2xx {ok, sandbox:{id,state}}` (Boat answers 202). `409 {error:{code:"idempotency_in_progress"}}` retried 3×; `5xx` retried once with the same key; `402` billing; `trial_auto_stop_required`. Same key must return the same sandbox. | `provisionBoat` |
| 5 | `PATCH /sandboxes/{id}` | `{name}` | `res.ok`; failure → server deletes the new sandbox. | `provisionBoat` |
| 6 | `POST /sandboxes/{id}/stop` | — | `res.ok`; else `boatErrorMessage`. Boat: → `archiving` → `archived`. | `sleepBoat`, `sleepManagedBoat` |
| 7 | `POST /sandboxes/{id}/resume` | — | ok; `409` = wake already under way (ignored); other `<500` throws; `5xx` retried next poll. | `waitReady` |
| 8 | `DELETE /sandboxes/{id}` | header `X-Ascii-Confirm-Delete: <id>` | `404/410` = already gone; `2xx {ok, operation:{id,kind:"sandbox",targetId,status,stage?}}`; anything else → deletion marked blocked. | delete paths, provision cleanup |
| 9 | `GET /deletion-operations/{opId}` | — | `200 {ok, operation:{...}}` same shape; non-ok → fall back to GET #3 (404 there = done). | deletion reconcile |
| 10 | `POST /sandboxes/{id}/commands` | `{command}` (≤ ~4 KB wrapped shell) | `{exitCode, stdout, stderr}`; `ok = res.ok && exitCode === 0`. Synchronous; must answer within the caller's timeout. | `runCommand` (bot tools, screenshot, console, quiesce) |
| 11 | `POST /sandboxes/{id}/desktop?vnc=1` | — | `{desktopUrl}` or `{provisioning:true}` (re-polled every 3 s for 60 s); anything else breaks to #12. | `mintDesktopUrl` |
| 12 | `POST /sandboxes/{id}/desktop` | — | `{desktopUrl}` or null (WebRTC fallback). | `mintDesktopUrl` |
| 13 | `GET /sandboxes/{id}/artifacts?path=<abs>` | — | raw bytes, `content-length` ≤ 8 MiB; non-ok → #14. | `readFileBase64` (screen frames) |
| 14 | `GET /sandboxes/{id}/files?path=<abs>&encoding=base64` | — | `{ok, content:<base64>}`. | `readFileBase64` fallback |

Deletion operation semantics (`boat-deletion.ts`): `status ∈ pending|processing|blocked|completed`; `completed` retires the
journal; `blocked` with stage `removing|waiting_for_uploads|waiting_for_restore|retrying|completed` counts as done;
`kept_for_newer_snapshots` is reported to the person. A dropped/unknown operation is safe: the server falls back to a direct
GET of the sandbox, where 404/410 is the only completion proof.

## Not used by the server

Forks, snapshots, named snapshots, stream tokens, env (`noEnv: true` always), ports, file writes. Commands carry no
timeout, cwd or env. The adapter adds `PUT /sandboxes/{id}/files?path=` (JSON `{content, encoding:"base64"|"utf8"}`) as an
extension for tooling; the server never calls it.
