# FluffyBot branding

FluffyBot is built on OpenMausBot (Apache-2.0). "OpenMausBot", "MausBot" and the Maus mascot are the upstream's trademarks
(LICENSING.md), so FluffyBot must not present itself under them. The app names the upstream nowhere on screen; the
attribution the licence asks for is the `LICENSE` and `NOTICE` files, which ship with every build
(`licenses/OpenMausBot-*.txt` in the desktop package).

## Identity

| | |
|---|---|
| Name | **FluffyBot** (the product). The built-in helper bot and the mascot are **Fluffy** (not "Dot", which another AI product uses). |
| Tagline | **Your agent, with its own computer.** |
| App icon | **Fluffy's face on the indigo tile**: a white puppy with indigo ears, one eye in a round indigo patch (the "dot"), a tuft on top and pink cheeks. |
| Mark | The same tile, everywhere a mark is drawn: the desktop's `FluffyBotMark`, `public/fluffybot-mark.svg` and the wordmark files. |
| Wordmark | Set in Inter Display SemiBold at 34 units, tracking -1.2%, beside the tile: `public/fluffybot-logo.svg` (light backgrounds) and `public/fluffybot-logo-dark.svg` (dark), with the letters drawn as outlines. |

### Colours

| Token | Hex | Where |
|---|---|---|
| FluffyBot indigo (brand tone) | `#5B6CFF` | The mark's tile, `DEFAULT_BRAND.accent` (`src/lib/brand.ts`, `server/brand.ts`), `--color-accent-border` and dark focus ring in Midnight/Daylight/`@theme`, Discord embeds |
| Accent fill | `#4C5EFF` | `--color-accent` (buttons, filled chips). White on it is 4.82:1. The brand tone carries white at only 4.17:1, so the fill is one step deeper, following the Meadow/Atelier pattern. |
| Accent text, dark | `#8E9AFF` | `--color-accent-text` in Midnight/`@theme` (links), 6.63:1 on a card |
| Accent text, light | `#374CFF` | `--color-accent-text` in Daylight, 5.03:1 on a card |
| Focus, light | `#4C5EFF` | `--color-focus` in Daylight, 3.81:1 on the control fill |
| Your own bubble | `#3D4BD8` | `--color-bubble-user` in Midnight and Daylight, and the phone's `bubbleUser`. White on it is 6.57:1 |
| Page, dark / light | `#101119` / `#FCFCFE` | `--color-app` in Midnight / Daylight; the phone's `background` is `#0D0E15` |
| Waiting | `#F5A524` | Discord embeds |
| Done | `#2FBF71` | Discord embeds |
| Failed | `#E5484D` | Discord embeds |
| Muted | `#8B8D98` | Discord embeds |

`pnpm check:contrast` passes for every skin, with no exceptions.
The default ("system") look is Daylight or Midnight, and both carry the indigo. The other skins keep their own accents.
They are themes a person picks, not the brand.

The default accent is not written inline. `applyBrand()` writes accent variables only for a brand *file*, which overrides
every skin. The default brand's accent lives in the skins' palettes, which have light and dark variants. A test in
`src/lib/brand.test.ts` keeps the palettes and `DEFAULT_BRAND.accent` in step.

### Mark files

Every picture of Fluffy comes from one drawing, `shared/fluffy.ts`. After changing it, run both:

```sh
node --experimental-strip-types scripts/gen-fluffy.mjs   # the phone's copy and the SVG files below
node scripts/render-fluffybot-icons.mjs                     # every PNG, .icns and .ico
```

`scripts/gen-fluffy.test.ts` fails when a generated file is stale.

| File | Use |
|---|---|
| `public/app-icon.svg` | The full-bleed app tile (favicon, About dialog). `build/icon.svg` is the same picture, for the Linux icon |
| `public/fluffybot-mark.svg` | The tile with its own rounded corners, for places that draw the mark small |
| `public/fluffybot-logo.svg`, `public/fluffybot-logo-dark.svg` | The tile beside the name. The script redraws the tile and keeps the name's outlines |
| `public/favicon-32.png`, `apple-touch-icon.png`, `app-icon-192.png`, `app-icon-512.png`, `electron/resources/app-icon.png`, `build/icon-1024.png`, `build/icon.iconset/*`, `build/icon.icns`, `build/icon.ico`, `apps/phone/assets/*.png` | Rendered from `app-icon.svg`: square for iOS, inset on Apple's icon grid for macOS, full tile for Windows and the web |
| `apps/phone/src/mascot/fluffy.generated.ts` | The phone's copy of the drawing (the phone app bundles only its own folder) |
| `build/dmg/background.svg` | The macOS install window art; `node build/dmg/render.mjs` rewrites `build/background*.png` |

### Do / don't

- **Do** draw Fluffy from `shared/fluffy.ts`. Don't trace, redraw or screenshot it into a second source.
- **Do** use the tile where the mark is small or the ground is unknown; the tile carries its own contrast.
- **Do** keep one eye patch, on Fluffy's left (the viewer's right), for the default look.
- **Don't** recolour the brand tile: indigo is the brand, and a bot's colour belongs to that bot.
- **Don't** use "OpenMausBot"/"MausBot"/the Maus mascot, or the earlier name "Dotbox", for FluffyBot itself. Name the
  upstream only for attribution or for an address that must keep working.

## Names

The product was called OpenMausBot (ids `openmausbot`, `mausbot`, `omb`, `ogb`), then Dotbox, and is FluffyBot. Every name
is now `FluffyBot` for people, `fluffybot` in ids, paths, links and packages, and `FLUFFYBOT_` for settings. The helper
bot and the mascot are Fluffy.

**The rule:** write the current name, keep reading every earlier one, and move data on disk to the current name, leaving
a link at the old path. Every earlier name code still reads lives in one place, `shared/legacy-names.ts`
(`scripts/gen-shared-copies.mjs` copies it for the desktop, the phone, the companion and the connector).
`scripts/old-names.test.ts` fails when an earlier name appears anywhere else, apart from the few files listed in it that
cannot import the registry (shell scripts, compose files, the Caddyfile, Dockerfiles, `electron-builder.yml`, the
sandboxed preload).

### What reads the earlier names

| What | Written now | Still read, and how |
|---|---|---|
| Settings | `FLUFFYBOT_*` | `DOTBOX_*`, `OMB_*`, `OPENMAUSBOT_*`, `OGB_*`, `MAUSBOT_*`, `OPENMAUS_*`: `adoptLegacyEnv` (`shared/brand.ts`) fills the current name at each program's start, the newer old spelling winning. `DOTBOX_BOT_ID` becomes `FLUFFYBOT_DISCORD_BOT_ID`. Compose files and shell scripts fall back to the old names themselves |
| Data folder | `~/.fluffybot`, `~/.fluffybot-<slug>`, `/data/.fluffybot` | `~/.openmausbot` (and `.opengrokbot`) is moved on first start, a link left at the old path; stored absolute paths are rebased once (`server/legacy-data-dir*.ts`, `electron/data-dir-lease.mjs`). Both lease file names are taken, so an older app still running blocks the move |
| A box's own state | `<data>/fluffybot` | `<data>/dotbox`, moved at boot, on handover and on backup restore |
| Desktop settings folder | `<appData>/FluffyBot`, `com.fluffybot.app` | `<appData>/Dotbox` is copied on first start. Saved keys stay sealed under the OS key store entry named Dotbox, so none is asked for again; if the key store refuses them they are kept aside and each is asked for once |
| Links | `fluffybot://` | `dotbox://`, `openmausbot://` (both registered), including `pair` links |
| Workspace backups | `.fluffybotbackup` | `.dotboxbackup`, `.ombbackup` |
| Team and bot files | `.fluffybot.json` | `.dotbox.json`, `.mausteam.json`, `.mausbackup.json` |
| Format ids inside files | `fluffybot.<format>` | `openmaus.<format>`, after integrity checks on the bytes as received |
| Page API | `window.fluffybot`, module `"fluffybot"` | `window.dotbox`, `window.mausbot` and those modules; the desktop bridge also answers to `window.ogb` |
| HTTP | `/.well-known/fluffybot/…`, `x-fluffybot-*` headers, `/api/health` `{app:"fluffybot"}` | the `openmausbot` path and health value, `x-omb-*`/`x-dotbox-*`/`x-openmausbot-*` headers (sent too where a peer may be older) |
| Sign-ins | `fluffybot_sess_`, `fluffybot_pair_` tokens, `fluffybot_session_*` cookie | `omb_*` tokens and the `omb_session_*` cookie, so no device signs out |
| GMI boxes | `fluffybot-app-N`, task `fluffybot`, Template `fluffybot-desktop` | `dotbox-app-N` (numbering continues: app-11 follows dotbox-app-10), task `dotbox`, Template `dotbox-desktop` |
| Handover and home backups | `/fluffybot/handover`, `x-fluffybot-handover`, role `fluffybot_home_backup` | `/dotbox/handover` (served and called), `x-dotbox-handover`, role `dotbox_home_backup` |
| Bot computers | metadata `fluffybot:"1"`, commands `/usr/local/bin/fluffybot-*` | `dotbox:"1"`; the sandbox image links every `dotbox-*` name to its `fluffybot-*` command |
| Image user | `fluffy` (uid 1001) | the same uid `maus` had, so existing volumes keep their owner |
| Compose volumes | the names existing installs have | `openmausbot_*` (`compose.yaml`), `dotbox_*` (`compose.fluffybot.yml`); `FLUFFYBOT_VOLUME_PREFIX` renames them |
| Phone | `fluffybot.*` storage keys, slug `fluffybot-phone` | `dotbox.*` keys, copied on start. The served Expo Go scope is pinned to the one app-10 served, so a phone keeps its sign-in across updates |
| Desktop browser storage | `fluffybot*` keys | `dotbox.`, `dotbox-`, `omb-`, `omb.`, `omb:`, `openmausbot.` keys, copied once at start; old backups' keys too |
| Autostart | `fluffybot.desktop`, `--fluffybot-hidden` | `openmausbot.desktop` (replaced), `--omb-hidden` |
| MCP server | `fluffybot` | stored `mcp__ogb__*` scopes are rewritten; old transcripts' `ogb`/`omb`/`openmausbot*` servers count as the product's own |
| Services and hosts | `fluffybot.service`, `com.fluffybot.*`, mDNS `_fluffybot._tcp` | old units are replaced on install; mDNS also advertises `_openmausbot._tcp`; old fleets keep their names |
| Stored values | | routines keep `runOn: "maus"` (bots are taught `run_on="bot"`); usage traces' `timedBy:"omb"`; DuckDB `omb_results` tables (copied, old name kept as a view); `<!--omb-citation-v1:` markers; Ollama models named `-omb-<n>k`; Droid's `custom:openmausbot-*` rows; assignments' "Interrupted by an Dotbox restart…" notes, recognised under any name |
| VPS and Local VM containers | `fluffybot-vps-*`, `fluffybot-computer*`, labels `com.fluffybot.*` | `openmausbot-*` containers labelled `com.openmausbot.*` run an image this release cannot drive: a VPS one stays listed and asks to be removed and made again; a Local VM one is replaced on its next start, keeping its workspace folder |

### Kept exactly, never renamed

- Labels existing encrypted or hashed data was made with: the home-backup HKDF labels, `DBXHOME1` and its parts folder;
  the workspace-backup header `OMB-WORKSPACE-1` (its AES-GCM associated data); `omb-install:v1`; the HMAC and AAD labels
  of bug reports, pages, team policy and phone credentials; the Composio label that derives existing users' ids.
- Addresses of services we do not run: `*.openmausbot.com`, `mausbot.si`, `mausbot.page`, the upstream's images and its
  sha256-pinned browser download. Nothing may point at a `fluffybot.*` domain: none is ours.
- The upstream's attribution: `LICENSE`, `NOTICE` and `licenses/OpenMausBot-*` in the desktop package.

## What was switched off (and how to re-enable)

Each item has one switch. None of them reaches an upstream address by default.

| What | Where | Default now | Re-enable |
|---|---|---|---|
| PostHog analytics | `src/lib/analytics.ts` reads its project token from `VITE_FLUFFYBOT_POSTHOG_TOKEN` at build time; with none, `analyticsEnabled()` is false. `ANALYTICS_OFFERED = false` in `src/components/AnalyticsRow.tsx` hides the Settings switch | Off, switch hidden | Build with `VITE_FLUFFYBOT_POSTHOG_TOKEN` set to a FluffyBot project, and set `ANALYTICS_OFFERED = true` |
| @devs bug reports | `server/devs-report-send.ts` `bugReportEndpoint()` returns `""` with no `FLUFFYBOT_BUG_REPORT_URL`, so the sender refuses locally (`DEVS_REPORTS_OFF`) and no status is polled. The @devs row is removed from the mention list (`Composer.tsx`) | Not sent, not suggested | Set `FLUFFYBOT_BUG_REPORT_URL` to a FluffyBot endpoint (same contract) and add `DEVS_CHOICE` back to the Composer list |
| Desktop auto-update | `electron/updater.mjs` `startUpdater()`; `electron-builder.yml` has no `publish` feed | Off | Add a `publish` feed for FluffyBot's releases, then run with `FLUFFYBOT_AUTO_UPDATE=1` |
| The upstream's hosted cloud: account, plan, buy, What's new, updates-email popup, usage meter, Cloud sync/backups, organization bridge | `electron/main.mjs` `UPSTREAM_CLOUD` gates `cloudOffersAllowed()` and the `--fluffybot-company-desktop=1` renderer flag (`preload.cjs` bridges). `electron/cloud-account.mjs` still names that service's origin; a fresh install never contacts it | Off | `FLUFFYBOT_UPSTREAM_CLOUD=1` |
| Organization Admin | `src/lib/onboarding.ts` `DEFAULT_ADMIN_ORIGIN = ""`: no organization sign-in row, and Settings offers only "use my own Admin address" | Off | Enter an Admin address in Settings |
| Composio connected-apps broker | `electron/managed-composio.mjs` `DEFAULT_MANAGED_COMPOSIO_BROKER_URL = ""` | Off (people use their own Composio key) | `FLUFFYBOT_COMPOSIO_BROKER_URL=<our broker>` (`cloudflare/composio-broker`) |
| Control plane (phone pairing over a managed tunnel, email sign-in) | `electron/companion-account-service.mjs` `DEFAULT_COMPANION_CONTROL_PLANE_URL = ""` | Off | `FLUFFYBOT_CONTROL_PLANE_URL=<our control plane>` |
| HighLevel OAuth relay | `server/highlevel/relay.ts` `highlevelRelayUrl()` | Off | `FLUFFYBOT_HIGHLEVEL_RELAY_URL=<relay>` |
| Community team catalog (Templates) | `server/team-library.ts` reads `FLUFFYBOT_TEAM_LIBRARY_URL`, an https root holding `catalog.json`. Unset: no request is made, the catalog is empty, and the Templates panel hides the community section and its "Community repo" button | Off | `FLUFFYBOT_TEAM_LIBRARY_URL=<catalog root>` |
| Help Center | `src/components/SidebarProfileMenu.tsx` shows "Help Center" only when the brand file sets `supportUrl`, and opens it | Hidden | Set `supportUrl` in the brand file |
| Boat referral card | `src/lib/boat-offer.ts` `until: 0` | Off | `until: null` |

Removed outright, because they had no FluffyBot destination: the "Send Feedback" row, the "Star on GitHub" card, the Product
Hunt card, "All release notes" in the update menu, the cancel-plan booking link, and the "Learn more" and guide links in
Settings rows (approval levels, passkeys, custom domain, Linux local control, VPS keys, tool selection, analytics).
`src/lib/app-links.ts` holds no upstream address.

Left as is:
- `server/update-check.ts` asks nobody unless `FLUFFYBOT_RELEASE_FEED` names a GitHub latest-release address.
- The pinned Windows browser binary (`server/browser-engine-release.ts`) downloads from the upstream's release, checked by
  sha256. Mirror it before FluffyBot ships a Windows build of its own.
- `src/lib/page-open.ts` `PAGES_DOMAIN = "mausbot.page"`. Nothing shows it: it decides whether a pasted link to a
  published page opens in the bot's browser panel. It needs FluffyBot's own pages domain before it can change.

**"FluffyBot Cloud" strings.** The hosted-cloud UI is off, but its copy says "FluffyBot Cloud", so a string that leaks never
shows the upstream name. That copy describes the upstream's paid service. Before re-enabling it (`FLUFFYBOT_UPSTREAM_CLOUD=1`),
either give FluffyBot its own cloud backend (GMI Agentbox) or say on screen whose service it is.

## Follow-ups

### Mascot: Fluffy

Fluffy is a white puppy sitting and facing you: floppy ears, collar and tail in the bot's colour, one eye in a round
patch, a cream muzzle, pink cheeks and a collar tag shaped like a box with a dot. The desktop and the phone draw the
same shapes.

- **Two layouts.** Below 72px an avatar is Fluffy's face on a rounded tile in the bot's colour; from 72px up it is the
  whole puppy with no tile. Lists stay legible and the big places get the character.
- **Colour.** A bot's `color` paints the tile, ears, eye patch, collar and tail (`FLUFFY_COLORS`). `chrome`, the colour
  the default bots are born with, is the brand indigo, so the helper bot looks like the app icon.
- **Looks.** A bot's `mascotBody` id picks its ears and markings (`FLUFFY_LOOKS`): Fluffy, Snowy, Cub, Patch, Spaniel,
  Blaze, Bandit, Scout, Comet and Flop. The ids are the ones bots already store.
- **Coat.** `mascotFaceColor` "black" is the dark coat (Night); anything else is the white one (Snow).
- **Moods.** idle, listening, thinking, working, happy, alert, sad and sleeping (`FLUFFY_POSES`): each sets the eyes,
  mouth, head tilt, ears and tail, and the collar tag lights in the mood's colour. The desktop maps its many avatar
  states onto these in `moodForState` (`src/lib/mascot.ts`).
- **Motion.** The desktop animates with CSS (`.fluffy` in `src/styles.css`); the phone with `Animated`
  (`apps/phone/src/mascot/Fluffy.tsx`). Both blink, breathe, wag and hop, and both hold still under Reduce Motion.
  The marks around the figure (thinking dots, the "!" badge, z's, sparkles) are drawn only while a puppy is animated,
  so a resting face never reads as a status.
- **Halloween costumes** (`CarvedAvatar`, the Halloween skin's dress-up) are separate drawings and still replace the
  puppy when a bot wears one.

### Icons

The phone draws every icon from one set, `apps/phone/src/components/icons.ts`: a 24-unit grid, round 1.8-unit strokes,
and a 22% tint inside closed shapes for the filled variants. `IconName` is that set's names, so a missing icon fails
the typecheck. Add a glyph there, in the same style, rather than reaching for another icon font.

### Look

Both apps sit on ink-blue surfaces a step apart, with the brand indigo as the accent and as the colour of your own
messages. On the desktop that is the Midnight and Daylight skins (the "system" default); the other skins keep their own
palettes. On the phone it is `apps/phone/src/theme.ts`. `electron/skin-overlay.cjs` and `electron/window-chrome.mjs`
repeat each skin's page colour for the window's native chrome, and a test keeps them in step.

### Other follow-ups

- **Release images:** `FLUFFYBOT_RELEASE` names `kunalsiyag1/fluffybot:app-12` and the sandbox image
  `kunalsiyag1/fluffybot-sandbox:app-11`. On its first start the server registers the `fluffybot-desktop` Template from
  that image; until GMI has built it, bot computers start from the `dotbox-desktop` Template.
- **Desktop packaging:** `package.json` has `name` `fluffybot` and no `homepage` or `repository` (add them once FluffyBot
  has a repository; a `.deb` build asks for a homepage). No `.deb` is built, and none declares `Replaces` for an older
  package. Windows autostart entries an older version added are not migrated, and macOS permission grants must be
  given again under the new app id.
- **The npm package** is `fluffybot`, with the one command `fluffybot`. An older install's package (`openmausbot`, with
  the `openmausbot` and `dotbox` commands) is a different package: remove it with `npm uninstall -g openmausbot` before
  installing this one, since keeping its command names here would make npm refuse the install. Nothing tells people to
  install it from the registry; check the name is free before publishing.
- **Upstream apps:** the upstream's native phone apps accept only its own pairing links and credential length, so they
  cannot pair with FluffyBot; FluffyBot's own phone app reads every spelling.
- **Standalone phone builds** would register only the `fluffybot` scheme (`app.json`); Expo Go ignores it.
- **Upstream-cloud tools:** `connector/` and `companion/` speak to the upstream's cloud, which is off by default; they
  keep accepting its names.
- **Screenshots:** the docs site's product screenshots in `docs/screenshots/` predate the redesign and show the old
  mascot; they need re-shooting.
