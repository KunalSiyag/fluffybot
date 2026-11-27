<!--
Please read CONTRIBUTING.md first. One concern per pull request; a big change
should have an issue agreeing on the approach before code.
-->

## What changed

## Why

## How it was verified

<!-- commands run, platforms tested on, what you clicked through; server and
conversation changes against an isolated fixture (docs/verification/README.md) -->

## Screenshots (UI changes)

<!-- before/after images; video for anything animated -->

## Checklist

- [ ] `pnpm typecheck` and `pnpm lint` pass, and so do the tests for what changed
- [ ] Server behavior changes come with tests (see CONTRIBUTING.md → Tests)
- [ ] Verified against an isolated fixture, never a live app or its data
- [ ] No build output (`dist/`, `dist-server/`, `release/`)
- [ ] macOS-only code is platform-gated; no `shell: true` / cmd.exe string-building
- [ ] No secrets in logs, responses, events, or argv
