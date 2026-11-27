# FluffyBot documentation

The public documentation site is a Next.js 16 + Fumadocs app. User-facing content lives in `content/docs`; the repository's top-level `docs` folder remains available for implementation notes and detailed platform records.

## Develop

From the repository root:

```bash
pnpm install
pnpm docs:dev
```

The site opens at `http://localhost:3000`.

## Verify

```bash
pnpm docs:build
pnpm --filter @fluffybot/docs types:check
pnpm --filter @fluffybot/docs lint
```

## Deploy

This repository configures no deployment for the site. It is a standard Next.js app: on a host that runs Next.js,
set the root directory to `apps/docs` and keep the detected framework settings. That deploys only the public
documentation, never the desktop app, the server, credentials, agents or user data.
