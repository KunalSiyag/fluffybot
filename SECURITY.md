# Security Policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems.

Use the repository host's private vulnerability reporting where it is enabled (on GitHub: the repository's
**Security** tab, then **Report a vulnerability**); the report stays visible only to you and the maintainers until a
fix is published. Otherwise send the maintainers a private message.

Include what you found, how to reproduce it, and the version or commit you tested. Never include a real GMI API key,
token or password in a report.

You'll get a response as soon as possible, normally within a few days.

## Scope notes for researchers

- **The server binds 127.0.0.1 only.** In the FluffyBot server image the only listener the network may reach is the edge
  on port 8080 (`deploy/fluffybot/Caddyfile`). Anything that makes the server reachable from off-machine without a
  signed-in session, lets one bot reuse another turn's capability, or lets a local *unprivileged other user* drive it
  is a vulnerability.
- **A FluffyBot belongs to one GMI account.** The server accepts a GMI API key only from the account that runs it
  (`server/gmi-auth.ts`). Signing in with a key from any other account, reaching another person's FluffyBot or its data,
  or reading a FluffyBot's home through the handover and backup paths (`server/fluffybot-handover.ts`,
  `server/fluffybot-home-backup.ts`) without a key of its account, is a vulnerability.
- **Loopback trust.** Packaged desktop builds allow anonymous loopback reads, but public mutations require either the
  desktop's private per-launch capability or a paired session; built-in agent integrations use narrower per-turn
  capabilities. On a hosted or shared workspace (service loopback trust, see `docs/self-hosting.md`) a session-less
  loopback caller, which includes every bot's shell, may use only the routes in `SERVICE_ALLOW`
  (`server/request-auth.ts`); reaching an admin route or approving a card that way is a vulnerability. Known and
  documented, not yet closed: that caller keeps the Slack worker's guarded routes, so a bot's shell can post into an
  existing Full-access thread, or open one while shared Full access is on, and get Full-access work done without a
  card.
- **Secrets are write-only.** API keys live in `~/.fluffybot/config.json` and are write-only through the API
  (`configured` booleans out, never values). Any path that echoes a stored secret back (an API response, an SSE event,
  a log line, argv visible in `ps`) is a vulnerability. So is a GMI key, Discord token or VNC password that reaches a
  log, a public URL or a process that does not need it.
- **The permission broker is the consent layer.** Agents run real CLIs (`claude`, `codex`) with the user's own
  privileges. Bypasses of the broker (approving without a user decision, spoofing the broker socket) are
  vulnerabilities unless that bot is explicitly set to **Full access**. Full access is a standing user decision to
  approve provider permission requests; it must never answer questions or silently broaden product-level
  confirmations such as credentials, routines, skills, or peer communication.
- **A bot's cloud computer.** The desktop view is served inside the owner's session. Viewing or controlling a bot's
  computer without that session is a vulnerability.
- **No shell strings.** Spawning must never route user-influenced strings through a shell. Report any `shell: true` /
  `cmd.exe` string-building you find.
