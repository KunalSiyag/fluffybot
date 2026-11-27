// Generated from shared/legacy-names.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
/**
 * Names the product had before it was FluffyBot (Dotbox, and OpenMausBot before that), which it still has to read:
 * folders, files, links, settings, keys and stored values that people's installs, boxes and devices already hold.
 * New data is always written under the current names (shared/brand.ts); everything here is accepted as input only.
 *
 * The values under "Fixed" are never renamed: they are cryptographic labels or headers that existing encrypted data
 * was made with, and changing one makes that data unreadable.
 */

/** The link schemes, file and folder names the product used, newest first. */
export const LEGACY_IDS = ["dotbox", "openmausbot"] as const;
export const LEGACY_LINK_SCHEMES = ["dotbox", "openmausbot"] as const;

/** Prefixes of the environment variables the product read, newest first: the newer wins when two say the same thing. */
export const LEGACY_ENV_PREFIXES = ["DOTBOX_", "OMB_", "OPENMAUSBOT_", "OGB_", "MAUSBOT_", "OPENMAUS_"] as const;
/** Old settings whose current name is not the prefix swap, because two old names would otherwise share one. */
export const LEGACY_ENV_RENAMES: Readonly<Record<string, string>> = { DOTBOX_BOT_ID: "FLUFFYBOT_DISCORD_BOT_ID" };

/** The data folder's earlier names in the home folder, newest first. */
export const LEGACY_DATA_DIR_NAMES = [".openmausbot", ".opengrokbot"] as const;
/** The earlier name of the folder a container's launcher keeps its own state in, inside the data folder. */
export const LEGACY_STATE_DIR_NAME = "dotbox";

export const LEGACY_WORKSPACE_BACKUP_EXTENSIONS = [".dotboxbackup", ".ombbackup"] as const;
export const LEGACY_TEAM_FILE_SUFFIXES = [".dotbox.json", ".mausteam.json"] as const;
export const LEGACY_PACKAGE_FILE_SUFFIXES = [".mausbackup.json"] as const;
/** The prefix of the format ids (`openmaus.<format>`) files and pages were tagged with. */
export const LEGACY_FORMAT_ID_PREFIX = "openmaus.";

/** Names the built-in helper bot was seeded with; such a bot is still recognised as the helper. */
export const LEGACY_DEFAULT_BOT_NAMES: readonly string[] = ["MausBot", "Dot"];

/** Names pages bots made call the page API by; frames made before also name their point-mode messages with them. */
export const LEGACY_PAGE_API_NAMES = ["dotbox", "mausbot"] as const;

/** First words of the notes the product wrote into conversations under earlier names, which a bot must not forge. */
export const LEGACY_NOTE_HEADER_WORDS = ["dotbox", "openmausbot", "omb"] as const;

/** The product's own MCP servers under earlier names, as old transcripts and engine sessions name them. */
export const LEGACY_OWN_MCP_SERVERS = ["ogb", "omb", "openmausbot", "openmausbot_connectors", "openmausbot_phone"] as const;

// GMI box, its container and the bots' computers.

/** How the product's GMI deployments were titled (`dotbox-app-<release>`, with an Expo account after it). */
export const LEGACY_GMI_DEPLOYMENT_PREFIXES = ["dotbox-app-"] as const;
/** The display names the product's GMI container tasks were started with. */
export const LEGACY_GMI_TASK_NAMES = ["dotbox"] as const;
/** Where an older box answers about moving its home. */
export const LEGACY_HANDOVER_PATHS = ["/dotbox/handover"] as const;
/** The metadata key (value "1") that marked a home backup's sandbox and snapshot. */
export const LEGACY_HOME_BACKUP_ROLES = ["dotbox_home_backup"] as const;
/** The bots' computer Template's earlier names. */
export const LEGACY_SANDBOX_TEMPLATES = ["dotbox-desktop"] as const;
/** The metadata key (value "1") that marked a sandbox or snapshot as a bot's computer. */
export const LEGACY_SANDBOX_MARKS = ["dotbox"] as const;
/** What an older bot computer image named its commands (`/usr/local/bin/dotbox-<name>`) and its folders under /var/lib and /var/log. */
export const LEGACY_SANDBOX_NAME = "dotbox";
/** The Cloud home's volume marker's earlier name. */
export const LEGACY_CLOUD_HOME_MARKERS = [".omb-cloud-home.json"] as const;

// Server: stored data.

/** The DuckDB schema a bot's data file kept its result tables in. */
export const LEGACY_DATA_RESULTS_SCHEMA = "omb_results";
/** The comment a quoted message is saved in a message's text under (`<!--<name>:<base64url>-->`). */
export const LEGACY_CITATION_MARKER_NAMES = ["omb-citation-v1"] as const;
/** What a task's last engine was set to when a result landed outside its session (`<prefix><uuid>`). */
export const LEGACY_EXTERNAL_CONTEXT_MARKER_PREFIXES = ["__openmaus_external_context__:"] as const;
/** The tag a room goal's coordinator wraps its decision in (`<tag>{…}</tag>`). */
export const LEGACY_GOAL_ENVELOPE_TAGS = ["openmaus-goal"] as const;
/** The private folder in a bot's workspace that holds secrets the person gave for its commands. */
export const LEGACY_SECRET_FOLDERS = [".openmausbot-secrets"] as const;
/** The folder in a Team Cloud engine home that holds engine folders moved out of the server's own home. */
export const LEGACY_MOVED_FOLDERS = [".omb-folders"] as const;
/** How an unfinished attachment upload's file started (`<prefix><upload id>-<uuid>.partial`). */
export const LEGACY_UPLOAD_PARTIAL_PREFIXES = [".openmaus-upload-"] as const;
/** How a temporary folder claimed for removal was renamed. */
export const LEGACY_TEMP_CLAIM_PREFIXES = [".omb-removing-"] as const;
/** The desktop's lease on the data folder (also `<name>.<suffix>`), and the folder of the server child it hands it to. */
export const LEGACY_SERVER_LEASE_NAMES = ["openmausbot-server.lease"] as const;
export const LEGACY_SERVER_CHILD_FOLDERS = [".openmausbot-server-child"] as const;
/** Where a checkpoint repository kept the refs that pin a running turn's commits. */
export const LEGACY_CHECKPOINT_LIVE_REFS = ["refs/omb-live/"] as const;
/** Earlier names of the product's own MCP servers, mapped to their current ones: saved tool selections name them, and
 * no custom server could take them. */
export const LEGACY_OWN_MCP_SERVER_RENAMES: Readonly<Record<string, string>> = {
  ogb: "fluffybot",
  openmausbot_connectors: "fluffybot_connectors",
  openmausbot_phone: "fluffybot_phone",
};
/** The folder, under the Discord bridge's working folder, it kept `discord-state.json` in. */
export const LEGACY_DISCORD_STATE_FOLDERS = [".dotbox"] as const;
/** How the desktop's browser-storage keys started (`omb-drafts`, `openmausbot.sidebarDensity`, `dotbox.cloud`), mapped to
 * how they start now; newest first, so of two old keys that now share a name the newer is kept. */
export const LEGACY_CLIENT_STATE_KEY_PREFIXES: Readonly<Record<string, string>> = {
  "dotbox.": "fluffybot.",
  "dotbox-": "fluffybot-",
  "omb-": "fluffybot-",
  "omb.": "fluffybot.",
  "omb:": "fluffybot:",
  "openmausbot.": "fluffybot.",
};

// Phone app.

/** What the phone app's SecureStore and AsyncStorage keys started with (`dotbox.gmi-key`), newest first. */
export const LEGACY_PHONE_KEY_PREFIXES = ["dotbox."] as const;

// Server: protocol and sign-in.

/** What an older server answers in `/api/health` as `app`. */
export const LEGACY_HEALTH_APPS = ["openmausbot"] as const;
/** The folder under which an older server answers its public routes (environment descriptor, custom-domain check). */
export const LEGACY_WELL_KNOWN_PREFIXES = ["/.well-known/openmausbot/"] as const;
/** Prefixes the product's own HTTP headers had, newest first. */
export const LEGACY_HEADER_PREFIXES = ["x-dotbox-", "x-omb-", "x-openmausbot-"] as const;
/** The prefix an older install gave a product header, unless LEGACY_HEADER_PREFIX_EXCEPTIONS names another. */
export const LEGACY_HEADER_DEFAULT_PREFIX = "x-omb-";
/** The headers an older install named with a prefix other than `x-omb-`, by their current name after `x-fluffybot-`. */
export const LEGACY_HEADER_PREFIX_EXCEPTIONS: Readonly<Record<string, string>> = {
  cli: "x-openmausbot-", "cli-owner": "x-openmausbot-", companion: "x-openmausbot-", "companion-auth": "x-openmausbot-",
  "companion-device": "x-openmausbot-", "control-token": "x-openmausbot-", "desktop-owner": "x-openmausbot-",
  folder: "x-openmausbot-", "test-capability": "x-openmausbot-", "test-org-library": "x-openmausbot-", version: "x-openmausbot-",
  handover: "x-dotbox-",
};
/** The header webhook senders were set up to carry their secret in. */
export const LEGACY_WEBHOOK_SECRET_HEADERS = ["x-openmaus-secret"] as const;
/** The session cookie's earlier name, before `<port>_<environment>`. */
export const LEGACY_SESSION_COOKIE_PREFIX = "omb_session_";
/** Prefixes of the session tokens and pairing credentials this server issued, which devices, browsers and bots still hold. */
export const LEGACY_SESSION_TOKEN_PREFIXES = ["omb_sess_"] as const;
export const LEGACY_PAIRING_CREDENTIAL_PREFIXES = ["omb_pair_"] as const;
/** How bots' model choices named a hosted workspace's managed OpenAI and OpenRouter models. */
export const LEGACY_MANAGED_MODEL_PREFIXES = { openai: "omb-managed-openai::", openrouter: "omb-managed-openrouter/" } as const;

// Server: host and machines.

/**
 * What the product named what it set up on a machine: systemd units (`openmausbot.service`, `openmausbot-sentinel`,
 * `openmausbot@<slug>.service`), launchd labels (`com.openmausbot.serve`), a fleet's folders (`/etc/openmausbot`),
 * the Sentinel's folder (`openmausbot-sentinel`), and Local VM and VPS containers (`openmausbot-computer`,
 * `com.openmausbot.local-vm`).
 */
export const LEGACY_HOST_ID = "openmausbot";
/** A fleet's workspace accounts (`omb-<slug>`), its Caddy sites folder in /etc/caddy, and its instance files' settings prefix. */
export const LEGACY_FLEET_USER_PREFIX = "omb-";
export const LEGACY_FLEET_CADDY_DIR = "omb.d";
export const LEGACY_FLEET_ENV_PREFIX = "OMB_";
/** The Bonjour service type the companion was advertised as, which the upstream phone and desktop apps browse for. */
export const LEGACY_BONJOUR_SERVICE_TYPES = ["_openmausbot._tcp"] as const;
/** What cloud computers' names started with: `ogb-<install>-<bot>-<hash>`, and before that `ogb-<bot>-<hash>`. */
export const LEGACY_BOAT_NAME_PREFIX = "ogb-";
/** The mark in a bot browser's saved-login file name (`omb-<sha256>-<session>.json`) and the record a Chrome profile keeps. */
export const LEGACY_BROWSER_RESTORE_KEY_PREFIX = "omb-";
export const LEGACY_BROWSER_PROFILE_RECORDS = ["omb-profile.json"] as const;
/** The mark in the name of an Ollama model made with a context window (`<model>-omb-<n>k`). */
export const LEGACY_OLLAMA_WINDOW_MARKS = ["omb"] as const;
/** What Droid's settings.json named the custom models the product added there. */
export const LEGACY_DROID_MODEL_ID_PREFIXES = ["custom:openmausbot-"] as const;
/** The connector's Docker volumes, containers and labels (`mausbot-data`, `com.mausbot.role`) and its host folder (`/etc/mausbot`). */
export const LEGACY_CONNECTOR_ID = "mausbot";
/** The bot box's AppArmor profile and seccomp file on a connector's server. */
export const LEGACY_CONNECTOR_APPARMOR_PROFILE = "omb-home-narrow";
export const LEGACY_CONNECTOR_SECCOMP_FILE = "seccomp-omb-home.json";

// Server: environment.

/** The prefix the connector's own settings had; a connector image the Admin picks may still read only these. */
export const LEGACY_CONNECTOR_ENV_PREFIX = "MAUSBOT_";
/** Hermes Agent's switches for the screenshot workaround, under the names a Hermes set up for the product before reads. */
export const LEGACY_HERMES_SCREENSHOT_COMPAT_ENV = {
  HERMES_FLUFFYBOT_SCREENSHOT_COMPAT: "HERMES_OPENMAUS_SCREENSHOT_COMPAT",
  HERMES_FLUFFYBOT_SCREENSHOT_COMPAT_MODEL: "HERMES_OPENMAUS_SCREENSHOT_COMPAT_MODEL",
} as const;

// Server: data folder.

/** The folder Sentinel kept its own files in, in the platform's state folder. */
export const LEGACY_SENTINEL_STATE_FOLDERS = ["openmausbot-sentinel"] as const;
/** The companion sidecar's own folder in the home folder, which holds the phones paired with it. */
export const LEGACY_COMPANION_DIR_NAMES = [".openmausbot-companion"] as const;

// Desktop app.

/** The desktop app's earlier names, newest first: its settings folder in the OS's app-data folder had that name, and
 * so had the entry its keys were sealed with in the OS key store (libsecret, KWallet, Keychain). */
export const LEGACY_DESKTOP_APP_NAMES = ["Dotbox"] as const;
/** The bridge the desktop app gave its pages (`window.ogb`), which pages served by older boxes call. */
export const LEGACY_DESKTOP_BRIDGE_NAMES = ["ogb"] as const;
/** Lending's login item on Linux: the autostart file, the argument that starts the app hidden, and its mark. */
export const LEGACY_AUTOSTART_FILE_NAMES = ["openmausbot.desktop"] as const;
export const LEGACY_HIDDEN_START_ARGS = ["--omb-hidden"] as const;
export const LEGACY_LENDING_MARKS = ["X-Dotbox-Lending=true", "X-OpenMausBot-Lending=true"] as const;
/** How a companion started the device tokens it gave a desktop paired with it, which that desktop keeps to reach it. */
export const LEGACY_DEVICE_TOKEN_PREFIXES = ["omb_"] as const;
/** What a file sync was still writing carried in its name (`.<name><tag><hex>`), as an interrupted older sync left it. */
export const LEGACY_SYNC_TEMP_TAGS = [".omb-sync-"] as const;
/** What a companion control plane deployed before answers its health check as (`service`). */
export const LEGACY_CONTROL_PLANE_SERVICES = ["openmausbot-control-plane"] as const;

// Fixed.

/**
 * The scope Expo Go keeps the phone app's SecureStore and AsyncStorage under: the manifest's `extra.scopeKey`, which
 * Expo CLI (SDK 58) makes `@anonymous/<slug>-<a random id>` for an offline build. This is the one release 10 served, so
 * a phone that opened it keeps its sign-in.
 */
export const PHONE_EXPO_GO_SCOPE_KEY = "@anonymous/dotbox-phone-a4ff9fe1-ef07-45c0-8067-e81d446c447e";

/** Home backups: the file's first bytes, and the HKDF info strings of its content key and of the key wraps. */
export const HOME_BACKUP_MAGIC = "DBXHOME1";
export const HOME_BACKUP_KEY_INFO = "dotbox home backup v1";
export const HOME_BACKUP_WRAP_INFO = "dotbox home backup key wrap v1";
/** Where a home backup's parts sit inside the sandbox that holds them, which snapshots made before keep. */
export const HOME_BACKUP_PARTS_DIR = "/var/lib/dotbox-home-backup";

/** A workspace backup's first line; it is also the AES-GCM associated data the backup was sealed with. */
export const WORKSPACE_BACKUP_HEADER = "OMB-WORKSPACE-1";

/** The label package ids are hashed with to recognise an installed package again. */
export const PACKAGE_INSTALL_HASH_LABEL = "omb-install:v1";

/**
 * Spoken with the upstream Cloud Admin and its services, which keep these names: the HMAC labels of the signed requests a
 * Cloud home sends, what a hosted workspace's readiness calls itself, the label a self-hosted Composio user's shared
 * account id is hashed with, and the HPKE info and AAD label the phones seal a credential with.
 */
export const BUG_REPORTS_SIGNING_LABEL = "omb-bug-reports-v1";
export const PAGES_SIGNING_LABEL = "omb-pages-v1";
export const TEAM_POLICY_SIGNING_LABEL = "omb-team-policy-v1";
export const HOSTED_READINESS_SERVICE = "openmausbot";
export const COMPOSIO_OWN_ACCOUNT_LABEL = "omb-composio-own:";
export const PHONE_CREDENTIAL_AAD_LABEL = "openmausbot-phone-credential-v1";
export const PHONE_CREDENTIAL_HPKE_INFO = "OpenMausBot phone credential v1";
/** Prefixes of the credentials the upstream Cloud issues: included AI, a desktop's X and pages access, a hosted workspace's models, an installation, a connector. */
export const UPSTREAM_TOKEN_PREFIXES = {
  includedAi: "omb_ai_", desktopRelay: "omb_xd_", pages: "omb_pd_", hostedWorkspace: "omb_workspace_", installation: "omb_install_",
} as const;

/**
 * The `runOn` value for "the bot's own setup" (the other is "cloud"). Routines, app triggers, webhooks, backups and
 * packages store and send it, older installs and Cloud homes read it, and routine fingerprints hash it; bots are shown
 * "bot" instead.
 */
export const RUN_ON_BOT = "maus" as const;

/** What both computers in a move write in place of their own data folder before hashing a routine, call, webhook or app
 * trigger, so the two compare one definition as equal whichever version each runs. */
export const MOVE_DEFINITION_DATA_ROOT = "/omb-data";
