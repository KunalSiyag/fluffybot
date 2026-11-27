# Week 1 — Touch Grass: Trail Scout on GMI

This build submits `opendots-gmi` for Hacktoberfest Week 1 (`#hf26challenge`).

## What was added in-window (Oct 5–12)

- New `Outdoors` space + `Trail Scout` Dot, seeded in `src/server/workspace.ts`.
  Fresh DBs get it on first run; existing DBs backfill it on restart (no wipe).
- Trail Scout instructions: do the screen work, hand back a one-screen outdoor
  plan (where / when / what to bring) with cited sources. No booking, buying,
  or messaging without explicit approval.
- `.env.example` documents the GMI inference swap (Grok 4.5 default,
  Gemma open-weight option) with placeholders only — no secrets committed.

## Credits (not ours)

- [OpenDots](https://github.com/CopilotKit/OpenDots) (MIT) — template, Spaces,
  Dots, AG-UI chat, Slack/calls scaffolding.
- [OpenBot](https://github.com/CopilotKit/OpenBot) (MIT, pinned
  `b6932d3`) — per-Dot computer + supervisor. See `deployment/computers/`.
- [CopilotKit / AG-UI](https://docs.ag-ui.com/introduction) — agent protocol.
- Inference runs on GMI Cloud serverless (OpenAI-compatible). Computers run as
  GMI containers in phase 2; orchestrator runs local for now, then moves to the
  always-on container.

## Run (auth left to you at last)

```sh
npm ci
cp .env.example .env
# fill .env: INTELLIGENCE key (via copilotkit login/project select),
# OPENAI_API_KEY + OPENAI_MODEL + OPENAI_BASE_URL (your GMI endpoint),
# COMPUTER_SUPERVISOR_URL/TOKENS for Dot computers. Then:
npm run dev
```

Open `http://127.0.0.1:5173`. Talk to Trail Scout, start its computer from the
Computer panel, ask for e.g. “fall foliage run near me this weekend, 5km”.

## Demo script for the post

1. Ask Trail Scout for the plan (screenshot the computer browsing).
2. Show the one-screen plan + saved Outdoors page.
3. Take it outside — 1 photo of you on the trail with the plan on your phone.
4. Tell us where open won: MIT harness you can self-host, model swap without
   code change, per-Dot isolation + audit.

## Computer safety

Computer tools start disabled per Dot. Enable browser/files/shell per Dot only
as needed. Supervisor is the only Docker-socket holder; app and computers never
get it. `COMPUTER_RUNTIME=runsc` opts into gVisor where available.
