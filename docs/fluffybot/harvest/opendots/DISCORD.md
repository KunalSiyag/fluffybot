# Discord: a Grok-style reply bot

Tag the bot in a Discord server and it reads the recent channel or thread messages, searches the web when the question needs current facts, and posts a short reply with cited sources. Inference comes from the OpenAI-compatible endpoint in `.env`, such as GMI Cloud (`OPENAI_BASE_URL=https://api.gmi-serving.com/v1`).

The bot connects directly with a Discord bot token through the Channels SDK Discord adapter. Unlike [Slack](SETUP.md#slack), it does not need a managed channel declaration. It still requires CopilotKit Intelligence, as every OpenDots channel does.

## Who gets what

| Person              | Where                                      | Gets                                                                                                                                                                  |
| ------------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anyone              | `@mention` in a `DISCORD_GUILD_IDS` server | A research-only reply: `search_web` and `read_public_page`. No pages, computer, memories, or learned skills. Limited to `DISCORD_RATE_LIMIT` mentions per 10 minutes. |
| `DISCORD_OWNER_IDS` | `@mention` in an allowed server, or a DM   | The full Dot: pages, computer tools (when enabled for that Dot), memories, and learned skills. No rate limit.                                                         |
| Anyone else         | DMs, unlisted servers, other bots          | Ignored                                                                                                                                                               |

Unmentioned messages in a server are never answered. If `DISCORD_GUILD_IDS` is empty, every server the bot joins counts as allowed. Keep the bot private in the Developer Portal (**Bot → Public Bot** off) so only you can invite it.

## Create the bot

1. In the [Discord Developer Portal](https://discord.com/developers/applications), create an application. Copy its **Application ID** into `DISCORD_APP_ID`.
2. Under **Bot**, reset and copy the token into `DISCORD_BOT_TOKEN`. Turn on the **Message Content** and **Server Members** privileged intents. The adapter requests both.
3. Under **OAuth2 → URL Generator**, select the `bot` and `applications.commands` scopes. Then select the View Channels, Send Messages, Send Messages in Threads, Read Message History, Embed Links, Attach Files, and Add Reactions permissions. Open the URL to invite the bot.
4. Turn on **Developer Mode** in Discord (User Settings → Advanced). Copy your server ID into `DISCORD_GUILD_IDS` and your own user ID into `DISCORD_OWNER_IDS`. Separate multiple values with commas.

```dotenv
OPENAI_BASE_URL=https://api.gmi-serving.com/v1
OPENAI_API_KEY=<GMI API key>
OPENAI_MODEL=x-ai/grok-4.5
DISCORD_BOT_TOKEN=<bot token>
DISCORD_APP_ID=<application id>
DISCORD_GUILD_IDS=<server id>
DISCORD_OWNER_IDS=<your user id>
```

Restart `npm run dev`. The server log reports a Channels startup failure if the token or intents are wrong.

## Behavior

- Context: each turn rebuilds the conversation from the latest 100 messages in that channel or thread. The latest mention is the request. Start a Discord thread for a focused conversation.
- Persona: the Dot's role instructions are added to the public reply prompt. Set `DISCORD_DOT_ID` to a Dot written for this audience instead of reusing your private assistant.
- Safety: the public prompt treats channel text and web pages as untrusted. Owner-only tools are never sent to the model on a public turn, so a prompt injection cannot call them.
- The rate limit is kept in memory and resets on restart. Pause in the app to stop all replies.

## Let people watch and take control

The bot can drive a **shared public computer** and post a 15-minute link where the person who asked can watch the screen and take control, for example to pick an option or solve a CAPTCHA. Discord can't show a live, clickable screen inside a message, so the screen opens as a web page.

1. Create a dedicated Dot, such as "Public Computer", in the app. In its Computer panel, enable the computer with **Browser** only, then **Start** it. Never sign in to anything in its browser, because every member shares that profile.
2. Set its ID as `DISCORD_COMPUTER_DOT_ID`. It must differ from `DISCORD_DOT_ID`; startup fails otherwise.
3. Set `PUBLIC_APP_URL` to the HTTPS origin where this app is reachable from the internet, such as the AgentBox sandbox `endpoint_url` or a tunnel while developing. The computer service settings (`COMPUTER_*`) must also be configured.

On public turns the bot gets browser-only `computer_*` tools for that Dot (no files or shell) and `share_live_screen`. Owners keep their own Dot's computer.

The live page (`/live/<token>`):

- needs no owner login; the signed token is the only credential. Tokens are tied to one Discord member and one computer, and expire after 15 minutes.
- can show the screen and, after **Take control**, click, type, press keys, and scroll. It cannot navigate, read files, run commands, or change permissions.
- gives control to one member at a time. Only the person who took control can act or release it, and the owner's takeover in the app blocks everyone.
- is sent with `no-store`, `no-referrer`, a strict CSP, and `frame-ancestors 'none'`, so the token doesn't leak through referrers or framing.

Risks to plan for:

- **Shared state.** Cookies, history, and open pages carry over between members. Per-member AgentBox sandboxes are the planned fix.
- **Open-proxy abuse.** Agent navigation blocks localhost, private, link-local, metadata, and `.local`/`.internal` hosts by hostname. That doesn't cover DNS rebinding, redirects, or links clicked on a page, so add an egress firewall on the computer network as well.
- **Abandoned control.** If someone takes control and leaves, others are blocked until their link expires. The owner can release control from the app at any time.
