<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/fluffybot-logo-dark.svg">
    <img src="public/fluffybot-logo.svg" alt="FluffyBot" height="56">
  </picture>
</p>

<p align="center"><strong>Your agent, with its own computer.</strong></p>

FluffyBot is a chat app for AI bots that each have a computer of their own. You talk to a bot like a contact, watch it
work on its cloud desktop, and approve what matters. The server and the bots' computers run on GMI Cloud, in your own
GMI account.

## What it does

- **Bots.** Each bot has its own name, instructions, model and computer. Fluffy, a puppy, is the built-in helper bot
  and the mascot.
- **A computer per bot.** A cloud Linux desktop with Chrome that starts on demand and sleeps when idle. Watch it live,
  or take control and give it back.
- **Approvals.** Commands, file edits and questions arrive as cards you allow, deny or answer.
- **Group chats.** Several bots in one conversation, with a choice of who answers.
- **Several AI providers.** Inference runs on GMI by default. You can also sign in to a Claude or Codex plan, or add
  API keys for other providers.
- **Discord.** Mention the bot or DM it, and approve from the thread ([docs/fluffybot/DISCORD.md](docs/fluffybot/DISCORD.md)).

## The three parts

| Part | Where | What it is |
|---|---|---|
| Desktop app | `src/`, `electron/` | The chat app, built with React and packaged with Electron. The server also serves it as a web app. |
| Phone app | `apps/phone/` | The app for iPhone and Android, built with Expo. It runs in Expo Go. |
| Server image | `Dockerfile` (target `fluffybot`), `deploy/fluffybot/`, `server/` | The server, the adapter for the bots' cloud computers and the Discord bridge, in one container on GMI Cloud or any Docker host. `sandbox/` is the image for a bot's computer. |

## Your own FluffyBot

Each person gets their own FluffyBot, in their own GMI account. You sign in with a GMI API key: the app looks for a FluffyBot
running in that account, starts one when you have none, and signs you in to it. GMI bills your account while it runs,
and no container holds anyone else's data. The address changes when a FluffyBot is redeployed; the key does not, so the
apps find it again by themselves.

## Install and run

You need Node 24 or newer (`.nvmrc` pins it; `nvm use` picks it up) and pnpm.

```sh
pnpm install

pnpm dev:server    # the server, on 127.0.0.1:8799
pnpm dev           # the web app, on http://127.0.0.1:5199
pnpm dev:desktop   # the desktop app; keep the two above running
```

The phone app lives outside the pnpm workspace and uses npm:

```sh
cd apps/phone
npm install
npx expo start
```

To find your FluffyBot on GMI, or start one:

```sh
node scripts/fluffybot/up.mjs          # asks for your GMI API key, typed hidden
node scripts/fluffybot/up.mjs --find   # only looks, never starts a container
```

It prints your FluffyBot's address with a QR code. Open that address in a browser for the web app, or as
`exps://<address>` in Expo Go for the phone app.

To run the server image on a Docker host instead, copy `.env.example` to `.env`, fill it in, and run
`docker compose -f compose.fluffybot.yml up -d --build`. The web app is then at <http://localhost:8080>.

[docs/fluffybot/DEPLOY.md](docs/fluffybot/DEPLOY.md) covers the keys, building and pushing both images, updates that keep
your data, backups and hardening. [apps/phone/README.md](apps/phone/README.md) covers the phone app.

`pnpm package:linux` builds the desktop app as an AppImage into `release/`. `pnpm package:mac` and `pnpm package:win`
are the macOS and Windows builds.

## Develop and test

```sh
pnpm typecheck     # the app and the server
pnpm lint          # oxlint; a warning fails
pnpm test          # vitest, then the broker, Electron, sandbox and packaged-server suites
pnpm test:watch    # vitest in watch mode
pnpm i18n:check    # the locale catalogs
```

In `apps/phone`, run `npx tsc --noEmit`.

Before claiming a server or conversation change works, follow
[docs/verification/README.md](docs/verification/README.md): launch an isolated fixture and drive that. Never verify a
change that writes against your live app or data.

```sh
node --experimental-strip-types scripts/control-fluffybot.ts launch   # a throwaway server; prints its URL
pnpm control:fluffybot doctor --url http://127.0.0.1:PORT             # from a second terminal
```

The whole chain also runs locally with no GMI keys, against the fakes in `scripts/fluffybot/`; see "Test without keys" in
[docs/fluffybot/DEPLOY.md](docs/fluffybot/DEPLOY.md).

## Configuration

- The server keeps its settings in `config.json` in its data folder (`~/.fluffybot`, or `FLUFFYBOT_DATA_DIR`). Most of
  it is set from the app's Settings.
- Provider keys and sign-in lists can come from the environment instead; [docs/self-hosting.md](docs/self-hosting.md#keys-from-the-environment)
  lists every variable that overrides `config.json`.
- `.env.example` lists what the bundled compose files pass into the container.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the rules for a change, and [AGENTS.md](AGENTS.md) the rule for code comments.

## Repository map

| Path | What lives there |
|---|---|
| `src/` | The React app for desktop and web |
| `electron/` | The desktop shell |
| `server/` | The server: the HTTP and event-stream API, the AI provider drivers, the cloud-computer adapter, the Discord bridge |
| `shared/` | Types and code the server, the desktop app and the phone app share |
| `apps/phone/` | The Expo phone app |
| `sandbox/` | The image for a bot's cloud computer |
| `deploy/` | Container entrypoints, edge configuration and compose files; `deploy/fluffybot/` is the server image's |
| `scripts/` | Build, packaging, CI and test tooling; `scripts/fluffybot/` has `up.mjs` and the fakes |
| `skills/` | Skills that ship with the app |
| `evals/` | Behaviour evals (`pnpm eval`) |
| `build/` | Desktop packaging resources: icons, installer art, entitlements |
| `docs/` | Guides and design notes; FluffyBot's own are in `docs/fluffybot/` |
| `third_party/` | Licences and notices of bundled third-party software |

## Licence

FluffyBot is licensed under the [Apache License 2.0](LICENSE). Third-party notices and attributions are in
[NOTICE](NOTICE) and [`third_party/`](third_party/). [LICENSING.md](LICENSING.md) has the details.
