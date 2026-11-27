# Contributing to FluffyBot

This file covers the dev setup, what the codebase expects from a change, and what makes a change easy to merge.

## Ground rules

- **Small, focused changes.** One concern per pull request. For a big change, open an issue first and agree on the
  approach.
- **Match the altitude.** The server is plain Node with no framework, one store and one event bus. Don't add a
  dependency where thirty lines of code will do; a new runtime dependency needs a reason in the description.
- **Keep it green.** `pnpm typecheck`, `pnpm lint` and the tests for what you touched must pass. Server changes need
  tests.
- **UI changes need screenshots.** Before and after, and a video for anything animated. Match the palette and tone in
  [`src/styles.css`](src/styles.css) and [docs/fluffybot/BRANDING.md](docs/fluffybot/BRANDING.md).

## Setup

You need Node 24 or newer and pnpm. To chat with a bot locally you also need an AI provider: an API key, or an agent
CLI such as `claude` or `codex` installed and signed in.

```sh
pnpm install

pnpm dev:server      # the server, on 127.0.0.1:8799
pnpm dev             # the web app, on http://127.0.0.1:5199
pnpm dev:desktop     # the desktop app; keep the two above running

pnpm typecheck       # the app and the server
pnpm lint            # oxlint; a warning fails
pnpm test            # vitest, then the broker, Electron, sandbox and packaged-server suites
pnpm test:watch      # vitest in watch mode
pnpm i18n:check      # the locale catalogs
pnpm check:electron  # syntax-check the plain JS Electron entrypoints
```

`pnpm install` also installs a `pre-push` hook that runs lint, typecheck and the locale check. `git push --no-verify`
skips it once; `FLUFFYBOT_SKIP_HOOKS=1` skips it for a session.

The phone app has its own setup and checks in [apps/phone/README.md](apps/phone/README.md). The server image and the
bots' computer image are covered in [docs/fluffybot/DEPLOY.md](docs/fluffybot/DEPLOY.md), which also shows how to run the
whole chain locally with no GMI keys.

`dist/`, `dist-server/` and `release/` are build output. Never edit them by hand or include them in a change.

## Tests

Tests sit beside the code (`server/**/*.test.ts`, `src/**/*.test.ts`, `scripts/**/*.test.ts`) and run with vitest. To
run one file: `pnpm exec vitest run server/brand.test.ts`.

- **No sleeps.** Wait on the event that proves the behaviour (`recordEvents(...).until(...)` in
  `server/testing/events.ts`). A test that needs a timeout to pass is wrong.
- **Never touch the real `~/.fluffybot`.** The test setup points `HOME` at a temporary directory; keep it that way.
- **Extend the fakes.** Unit tests use the in-memory driver in `server/testing/fake-driver.ts`. Driver tests spawn the
  scripted fake CLIs in `server/testing/` rather than mocking `child_process`. Launch them through
  `spawnCli`/`execCli`, which also work on Windows.
- **A new provider driver** is one file in `server/drivers/` implementing the interface in `server/contracts.ts`, one
  registration line in `server/drivers/builtIn.ts`, and a contract test. A missing or broken CLI must show up as an
  unavailable provider or a failed turn, never a hang or a crash.

## Verify before you claim it works

Before claiming a server or conversation change works, follow
[docs/verification/README.md](docs/verification/README.md). Always launch an isolated fixture; never verify a change
that writes against your live app or data.

```sh
node --experimental-strip-types scripts/control-fluffybot.ts launch   # a throwaway server; prints its URL
pnpm control:fluffybot doctor --url http://127.0.0.1:PORT             # from a second terminal
```

## Code rules

- **Comments.** Follow [AGENTS.md](AGENTS.md): write a comment only for what the code cannot say. No narration, no
  history, no commented-out code.
- **Never build a command string for a shell.** No `shell: true` and no `cmd.exe` string-building: model names,
  personas and MCP configuration travel through argv.
- **Secrets are write-only.** API keys go in through `PUT /api/config` and the API only ever reports `configured`
  booleans. Never log a key, echo it in a response or event, or put it in argv.
- **The server stays portable Node.** Anything specific to macOS belongs in `electron/` behind a
  `process.platform === "darwin"` gate. A POSIX-only call needs a gated Windows equivalent, not a silent failure.
- **MCP tool schemas stay flat.** No `oneOf`, `anyOf`, `allOf`, `const` or `format` in a tool's `inputSchema`; put
  per-variant rules in descriptions, accept an input that has one obvious meaning, and make an error show an example
  the model can copy.
- **Strings a person reads** go through the locale catalogs in `src/locales/`; English (`en.json`) is the source.
  [docs/localization.md](docs/localization.md) has the workflow.

## Commits

Recent history shows the style: a `FluffyBot:` prefix, then one plain sentence in the present tense saying what the
product does now.

```
FluffyBot: the phone signs in to the server that served it
FluffyBot: the image takes a data disk mounted at /data
```

## Before you open a pull request

- [ ] `pnpm typecheck` and `pnpm lint` pass
- [ ] The tests for what you changed pass, and new server behaviour has a test
- [ ] Locale changes pass `pnpm i18n:check`
- [ ] Desktop-shell changes pass `pnpm check:electron`
- [ ] The change was verified against an isolated fixture, not a live app
- [ ] UI changes include before and after screenshots
- [ ] No build output, and no lockfile churn beyond your own dependency change

## Licence

By contributing you agree that your contributions are licensed under the
[Apache License, Version 2.0](LICENSE). There is no contributor licence agreement and no sign-off; submit only code
you wrote or have the right to contribute. See [LICENSING.md](LICENSING.md).
