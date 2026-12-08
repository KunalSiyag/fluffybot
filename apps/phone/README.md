# FluffyBot phone

The FluffyBot app for iPhone and Android: your bots, their chats and their cloud computers, built natively in Expo. It runs in Expo Go (SDK 58) with no development build.

## Run

```sh
cd apps/phone
npm install
npx expo start
```

Scan the QR code with the iPhone Camera app, or from Expo Go on Android. This folder is outside the root pnpm workspace and keeps its own `package-lock.json`.

On a real iPhone, Expo Go opens the project only when it and Expo's tools on your computer are signed in to the same Expo account: run `npx expo login` here once, and sign in to Expo Go from its account icon.

To use the app with no laptop running, open it from your FluffyBot server instead: the FluffyBot image serves it to Expo Go at `exps://<your deployment's address>`, for the Expo account the FluffyBot was started for (docs/fluffybot/DEPLOY.md, step 5).

Checks:

```sh
npx tsc --noEmit
node --experimental-strip-types scripts/test-computer.mts
node --experimental-strip-types --test scripts/test-map.mts scripts/test-links.mts scripts/test-storage.mts scripts/test-discovery.mts scripts/test-sign-in.mts
node --experimental-strip-types scripts/gen-novnc.mts --check
```

Fluffy is drawn once, in `shared/fluffy.ts` at the repository root; `node --experimental-strip-types scripts/gen-fluffy.mjs` (run there) rebuilds this app's copy, `src/mascot/fluffy.generated.ts`, and the logo files. `scripts/gen-novnc.mts` rebuilds the bundled noVNC viewer.

## Sign in once

Paste your GMI API key once. When Expo Go loaded the app from your own FluffyBot, the app signs in there. Otherwise it finds the FluffyBot running in your GMI account, or starts one there when you have none (`src/gmi-fluffybot.generated.ts`, a copy of `shared/gmi-fluffybot.ts`); GMI bills your account while it runs. It redeems the key for a session, and keeps the session and key in the device keychain (`expo-secure-store`). When a redeploy moves the address or the session ends, the app finds your FluffyBot again and signs back in by itself. When your FluffyBot is no longer running, the sign-in screen offers **Start my FluffyBot** with the saved key, so there is nothing to type. A pairing code or QR from the desktop app works too, keeps a saved key, and stays on the server it paired with; that sign-in cannot recover by itself and may be client-only.

No network, an error page or a box GMI is restarting never signs the phone out: the inbox shows **Reconnecting…** and tries again, waiting 2 s, then twice as long each time up to a minute. Only the server's own 401 for `/api/auth/session` ends a session. A key phone gives up only when GMI lists no running FluffyBot, or GMI or the FluffyBot refuses the key, three times in a row over more than two minutes; only a refused key is deleted. **Account → Sign-outs on this phone** counts every sign-out by reason since the log began and shows forced sign-outs per week and the latest five; the log keeps the latest twenty (`src/sign-outs.ts`, AsyncStorage `fluffybot.sign-outs.v1`).

## Screens

- **Inbox:** your Chief of Staff on top when you have one, then every bot and group chat by latest activity, with each bot's Fluffy, previews, unread dots and working state; search and pull to refresh. **+** makes a bot (colour, name, its instructions, or a preset) or a group chat; touch and hold a row to pin, hide or delete; the apps button opens connected apps.
- **Group chats:** several bots in one conversation. Pick who answers (everyone, only @mentioned bots, FluffyBot picks, or a lead bot), @mention bots to bring them in (a bot that mentions another hands over, one hop), turn on **Team goal** to let a lead bot assign turns until the goal is done, pause a bot, and edit members and shared instructions.
- **Chat:** Markdown replies with copyable code, live typing as the bot writes, its thinking (collapsible "Thought for 6s"), tool steps grouped as "Worked for 12s · 4 steps" with spinners while they run, a working line with timer and current step, approval and question cards, Stop, and photo, camera and file attachments.
- **Bot page:** edit name, role and description; Instructions (what the bot follows in every chat, which it also updates itself when you correct it, shown in the chat with an Undo); Library; Computer with its live state; Routines; Permissions; Model (any signed-in engine, with effort, for this chat or the bot); Chief of Staff; Add to Slack when the server offers it; the bot's chats and New chat; notifications; share a chat as Markdown; pin and delete (Fluffy, the built-in bot, can only be hidden).
- **Computer:** the bot's cloud desktop in a bundled noVNC viewer whose socket is a native WebSocket carrying this phone's session, so no web page or second sign-in is involved. View-only by default; **Take control** pauses the bot until **Give back**. Wake, set up, snapshots and sleep.
- **Library:** images and files from the conversation, with download and share, and recently changed paths.
- **AI providers:** sign in to Claude, Codex, Kimi and other plans (device codes, Claude's paste-code, browser sign-ins), install engines on the server, and add, test or remove API keys (Anthropic, OpenAI, GMI, xAI, OpenRouter and more).
- **Account:** usage this month (cost or tokens, plan windows when a Claude, Codex or Grok plan is signed in), vault logins, connected apps and plugins, time zone, bot computers, devices and pairing codes, sign out.

Settings that the server keeps for admins show a note on a client-only sign-in instead of failing.

## How live chat works

`GET /api/events` (SSE with the Bearer token, resumed from the `hello` cursor) carries `runtime` frames. `content.delta` frames build the live reply and the thinking text; `item.completed` and the stored `message` frame replace the live bubble without a flicker; `turn.progress` and `item.started` drive the working line; tool calls arrive as `activity` messages whose `tool.ok` is set when they finish. `bot` frames carry each chat's `busy`, `activity` and `turnStartedAt`.

## Server API used

All calls send `Authorization: Bearer <token>`; JSON calls send `content-type: application/json`.

| Purpose | Endpoint |
| --- | --- |
| Find or start the FluffyBot | `GET https://api.gmi-serving.com/v1/agents/tasks` with the GMI key, then `POST …/deployments` and `POST …/deployments/:slug/tasks` when there is none |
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
