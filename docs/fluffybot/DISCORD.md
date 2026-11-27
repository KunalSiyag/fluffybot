# FluffyBot on Discord

Discord is FluffyBot's phone interface. Mention the bot or DM it, watch it work, tap **Allow** or **Deny** when it needs you,
and get the answer, plus the last screen it saw, back in the thread.

The bridge (`server/discord-bridge/`) runs as its own process next to the FluffyBot server. It uses a **client-scope**
token, so it can chat, read conversations and answer approval cards. It can never change settings, create bots or reach
admin routes.

## How it behaves

| You do | FluffyBot does |
|---|---|
| `@FluffyBot find the cheapest flight to Goa on Friday` in a channel | Opens a Discord thread under your message, starts a FluffyBot conversation for it, and shows a live **Working** card with the current step |
| Reply in that thread | Continues the same FluffyBot conversation |
| DM the bot (owners only) | Same, in the DM |
| The bot wants to run a tool | An **approval card** with **Allow** / **Deny** buttons appears. Only owners' taps count |
| The bot asks a question | Its options appear as buttons, or you type the answer in the thread |
| Done | The reply, the last screenshot of its computer, and the Working card turns **Done** |

### Commands

| Command | What it does |
|---|---|
| `/ask prompt [desktop]` | Starts a new thread for a request. `desktop:true` turns on desktop control for it |
| `/new` | Starts a fresh FluffyBot conversation in this thread |
| `/stop` | Stops what FluffyBot is doing in this thread |
| `/mode control:screen\|desktop` | Sets how FluffyBot controls its computer in this thread (owners) |
| `/screen` | Shows what's on FluffyBot's computer right now (owners) |
| `/status` | Shows which conversation and mode this thread uses |

### Computer control modes

- **Screen (default):** screenshots plus mouse and keyboard. Always available.
- **Desktop:** adds agent-desktop's accessibility-tree tools (`desktop_snapshot`, `desktop_act`, …), so the bot reads apps
  as elements instead of guessing from pixels. Screenshots stay available as a fallback.

There are three ways to turn desktop mode on: start a message with `!desktop`, use `/mode control:desktop` for a whole
thread, or set `desktop:true` on `/ask`. The server decides per turn from the message that started it
(`server/desktop-tools.ts`), so typing `!desktop` in the web app works the same way.

### Who can do what

- **Owners** (`DISCORD_OWNER_IDS`) talk to the bot with the computer (`FLUFFYBOT_DISCORD_BOT_ID`), answer cards, use `/mode`,
  `/screen` and DMs. Their threads are theirs alone: other people's messages there are ignored.
- **Everyone else** in an allowed server (`DISCORD_GUILD_IDS`) gets the public bot (`FLUFFYBOT_PUBLIC_BOT_ID`), rate
  limited to `DISCORD_RATE_LIMIT` mentions per 10 minutes. Give the public bot no computer, so it answers like Grok
  does: research and words, no actions. Leave `FLUFFYBOT_PUBLIC_BOT_ID` empty to answer owners only.
- Every conversation the bridge opens uses approval mode **Ask**, so every tool call from Discord waits for an owner.

## Set it up

1. **Create the Discord app.** At <https://discord.com/developers/applications>, create a **New Application** named
   FluffyBot. Under **Bot**, reset and copy the token, and turn on **Message Content Intent**.
2. **Invite it.** Under **OAuth2 → URL Generator**, choose scopes `bot` and `applications.commands`, and these
   permissions: Send Messages, Send Messages in Threads, Create Public Threads, Embed Links, Attach Files, Read Message
   History, Use Slash Commands. Open the URL and add the bot to your server.
3. **Get a client token from FluffyBot**, on the machine running the server:
   ```sh
   pnpm fluffybot connect http://127.0.0.1:8799 --client --out ~/.fluffybot-discord-token
   ```
   For a remote server, use its `https://` URL and a pairing code from **Settings → Phone**.
4. **Configure.** Put these in the environment the bridge runs with (see `.env.example`):
   ```sh
   DISCORD_BOT_TOKEN=…            # from step 1
   DISCORD_APP_ID=…               # General Information → Application ID
   DISCORD_OWNER_IDS=…            # your Discord user id (Developer Mode → right-click yourself → Copy User ID)
   DISCORD_GUILD_IDS=…            # optional: servers where mentions count (also registers slash commands instantly there)
   FLUFFYBOT_URL=http://127.0.0.1:8799
   FLUFFYBOT_TOKEN_FILE=~/.fluffybot-discord-token
   FLUFFYBOT_DISCORD_BOT_ID=…                # optional: defaults to the first bot
   FLUFFYBOT_PUBLIC_BOT_ID=          # optional: a research-only bot for everyone else
   ```
5. **Run it:** `pnpm discord`. It logs one JSON line per event to stderr, and `connected to Discord` once it's up.

The bridge keeps its Discord-thread → FluffyBot-conversation map in `.fluffybot/discord-state.json` (mode 600). Delete that
file to forget every link.

## Test without Discord or a GMI key

`scripts/fluffybot/fake-gmi.mjs` stands in for GMI's OpenAI-compatible API. Run a server against it, then drive the bridge
core with a client token:

```sh
node scripts/fluffybot/fake-gmi.mjs &                                  # :18080
OPENAI_COMPAT_URL=http://127.0.0.1:18080/v1 OPENAI_COMPAT_API_KEY=x FLUFFYBOT_PORT=18799 pnpm dev:server
pnpm fluffybot new-bot FluffyBot --model openaiCompat/x-ai/grok-4.5 --port 18799
```

Unit tests: `pnpm exec vitest run server/discord-bridge server/desktop-tools.test.ts`.
