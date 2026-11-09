# Dotbox phone

The Dotbox app for iPhone and Android: your bots, their chats and their cloud computers, built natively in Expo. It runs in Expo Go (SDK 58) with no development build.

## Run

```sh
cd apps/phone
npm install
npx expo start
```

Scan the QR code with the iPhone Camera app, or from Expo Go on Android. This folder is outside the root pnpm workspace and keeps its own `package-lock.json`.

Checks:

```sh
npx tsc --noEmit
node --experimental-strip-types scripts/test-computer.mts
node --experimental-strip-types scripts/gen-novnc.mts --check
```

`npm run gen:mascot` rebuilds `src/mascot-data.generated.ts` from the desktop's mascot bodies and faces; `scripts/gen-novnc.mts` rebuilds the bundled noVNC viewer.

## Sign in once

Paste your GMI API key. The app asks GMI's agents API for the `dotbox` deployment's current endpoint, redeems the key there for a session, and keeps the session and key in the device keychain (`expo-secure-store`). When a redeploy moves the endpoint or the session is revoked, the app finds the server again and signs back in by itself. A pairing code or QR from the desktop app works too; that sign-in cannot recover by itself and may be client-only.

## Screens

- **Inbox:** the featured bot (the Chief, else your default bot), then every bot with its mascot, latest message, time, unread dot and working state; search and pull to refresh. **+** makes a bot (colour, body, name, or a preset); the apps button opens connected apps.
- **Chat:** Markdown replies with copyable code, live typing as the bot writes, its thinking (collapsible "Thought for 6s"), tool steps grouped as "Worked for 12s · 4 steps" with spinners while they run, a working line with timer and current step, approval and question cards, Stop, and photo, camera and file attachments.
- **Bot page:** edit name, title and description; Library; Computer with its live state; Routines; Permissions; Model; Add to Slack when the server offers it; the bot's chats and New chat; notifications; share a chat as Markdown; pin and delete.
- **Computer:** the bot's cloud desktop in a bundled noVNC viewer whose socket is a native WebSocket carrying this phone's session, so no web page or second sign-in is involved. View-only by default; **Take control** pauses the bot until **Give back**. Wake, set up, snapshots and sleep.
- **Library:** images and files from the conversation, with download and share, and recently changed paths.
- **Account:** usage this month (cost or tokens, plan windows when a Claude, Codex or Grok plan is signed in), vault logins, connected apps and plugins, time zone, bot computers, devices and pairing codes, sign out.

Settings that the server keeps for admins show a note on a client-only sign-in instead of failing.

## How live chat works

`GET /api/events` (SSE with the Bearer token, resumed from the `hello` cursor) carries `runtime` frames. `content.delta` frames build the live reply and the thinking text; `item.completed` and the stored `message` frame replace the live bubble without a flicker; `turn.progress` and `item.started` drive the working line; tool calls arrive as `activity` messages whose `tool.ok` is set when they finish. `bot` frames carry each chat's `busy`, `activity` and `turnStartedAt`.

## Server API used

All calls send `Authorization: Bearer <token>`; JSON calls send `content-type: application/json`.

| Purpose | Endpoint |
| --- | --- |
| Find the server | `GET https://api.gmi-serving.com/v1/agents/deployments/dotbox/tasks` with the GMI key |
| Sign in | `POST /api/auth/gmi {key}`, then `POST /api/auth/pair {code, label, attemptId}` |
| Who is signed in | `GET /api/auth/session`, `GET /api/config` (admin) |
| Bots and chats | `GET /api/bots?messages=50`, `POST /api/bots/:id/tasks/:threadId?messages=50`, `POST /api/bots/:id/tasks {select}`, `DELETE /api/bots/:id/tasks/:threadId` |
| Messages | `POST /api/bots/:id/messages {text, threadId, sendId}`, `GET /api/threads/:id/messages?limit&before`, `POST /api/bots/:id/read {threadId}`, `POST /api/bots/:id/interrupt {threadId, turnId}` |
| Attachments | `POST /api/attachments?uploadId` (images) or `POST /api/files?name&uploadId` (raw body), referenced as `<attached-image|file path name />` lines; `GET /api/attachments/:name` |
| Cards | `POST /api/threads/:id/respond` |
| Bot settings | `PATCH /api/bots/:id/profile`, `PATCH /api/bots/:id`, `POST /api/bots` (admin), `DELETE /api/bots/:id` (admin), `GET /api/bot-presets` (admin) |
| Computer | `GET /api/bots/:id/computer`, `POST …/computer/{control,join,provision,sleep,screenshot,viewer-close}`, `GET /api/desktop-viewer/cloud/:id` and its `/websockify` socket |
| Account | `/api/usage`, `/api/plan-usage`, `/api/auth/sessions`, `/api/auth/pairing`, `/api/connectors/*`, `/api/mcp/servers`, `/api/logins`, `/api/time-zone`, `/api/computers/*`, `/api/routines`, `/api/bots/:id/command-allowlist` |
| Engine sign-in | `GET /api/instances`, `POST /api/instances/:id/auth/{start,complete}`, `GET …/auth/status` |
| Live updates | `GET /api/events?screens=off` |
