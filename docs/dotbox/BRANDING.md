# Dotbox branding

Dotbox is built on OpenMausBot (Apache-2.0). "OpenMausBot", "MausBot" and the Maus mascot are the upstream's trademarks
(LICENSING.md), so Dotbox must not present itself under them. The About dialog still says "Built on OpenMausBot". That is
attribution, and it stays.

## Identity

| | |
|---|---|
| Name | **Dotbox** (the product). The built-in helper bot is **Dot**. |
| Tagline | **Your agent, with its own computer.** |
| Mark | A rounded square (the agent's computer) holding one solid dot (the agent), up and to the right, as if the agent is looking at its screen. |

### Colours

| Token | Hex | Where |
|---|---|---|
| Dotbox indigo (brand tone) | `#5B6CFF` | The mark's tile, `DEFAULT_BRAND.accent` (`src/lib/brand.ts`, `server/brand.ts`), `--color-accent-border` and dark focus ring in Midnight/Daylight/`@theme`, Discord embeds |
| Accent fill | `#4C5EFF` | `--color-accent` (buttons, filled chips). White on it is 4.82:1. The brand tone carries white at only 4.17:1, so the fill is one step deeper, following the Meadow/Atelier pattern. |
| Accent text, dark | `#8E9AFF` | `--color-accent-text` in Midnight/`@theme` (links), 6.45:1 on a card |
| Accent text, light | `#374CFF` | `--color-accent-text` in Daylight, 5.02:1 on a card |
| Focus, light | `#4C5EFF` | `--color-focus` in Daylight, 3.76:1 on the control fill |
| Waiting | `#F5A524` | Discord embeds |
| Done | `#2FBF71` | Discord embeds |
| Failed | `#E5484D` | Discord embeds |
| Muted | `#8B8D98` | Discord embeds |

`pnpm check:contrast` passes for every skin. Midnight keeps one known upstream gap: white on the danger fill measures 3.10:1.
The default ("system") look is Daylight or Midnight, and both carry the indigo. The other skins keep their own accents.
They are themes a person picks, not the brand.

The default accent is not written inline. `applyBrand()` writes accent variables only for a brand *file*, which overrides
every skin. The default brand's accent lives in the skins' palettes, which have light and dark variants. A test in
`src/lib/brand.test.ts` keeps the palettes and `DEFAULT_BRAND.accent` in step.

### Mark files

| File | Use |
|---|---|
| `public/dotbox-mark.svg` | The 24px-grid mark (tile `x=2 y=2 20×20 rx=6`, dot `cx=14 cy=10 r=4`): an indigo tile with a white dot |
| `public/app-icon.svg` | The full-bleed app tile (favicon, About dialog) |
| `public/favicon-32.png`, `apple-touch-icon.png` (180, square: iOS rounds it), `app-icon-192.png`, `app-icon-512.png` | Rendered from `app-icon.svg` with `node scripts/render-dotbox-icons.mjs` (uses the existing `@resvg/resvg-js` dependency) |
| `src/components/dotbox-mark.tsx` | The React mark: `variant="tile"` (indigo and white, fixed colours) or `variant="line"` (currentColor outline and dot, for monochrome places) |

### Do / don't

- **Do** use the tile on any ground: indigo on near-black is 4.49:1 and on near-white 4.07:1.
- **Do** use `variant="line"` where the mark sits inside text or must take the surrounding colour.
- **Do** keep the dot up and to the right. Keep it solid, and use only one.
- **Don't** recolour the tile to match a skin, add a face or expression to the dot, put the mascot next to the mark, or
  set the mark smaller than 16px.
- **Don't** use "MausBot"/"OpenMausBot"/the Maus mascot for Dotbox itself. Name the upstream only for attribution or
  for a link that must keep working.

## What was renamed

- **Brand defaults:** `DEFAULT_BRAND` is `{ name: "Dotbox", tagline, accent: "#5B6CFF" }` and `PRODUCT_NAME` is
  `"Dotbox"`, in both `src/lib/brand.ts` and `server/brand.ts`. `COMPUTER_ASK_APP` in `shared/computer-ask.ts` and the MCP
  app host's user agent (`Dotbox/<version>`) changed too.
- **Pages:** `index.html` and `rail.html` titles, the `apple-mobile-web-app-title`, a new `description` meta and a 32px
  PNG favicon link. `public/manifest.webmanifest` has `name`/`short_name` Dotbox and a description. `theme_color` stays
  `#070707` (the app's dark chrome).
- **Locales (`src/locales/*.json`, all 16):** every product use of OpenMausBot/MausBot is now Dotbox, including "MausBot
  Cloud", which is now "Dotbox Cloud" (see below). Grammar fixes:
  - Korean particles: 이→가, 은→는, 을→를, 과→와, because Dotbox ends in a vowel sound.
  - French: d'OpenMausBot→de Dotbox.
  - "OpenMaus-managed desktops" became "Dotbox-managed" in every language.

  @devs bug-report lines no longer name the upstream maintainers, and now say "the developers". `source-hashes.json`
  was re-hashed only for keys whose translation was updated alongside its English, so `pnpm i18n:check` stays honest.
- **Helper bot:** MausBot is now **Dot**. `DEFAULT_BOT_NAME = "Dot"` in `shared/default-bot.ts` seeds new workspaces
  (`server/default-bot.ts` `createDefaultBot`), and the intro text uses the bot's name. Existing data keeps working:
  - The helper is marked by `defaultBot`, not by its name.
  - `seededMausBot()` still adopts an unmarked bot named `LEGACY_DEFAULT_BOT_NAME` ("MausBot").
  - Existing bots keep whatever name they have.
- **Product-identity mascot replaced by the mark:**
  - the welcome screen (`onboarding/MeetScreen.tsx`, when the brand has no logo)
  - the guided-tour guide (`onboarding/Spotlight.tsx`)
  - the shared-workspace hint (`onboarding/SharedWorkspaceHint.tsx`)
  - the About dialog and favicons (through `app-icon.svg`)
  - The About text now reads: "Your agent, with its own computer. Built on OpenMausBot: open source, Apache 2.0 licensed."
- **Skins:** Meadow's tagline no longer says "The MausBot look".

## What was switched off (and how to re-enable)

Nothing was deleted. Each item has one switch.

| What | Where | Default now | Re-enable |
|---|---|---|---|
| PostHog analytics (upstream's project token) | `src/lib/analytics.ts` `analyticsEnabled()` (opt-in); `ANALYTICS_OFFERED = false` in `src/components/AnalyticsRow.tsx` hides the Settings switch | Off, switch hidden | Put a Dotbox PostHog token in `TOKEN`, set `ANALYTICS_OFFERED = true` |
| @devs bug reports to `cloud.openmausbot.com` | `server/devs-report-send.ts` `bugReportEndpoint()` returns `""` with no `OMB_BUG_REPORT_URL`, so the sender refuses locally (`DEVS_REPORTS_OFF`) and no status is polled. The @devs row is removed from the mention list (`Composer.tsx`) | Not sent, not suggested | Set `OMB_BUG_REPORT_URL` to a Dotbox endpoint (same contract) and add `DEVS_CHOICE` back to the Composer list |
| Desktop auto-update (`electron-builder.yml` publishes to the upstream GitHub repo) | `electron/updater.mjs` `startUpdater()` | Off | Point `publish` at the Dotbox repo, then run with `DOTBOX_AUTO_UPDATE=1` |
| Upstream "MausBot Cloud": account, plan, buy, What's new, updates-email popup, usage meter, Cloud sync/backups, organization bridge, star-the-repo card | `electron/main.mjs` `UPSTREAM_CLOUD` gates `cloudOffersAllowed()` and the `--omb-company-desktop=1` renderer flag (`preload.cjs` bridges) | Off | `DOTBOX_UPSTREAM_CLOUD=1` |
| Composio connected-apps broker (`openmausbot-composio…workers.dev`) | `electron/managed-composio.mjs` `DEFAULT_MANAGED_COMPOSIO_BROKER_URL = ""` | Off (people use their own Composio key) | `OMB_COMPOSIO_BROKER_URL=<our broker>` (`cloudflare/composio-broker`) |
| Control plane `accounts.openmausbot.com` (phone pairing over the managed tunnel, managed tunnel, email sign-in) | `electron/companion-account-service.mjs` `DEFAULT_COMPANION_CONTROL_PLANE_URL = ""` | Off | `OMB_CONTROL_PLANE_URL=<our control plane>` |
| HighLevel OAuth relay (`accounts.openmausbot.com`) | `server/highlevel/relay.ts` `highlevelRelayUrl()` | Off | `OMB_HIGHLEVEL_RELAY_URL=<relay>` |
| Boat referral card | `src/lib/boat-offer.ts` `until: 0` | Off | `until: null` (its copy still names MausBot: rewrite it first) |
| Product Hunt card | `src/lib/notices.ts` | Already ended 2026-11-01 | n/a |

Left as is: these happen only when a person asks, or are just links.
- `server/update-check.ts` asks GitHub about upstream releases when someone clicks "Check for updates" on a
  self-hosted server. Retarget `LATEST_RELEASE_URL` to the Dotbox repo.
- Team library (`server/team-library.ts`), organization admin links, and the pinned Windows browser binary
  (`server/browser-engine-release.ts`, checked by sha256, so mirror it).
- Docs/GitHub/Discord/App Store links in `src/lib/app-links.ts` and in settings rows. They are links that must keep
  working until Dotbox has its own docs and repo.

**"Dotbox Cloud" strings.** The hosted-cloud UI is off, but its copy now says "Dotbox Cloud", so a string that leaks never
shows the upstream name. That copy describes the upstream's paid service. Before re-enabling it (`DOTBOX_UPSTREAM_CLOUD=1`),
either give Dotbox its own cloud backend (GMI Agentbox) or say on screen whose service it is.

## Follow-ups

### Mascot and avatars (redesign later)

The per-bot avatar system still works and still draws the Maus mascot:
- `src/components/Avatar.tsx` (`MausAvatar`, `BotAvatar`), `CursorAvatar.tsx`, `CarvedAvatar.tsx`, `src/lib/mascot.ts`,
  `src/lib/steel-body.ts`
- `shared/mascot-bodies.ts` (`mascotBody`), `src/assets/mausbot-steel/*.webp`
- the avatar editors (`MausBotCustomize.tsx`, `bot-panel/AvatarEditorCard.tsx`, `BotProfileAvatarCard.tsx`,
  `MascotFaceColorPicker.tsx`, `SkinPicker.tsx`)
- about 34 files reference `mascotBody`

| Item | Files | Effort |
|---|---|---|
| Dotbox avatar set: dot-in-box bodies with colour, expression and motion states mapped onto the existing `MausState`/`MausMotion` API, so call sites don't change | `Avatar.tsx`, `CursorAvatar.tsx`, `lib/mascot.ts`, `shared/mascot-bodies.ts`, `assets/mausbot-steel` | L (3–5 days with design) |
| Migrate stored `mascotBody` ids to new bodies (keep old ids readable) | `shared/mascot-bodies.ts`, server store | M |
| Hosted-cloud screens still show the green mascot as the product (they're off by default): `CloudEngineSignIn.tsx`, `CloudIntent.tsx`, `CloudSetup.tsx`, `cloud-buy/NightCard.tsx`, `whats-new/TeamPicture.tsx` | as listed | S each (their motion state goes away with the mascot) |
| `Spotlight`'s `mascot` expression prop is now unused. Drop it from `GuidedTour`, `FirstConversationTour` and `CloudHowTo`, or give the mark a reaction | 4 files | S |
| `ChiefIntro.tsx`/`MausBotWelcome.tsx` show the helper's own avatar (per-bot): fine, but the fallback is the chrome mascot | 2 files | S |

### Other follow-ups

- **Desktop packaging:** `build/icon.*` (icns, ico, iconset, 1024 PNG), `electron-builder.yml` (`appId`, `productName`,
  `publish`) and `electron/talk-panel.mjs` accent (`#1084fe`) are still upstream. Render them from `app-icon.svg` the
  same way.
- **Server-side copy:** about 240 files in `server/` name OpenMausBot/MausBot in model-facing prompts
  (`server/system-prompt.ts`), error messages and notices. Rename the user-visible ones and keep the ones the client
  matches by text in step: `src/lib/peer-message.ts`, `src/lib/phone-setup.ts`, `src/lib/computer-messages.ts`.
- **Kept literal names:**
  - `files.outputs.help` and the system prompt name the real sync folder `Documents/MausBot`
    (`electron/cloud-sync*.mjs`). Rename the folder and the text together.
  - `boatOffer.*` and `productHunt.*` copy is upstream's own promotion; it is off and stays untouched.
- **Phone apps:** `phone.code.*` names the upstream iOS app "OpenMaus"/"OpenMausMobile", and `PhoneAppDialog` links the
  upstream App Store/APK. Hide the dialog or ship Dotbox apps. The phone UI for Dotbox is Discord.
- **Other names:** "Maus Admin"/"OpenMaus Admin" (enterprise licence copy) and "compatible Maus" (English only, in
  `computer.android.harnessNote`) remain.
- **Email/OG assets:** `shared/widget-samples.ts` uses `mausbot.com/og.png` in a sample.
