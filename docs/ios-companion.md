# Phone companion architecture

The companion is the part of the desktop app that lets a paired device reach the FluffyBot instance running on your
computer: a sidecar (`companion/`) with its own pairing, a default-deny list of routes, and an optional hosted HTTPS
route. The computer remains the only machine that persists agent processes, credentials, SQLite data, transcripts, and
computers. A device trusts a computer by scanning the QR code shown in desktop **Settings → Remote access**.

## Status in FluffyBot

- The sidecar, its desktop controls and the server routes on this page are in this repository.
- The native iPhone and Android clients this sidecar was designed for are not in this repository, and FluffyBot ships
  none. Where this page says "the phone" or "a native client", it describes the contract such a client follows.
- FluffyBot's own phone app is `apps/phone` (Expo). It does not use the sidecar: it signs in to a FluffyBot server
  directly, with a GMI key or a pairing link ([apps/phone/README.md](../apps/phone/README.md)).
- The hosted HTTPS route needs the account service in `cloudflare/control-plane`. FluffyBot runs none
  (`FLUFFYBOT_CONTROL_PLANE_URL` is unset), so pairing works over the same Wi-Fi or Tailscale until you run one.

The computer must be running FluffyBot and must not be asleep. Desktop
**Settings → Remote access** offers an off-by-default **Keep this computer awake**
switch that prevents system sleep while device access is on; the display may
still turn off. A sleeping or powered-off computer cannot receive phone
requests or run its local routines, including through the optional hosted
transport.

## Runtime architecture

```text
 phone (pairing trust in its keychain; credential plaintext only while editing)
       │                         │
       │ trusted LAN/Tailscale   │ optional hosted HTTPS
       ▼                         ▼
 sidecar :8810          Cloudflare Tunnel (outbound connector)
                                 │
                                 ▼
                        guardian gateway 127.0.0.1:8812
                                 │ exact per-launch socket/pipe
                                 └──────────────┐
                                                ▼
 companion sidecar (pairing auth, default-deny allowlist,
 response/SSE scrubbing, authenticated endpoint refresh;
 credential ciphertext only)
            │ loopback only
            ▼
 FluffyBot harness :8799
   HTTP API + event stream
   agent processes and approvals
            │ private Electron utility-process channel
            ▼
 OS-encrypted desktop credential store
            │
            ▼
 SQLite message store + local configuration
```

There are three deliberately separate trust surfaces:

| Surface | Bind | Purpose |
|---|---|---|
| Harness | `127.0.0.1:8799` | Existing app API; remains loopback-only |
| Companion | `0.0.0.0:8810` | Paired native devices; authenticated and allowlisted |
| Companion control | `127.0.0.1:8811` | Start pairing, cancel pairing, list devices, revoke |
| Hosted gateway | `127.0.0.1:8812` | Guardian-owned route to one exact sidecar generation |

The desktop app owns the sidecar lifecycle through
`electron/companion.mjs`. The renderer only receives narrow IPC operations; it
does not fetch the control port directly. Every control route needs a token
the app makes for each sidecar launch and hands over Electron's private port,
so a page served from `127.0.0.1:8811` itself, as a bot's browser could open
it, cannot start pairing or change a device's access. A standalone sidecar
prints its pairing page link with that token.

## SQLite compatibility

SQLite does not move onto the phone. It is an implementation detail behind the
harness API:

- `server/message-db.ts` and `server/store.ts` persist and page transcripts.
- The phone asks for `GET /api/bots?messages=50` and
  `GET /api/threads/:threadId/messages?before=…&limit=50`.
- SQLite ordering and cursors are therefore tested at the server boundary.
- A storage migration may change the bytes on disk without changing the app.
  If an API payload changes, regenerate the fixtures with
  `node scripts/capture-companion-fixtures.mjs` and review the diff.

The sidecar keeps its device registry in `~/.fluffybot/devices.json`. That is
security state owned by the network boundary, not transcript data, so it does
not belong in the message database.

## Connectivity

### Same Wi-Fi

The QR code is still the primary path on the same Wi-Fi. If it is unavailable,
the user can open **Other ways to connect** and choose a nearby computer or
enter the address shown in desktop Settings → Remote access. Nearby discovery does not
run until the user opens that fallback.

Nearby discovery uses Bonjour and direct LAN traffic. Use it only on a network
you trust.

Choosing a nearby computer or manually entering a LAN address is therefore an
explicit fallback. Once the app is using a hosted or Tailscale route,
automatic reconnection stays within those protected transports. Moving back to
direct LAN requires choosing that computer or address again.

### Tailscale

Tailscale is an optional route away from home and on Wi-Fi networks that
isolate clients. In desktop **Settings → Remote access**, the primary card remains
**Secure HTTPS pairing — Recommended**. The separate **Tailscale pairing**
card is only for people who already use Tailscale. Install or open Tailscale
on both devices, sign in to the same tailnet, leave MagicDNS enabled, and
choose **Turn on device access & check** followed by **Pair over Tailscale**.
That first action explicitly starts Remote access so the phone has a listener
to reach. FluffyBot then places the computer's MagicDNS name in that
dedicated QR; it never silently replaces the default hosted HTTPS route.
Manual entry remains available as a fallback.

The URL is still `http`, but the path is encrypted and authenticated by
WireGuard inside the tailnet. Use the MagicDNS name rather than the
`100.64.0.0/10` address: iOS App Transport Security exceptions are domain-based,
so a native iOS client can allow insecure HTTP only for `ts.net` subdomains.

Tailscale is optional. The direct path does not use a FluffyBot-operated
relay or create a cloud copy of local transcript data.

### Optional hosted HTTPS

In desktop **Settings → Remote access**, **Use your phone anywhere** accepts a
passwordless email code and provisions one HTTPS address for that computer.
This desktop sign-in is only for hosted HTTPS. The phone never signs in; it
trusts the computer through the same pairing QR. Nearby, manual, and Tailscale
connections continue to work without an account.

The desktop runs an outbound connector to Cloudflare, so no inbound router
configuration or Tailscale installation is required. The hosted address is
included in a pairing invitation only after it is ready. The default setup
waits for that HTTPS address instead of silently substituting Tailscale;
Tailscale pairing remains an explicit choice in its own optional card.

The address is held only while something needs it. The desktop creates it
when you sign in, choose Retry, or start pairing (a few seconds under the
"Creating secure remote access" spinner), keeps it while any phone or desktop
is paired, and gives it back one to four hours after Remote access shows
nothing paired and no pairing open. The next pairing gets the same address
back. If no HTTPS address is free, the panel says when to try again, and
Wi-Fi or Tailscale pairing still works.

Cloudflare terminates and proxies the encrypted connection to the connector.
The FluffyBot control plane stores account and installation metadata plus
opaque tunnel/DNS identifiers in D1, but not bots, transcripts, approvals,
screen frames, pairing tokens, or connector tokens.

The connector does not point at the reusable LAN port. Electron launches one
private sidecar socket (or Windows pipe) and a guardian that owns both the
fixed loopback gateway and `cloudflared`. If Electron or that sidecar exits,
the guardian first makes forwarding unavailable, confirms the connector is
dead, and only then releases the gateway. Another process that later binds a
local port cannot inherit the public route.

The hop from this computer to Cloudflare runs on the home upload,
uncompressed, so the sidecar gzips JSON replies of 1 KB or more on that
private socket when the phone accepts gzip. The event stream, file downloads
and the LAN port are sent as they always were.

## Pairing and device security

1. On the computer, open **Settings → Remote access** and choose **Pair a phone**. The app
   starts device access as part of setup.
2. On the phone, scan the QR.
3. Confirm the computer name and the displayed transport — **HTTPS connection**,
   **Tailscale connection**, or **Trusted local connection**. The phone stores
   its trust in its keychain; no account is required on the phone. A camera QR
   also pins that computer's public credential-encryption key. Manual and old
   pairings can still chat, but must scan a fresh QR before entering a key on
   the phone.
4. If scanning is unavailable, open **Other ways to connect** for a nearby
   computer, manual address, or six-digit code.
5. Revoking the phone on the computer removes its access and lets it pair again.

A client can hold several pairings; each computer has its own credential, and removing one computer removes only
that credential from the phone.

The computer must remain awake with FluffyBot running for chats, approvals, and
routines to work, including through hosted HTTPS or Tailscale.

After pairing, the phone periodically reads the authenticated, sidecar-owned
`GET /api/companion/endpoints` snapshot. This lets an existing phone learn a
new hosted address—or its withdrawal—without another pairing ceremony. The
route never reaches the harness and returns only the computer name plus a
bounded list of connection origins.

A FluffyBot account is not required for nearby, manual, or Tailscale
connections. Only the desktop owner signs in when enabling the optional hosted
HTTPS route; the phone always uses the same QR trust flow.

### Secure credential entry

A native client takes the value in a password field, so the person can fill it from the phone's own password
manager. The client does not enumerate a vault, receive a provider token, or save the entered value.

The packaged desktop creates one stable P-256 recipient key pair and keeps the
private JWK inside its operating-system-encrypted credential document. Only the
65-byte uncompressed public point is added to a camera QR. The phone validates
and pins that point with the connection; manual and older pairings remain fully
usable for chat but cannot submit a credential until they scan a fresh QR.

Credential submission is enabled only while the phone is using hosted HTTPS or
a Tailscale route. Local and Bonjour chat pairing still work as before, but
their cleartext HTTP transport would expose the reusable device token to anyone
who could observe that Wi-Fi network, so the app directs the user to finish the
credential request on the computer instead.

Each submission uses RFC 9180 base-mode HPKE with P-256/HKDF-SHA256/AES-GCM-256
and authenticates this exact newline-separated context:

```text
fluffybot-phone-credential-v1
<key id>
<authenticated companion device id>
<bot id>
<thread id>
<message id>
<credential target>
<one-time request key>
```

The companion replaces any caller-supplied device header with the identity of
the bearer token it authenticated. The harness accepts only an allowlisted
target on the exact pending card, opens the ciphertext through its private
Electron channel, and waits for the encrypted desktop store and live config to
commit before it marks the card complete. Replays are idempotent; moving a
ciphertext to another device, bot, task, card, target, or computer fails
authentication. The native field is cleared immediately after local
encryption. If the response is interrupted, the app retains only that exact
ciphertext in memory and reuses it for Retry, so HPKE randomness cannot turn a
network retry into a second credential write. Nothing is persisted on the
phone. Development servers deliberately have no recipient key and fail closed
instead of advertising an unusable secure-entry route.

The device-facing socket rejects browser `Origin` headers before reading a
token. Its route policy in `companion/src/routes.ts` is default-deny: a new
harness route remains unreachable until it is deliberately added.

Allowed in the first release:

- Read the fleet, rooms, instances, configuration status, and transcripts.
- Fetch settled screen images and opt into live screen frames.
- Request a fresh interactive cloud-desktop viewer only when the computer
  owner has enabled that capability for this specific paired phone.
- With the same capability, fetch a still of a bot's Local VM
  (`POST /api/bots/:id/local-computer/screenshot`). The app always passes the
  conversation's `threadId`, so the harness answers 409 for a conversation
  that is not on the Local VM. This reads a picture; it cannot start, stop,
  remove the VM. Like the desktop panel's preview, each capture
  counts as use of the VM, so an open computer view keeps it from being
  reclaimed as idle; leaving the view or backgrounding the app stops that.
- With the same capability, drive the Local VM: take the bot's computer under
  a device control lease (`POST /api/bots/:id/computer/control`), then
  `POST /api/bots/:id/local-computer/join?controlLeaseId=…`. The harness answers
  that only for a loopback caller, only for a conversation on the Local VM,
  and only to the lease that holds the computer. The sidecar rewrites the
  loopback noVNC address into its device-scoped relay path, then asks the
  harness every few seconds whether that lease still holds
  (`action: "check"`, read-only) and closes the relay when it does not. The
  phone speaks RFB over the relay. Hand back closes the viewer and releases
  the lease, and so does backgrounding the app.
- A phone paired with the server directly (`fluffybot serve` behind
  Tailscale Serve or a tunnel, no sidecar) drives the Local VM the same way,
  but the join answers it with the server's own authenticated desktop proxy
  (`/api/desktop-viewer/local/<target>/websockify`), bound to its control
  lease, and the VNC password; never the loopback address. The proxy re-checks
  the lease and the session every few seconds and closes the socket when
  either lapses; hand back closes it at once. Computer access is the pairing's
  scope: Full access (`fluffybot pair`) may, chat-only (`--client`) is
  answered 403 and the app shows computer access as off.
- Phone control requires per-bot Local VMs. Shared and pool modes are refused
  on both connection paths until a viewer can reserve its desktop against
  other bots; a control hold on one bot alone cannot do that. Stills remain
  available in every mode.
- Send messages, interrupt bots, answer approvals/questions, and mark chats
  read.
- Create a basic bot.
- Submit a supported pending credential card as an RFC 9180 HPKE envelope
  bound to the authenticated device, bot, task, message, request, and target.
  Only the paired packaged desktop's embedded server and Electron private
  process channel receive the private key or plaintext; the sidecar, hosted
  relay, chat transcript, and SQLite store see ciphertext or status only.

The write surface uses purpose-built `read` and `always-allow` endpoints. The
general bot and room `PATCH` endpoints are not reachable through the sidecar.
An always-allow request succeeds only when its server-issued key is still on a
pending approval for that bot, so possession of a device token is not enough
to invent a broad execution grant.

Intentionally refused:

- Reading credentials, arbitrary credential targets, and general provider
  configuration. The only credential write is the exact pending-card envelope
  above, and it feeds the existing desktop OS-encrypted save path.
- Pairing, device revocation, or companion lifecycle control.
- Local VM lifecycle, webhooks, connectors, routines, team import/export, and
  internal peer-agent routes.
- Cloud computer provisioning, sleep, shell execution, and screenshot APIs.
  The phone receives only the fresh `join` viewer URL, never the provider key.
- New harness routes that have not been reviewed for device access.

## Stream and state model

On connection, the server sends a `hello` frame containing a cursor and whether
the requested gap was replayed. The client:

1. resumes from its last `<streamId>:<seq>` cursor;
2. folds replayed and live frames when the gap is available;
3. hydrates the newest page of each visible conversation when it is not; and
4. paginates older transcript pages on demand.

Unknown message and frame kinds degrade safely instead of failing an entire
response, and one malformed fleet record does not hide every healthy chat.
Screen frames are off by default and enabled only while a computer view is
visible. Backgrounding keeps the stream for only the short grace period the
phone's system allows, then closes it; foregrounding reconnects from the saved cursor. A hello
cursor is committed only after a cold hydration succeeds; replayed streams
advance it one folded frame at a time, so a disconnect during recovery cannot
skip the remaining gap.

## Phone apps as bot tools

The phone registers the apps it allows with `PUT /api/phones/self`. Behind the sidecar it is identified by the companion header; on a Cloud home it uses its own session. It long-polls `GET /api/phones/self/jobs` (20 s), leases a job with `POST /api/phones/self/jobs/:id/lease`, and answers with `POST /api/phones/self/jobs/:id/result`, sending `{ ok: true, result }` or `{ ok: false, error, code }`. Results over 256 KB are refused as `too_large`. The SSE frame `{ kind: "device.job", phone, id }` tells an open app to poll now.

Bots see these apps as `PHONE_*` tools through the `device` MCP kind. Reads run silently and writes show up as activity rows. A send opens a sheet on the phone and goes only when the person taps Send there; FluffyBot adds no card of its own. A turn that came from the phone does phone things on the phone; a turn at the computer works the usual way and changes the phone only when the person names it. Only the owner's phone is reachable, so team Clouds never expose it. The contract fixture `server/testing/fixtures/phone-jobs.json` is what the phone apps copy into their own test fixtures.

## A bot's MCP servers

The bot panel's Apps page reads `GET /api/bots/:id/mcp-servers`. It answers `{ servers: [{ name, enabled, on, offFor? }] }`
for every bot's servers and the bot's own, in the order MCP server settings list them. `enabled` is the switch in
those settings. `on` is the bot's switch: the server is enabled and in the bot's `mcpServers` list (no list means
every enabled server). `offFor: true` means the server doesn't start for this bot. A bot that doesn't exist is a 404.
Like the bot's overview it needs the admin scope, so a Team Cloud member's session is refused whichever bot it names.
`GET /api/mcp/servers` stays closed to phones, since it carries each server's command, arguments and address.

## Source layout

```text
companion/
  src/routes.ts       device-facing allowlist
  src/devices.ts      pairing and token registry
  src/proxy.ts        HTTP/SSE forwarding and scrubbing
  src/origin.ts       private per-launch hosted origin listener
  src/control.ts      loopback-only control plane
  src/mdns.ts         Bonjour advertisement
```

## Verification contract

The merge gate for this feature is:

```sh
pnpm typecheck
pnpm test
pnpm build:companion
pnpm check:electron
```
