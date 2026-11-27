# FluffyBot plan

FluffyBot is our own Grok-bot-style product. FluffyBot (Apache-2.0) is the base layer; we borrow the best ideas from
OpenDots (MIT) and our remote-dev container. Inference and compute run on GMI Cloud.

## Decisions

- **Base:** fork of FluffyBot, remote `upstream`. `enterprise/` removed (source-available licence).
  Keep new code in new files so upstream merges stay cheap. "FluffyBot"/"FluffyBot"/mascot are trademarks: rebrand
  before shipping.
- **Inference:** GMI via the built-in `openai-compat` driver: `OPENAI_COMPAT_URL=https://api.gmi-serving.com/v1`,
  `OPENAI_COMPAT_MODEL=x-ai/grok-4.5`. No code change.
- **Phone UI = Discord bridge:** separate process holding a `fluffybot pair --client` session token.
  Discord message -> `POST /api/bots/:id/messages/guarded`; replies/cards from `GET /api/events` (SSE);
  card buttons -> `POST /api/threads/:id/respond`. Port owner/public split, rate limit and signed live links from
  `harvest/opendots/src/{discord-channel,live-session,live-routes,url-guard}.ts`.
  Commands: `/ask /status /stop /approval-mode /computer-mode /screen /live /sleep`. Remote bots default to approval
  mode **Ask**; `FLUFFYBOT_LOOPBACK_TRUST=service`; never expose :8799.
- **Computer = GMI Agentbox sandbox:** new `agentbox` backend mirroring `server/boat.ts` (launch, exec with async
  polling past the 25 s cap, files, pause when idle, resume, launch from snapshot). No TS SDK: thin REST client.
  Add `"agentbox"` to `CloudBackend` (`shared/wire.ts`) and `RemoteComputerProvider` (`server/routes/config.ts`).
- **Control modes:**
  - `pixel` (default, always available): existing `CLOUD_COMPUTER_TOOLS` — screenshot, click/move/drag/scroll,
    type_text, key_press, open_url, exec.
  - `desktop` (only when asked: `!desktop` message prefix, `/computer-mode`, or bot setting): pixel tools **plus**
    agent-desktop tools `desktop_snapshot / desktop_find / desktop_act / desktop_wait` in `server/desktop-tools.ts`.
    Falls back to pixel tools inside the turn when the accessibility tree is empty. agent-desktop `SKILL.md` is added
    to the prompt only in this mode. Hook: `tools/list` + `tools/call` in `server/cloud-computer-tools.ts`.
  - Web pages stay on agent-browser (CDP), as agent-desktop recommends.
- **Sandbox image (`sandbox/`, from remote-dev-template):** move to **Ubuntu 24.04** (agent-desktop's ATK bridge aborts
  on 22.04); Xvfb + XFCE with xfwm4 compositing off; dbus session + at-spi2-core; Chromium with
  `--force-renderer-accessibility` and `ACCESSIBILITY_ENABLED=1`; `npm i -g agent-desktop`; wrapper so every `exec`
  inherits `DISPLAY`, `DBUS_SESSION_BUS_ADDRESS`, `XDG_RUNTIME_DIR`; noVNC port for `/live`. Drop code-server/opencode/
  Expo extras that a bot box doesn't need.

## Order

1. Fork, strip enterprise, GMI inference config. **(done)**
2. Discord bridge against a local server. **(done: `server/discord-bridge`, docs/fluffybot/DISCORD.md)**
3. Sandbox image + `agentbox` backend with pixel tools. **(adapter done: `server/agentbox`; image: `sandbox/`)**
4. `desktop` control mode with agent-desktop. **(done: `server/desktop-tools.ts`, `!desktop`)**
5. Deploy on GMI; rebrand. **(launcher + `--target fluffybot` + compose.fluffybot.yml, docs/fluffybot/DEPLOY.md; rebrand in
   docs/fluffybot/BRANDING.md)**

Verified locally with no keys: bridge (client token) → server → fake GMI tool call → approval card → adapter → fake
Agentbox ran `agent-desktop list-apps`; pixel turns offer no desktop tools. Still to verify with real keys: Agentbox
port-to-URL mapping for the live view, resume boot time, Discord on a phone.

## Known limits

Agentbox: shared egress IP (some sites block it), no Docker inside, 1 MiB stdout cap, paused sandboxes kept 7 days.
agent-desktop on Linux: terminal text unreadable, Electron apps need `--password-store=basic`, full-screen capture
fails under compositing.
