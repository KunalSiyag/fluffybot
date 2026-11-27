---
name: windows-release
description: Build and verify FluffyBot's Windows desktop package (the NSIS installer). Use when building a Windows build, checking one before handing it to anyone, or when a Windows install opens on the "Couldn't start the bot server" page. Windows only — does not cover the macOS dmg/notarization flow.
---

# Windows package

Builds `FluffyBot-<version>-setup.exe` into `release/` and checks it. Nothing here
publishes: `package:win` runs electron-builder with `--publish never`,
`electron-builder.yml` names no publish feed, and the **Package Windows**
workflow (`.github/workflows/package-win.yml`) only uploads a workflow artifact.

**Scope: Windows only.** The macOS build is a separate flow (dmg + notarytool +
staple) that must run on a Mac. This skill never touches mac artifacts.

## Preconditions

- **Run on Windows.** NSIS packaging from macOS needs Wine; don't.
- **Node 24+** (`package.json` `engines`). Node 23 builds fine but pnpm warns on
  every step and CI runs 24 — don't debug a runtime oddity on the wrong major.
- **pnpm** via `corepack pnpm`. If `corepack enable` fails with EPERM (no admin),
  drop a `pnpm.cmd` shim containing `@echo off` / `corepack pnpm %*` somewhere on
  PATH — `package:win` chains `pnpm package:prepare && …` and needs bare `pnpm`
  to resolve.

## 1. Version

`version` in `package.json` names the installer file and is the version the app
reports. It is also what electron-updater would compare against once updates
are switched on (see [Updates are off](#updates-are-off)).

## 2. Build

```powershell
pnpm install
pnpm typecheck
pnpm package:win
```

`package:win` deliberately omits `build:speech` — the dictation helper is a signed
macOS Swift binary and has no Windows counterpart.

Output in `release/`:

| File | Purpose |
|---|---|
| `FluffyBot-<version>-setup.exe` | the installer (one click, per user) |
| `FluffyBot-<version>-setup.exe.blockmap` | block map for differential updates |
| `FluffyBot-<version>-x64.zip` | portable copy |
| `win-unpacked\` | the unpacked app the checks below read |

## 3. Verify

Things that silently produce a broken app if wrong. Check them all:

```powershell
Test-Path release\win-unpacked\resources\server\index.js           # harness server
Test-Path release\win-unpacked\resources\server\desktop-entry.mjs  # its desktop entry
Test-Path release\win-unpacked\resources\ui\index.html             # built UI
Test-Path release\win-unpacked\resources\cloudflared\cloudflared.exe
Test-Path release\win-unpacked\resources\app-update.yml            # feed config, see below
```

- Missing `server/index.js` → `utilityProcess.fork` fails → the 🐶 "Couldn't start
  the bot server" page.
- Missing `server/desktop-entry.mjs` → the desktop falls back to `index.js` with
  no compile cache.
- Missing `ui/index.html` → server has nothing to serve → black window.
- `app-update.yml` is written only when a publish feed is configured or a publish
  token such as `GH_TOKEN` is in the environment, so it is normally absent. If it
  is there while the build is unsigned, it **must not contain `publisherName`** —
  electron-updater would reject every update as untrusted.

A file existing is not the same as it running. Run the two smokes the workflow
runs against the unpacked tree, from the repository root:

```powershell
node scripts/smoke-browser-bundle.mjs --resources "$PWD\release\win-unpacked\resources"
$env:FLUFFYBOT_SMOKE_DIST = "$PWD\release\win-unpacked\resources\server"
node scripts/smoke-packaged-server.mjs --browser-bundle "$PWD\release\win-unpacked\resources\browser-engine"
```

Then smoke-test the installer itself. Run it, and confirm:

1. It installs per-user with no UAC prompt and launches.
2. The chat window renders (not the error page). Server logs land in
   `%APPDATA%\FluffyBot\logs\server.log`.
3. The model picker lists at least one provider — this exercises the `.cmd`-shim
   resolution in `server/procs.ts`, which only ever runs for real on Windows.
4. No update popup appears on launch.

## In CI

- **Package Windows** (`.github/workflows/package-win.yml`, run by hand:
  `gh workflow run package-win.yml --ref <branch>`) builds on a Windows runner,
  makes the checks above, starts the packaged server and waits for
  `/api/health`, then uploads the installer as the `windows-installer` artifact.
  It never creates a release.
- **Windows Defender check** (`.github/workflows/windows-defender-check.yml`:
  `gh workflow run windows-defender-check.yml --ref <branch>`, or the
  `defender-check` label on a pull request) builds the installer the same way,
  installs it on a fresh Windows machine with Defender's protection on, and
  reports what Windows Security found and whether screen control runs.

## Updates are off

`startUpdater()` in `electron/updater.mjs` does nothing unless the app is
packaged and started with `FLUFFYBOT_AUTO_UPDATE=1`, and `electron-builder.yml`
has no `publish` feed, so an installed FluffyBot stays on its version until a new
installer is run over it.

Before switching updates on, give `electron-builder.yml` a `publish` feed of
FluffyBot's own. From then on the feed file `latest.yml` is not optional: it pins
the installer's sha512, so **never hand-edit it or carry one forward from a
previous build** — a mismatch makes the updater download and then reject the
update, which looks like "updates silently do nothing".

## Known: the build is unsigned

No certificate is configured, so SmartScreen shows "unknown publisher" and users
click **More info → Run anyway**.

If signing is added later, it goes under `win.signtoolOptions` or
`win.azureSignOptions` in `electron-builder.yml` — electron-builder 26 nests these;
there is no top-level `win.certificateFile`. Once signed, keep the certificate
subject stable forever, or list both old and new in `publisherName`; changing it
strands every already-installed user.
