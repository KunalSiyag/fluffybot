import { CLI_NAME, INSTALL_HINT } from "./cli-name.ts";

export { HEADLESS_VERBS as HEADLESS_VERB_NAMES } from "./headless/args.ts";

export const HEADLESS_USAGE = `Drive a running workspace (scripts, CI, other agents):
  ${CLI_NAME} doctor                    check the server answers and an engine is ready
  ${CLI_NAME} bots | channels | models  your bots, your rooms, the engines and their models
  ${CLI_NAME} run BOT "do this"         give a bot one job and wait until it and every teammate it asked are done
  ${CLI_NAME} send BOT "text"           send one message and return at once
  ${CLI_NAME} wait BOT                  wait on work already running
  ${CLI_NAME} messages BOT              the latest messages of a conversation
  ${CLI_NAME} interrupt BOT [--tree]    press Stop (--tree: and every teammate on its job)
  ${CLI_NAME} export BOT --out DIR      write a job's transcripts, files and screens to DIR
  ${CLI_NAME} events [--job THREAD]     the server's live events as JSON lines
  ${CLI_NAME} team apply FILE           make the workspace match a team file (team export writes one)
  ${CLI_NAME} engine set claude --key-env ANTHROPIC_API_KEY   give it an engine without a screen
  ${CLI_NAME} connect URL --code CODE --out FILE              get a token for a workspace elsewhere
  ${CLI_NAME} new-bot | new-channel | set-model | edit | mcp

  Server: --url URL (or FLUFFYBOT_URL), --port N (or FLUFFYBOT_PORT), else this computer's.
  Token: FLUFFYBOT_TOKEN or --token-file FILE. --json prints one JSON document;
  progress goes to stderr (--quiet drops it). ${CLI_NAME} help VERB for the details.`;

const OPTIONS_COLUMN = " ".repeat(`  ${CLI_NAME} serve `.length);
const ALTERNATIVES_COLUMN = OPTIONS_COLUMN.slice(2);

export const USAGE = `${CLI_NAME} — your team of AI bots, ready in a few steps

  ${CLI_NAME}                         set up once, then open your workspace
  ${CLI_NAME} setup [--data-dir DIR]
  ${CLI_NAME} start [the same options as serve]
  ${CLI_NAME} serve [--port 8799] [--data-dir DIR] [--label NAME]
${OPTIONS_COLUMN}[--public-url https://host] [--tailscale | --tunnel | --domain HOST] [--no-pair]
  ${CLI_NAME} pair  [--label NAME] [--client] [--phone ios|android]
${OPTIONS_COLUMN}[--public-url https://host]
  ${CLI_NAME} sessions [revoke ID]
  ${CLI_NAME} status
  ${CLI_NAME} login [--email you@example.com]
  ${CLI_NAME} logout
  ${CLI_NAME} access list | add EMAIL [--chat-only] | remove EMAIL
  ${CLI_NAME} service install [--domain HOST | --tunnel | --tailscale] [--port N] [--data-dir DIR] | uninstall
${OPTIONS_COLUMN}[--sentinel]   (the health scan below, every two minutes, instead of the server)
  ${CLI_NAME} sentinel [--data-dir DIR] [--out DIR] [--once] [--json]   (read-only health scan; see --help)
  ${CLI_NAME} browser install [--with-deps] | status
  ${CLI_NAME} fleet init --domain HOST [--operator USER] | create NAME --admin EMAIL [--member EMAIL] [--brand FILE]
${OPTIONS_COLUMN}[--anthropic-key-file FILE] [--cap USD] [--license-key KEY] [--memory 1G]
${ALTERNATIVES_COLUMN}| list | users NAME add|remove EMAIL [--chat-only] | suspend NAME | resume NAME
${ALTERNATIVES_COLUMN}| delete NAME --yes [--keep-data] | upgrade   (all take --dry-run)
${ALTERNATIVES_COLUMN}| agent [--socket PATH] [--group USER]   (root; installed by init --operator)

setup   choose AI access and optional phone access; keep existing bots and chats
start   same as ${CLI_NAME}: use your saved settings and open the workspace
serve   starts the server without prompts and prints a pairing link + QR code
pair    mints a pairing code against a running server (--client: chat only)
sessions lists paired devices; "sessions revoke ID" signs one out
status  what the server says about itself
login   signs this machine in to a FluffyBot account (an emailed code)
        and reserves its public address for --tunnel
logout  releases that address and signs out
access  who may sign in with an emailed code at /pair: an address or
        @domain; --chat-only gives chat and approvals without settings.
        Takes effect at once, no restart.
service keep the server running across reboots: writes a systemd unit
        (Linux) or a launchd agent (macOS) for the same serve options and
        prints the commands that install it. Install the package
        permanently first: ${INSTALL_HINT}.
browser install: the bots' browser engine (agent-browser, pinned) into the
        data dir, and Chrome for Testing into the user's browser cache.
        --with-deps also installs
        the Linux libraries Chrome needs (run as root once). Then run
        browser install as the user running serve, from that user's home.
        status: what the current user and data directory have.
fleet   many client workspaces on one Linux server, each its own account,
        service, data folder, brand, sign-in list and keys at NAME.HOST
        behind the system Caddy. Plans are printed unless run as root;
        --dry-run always prints. Install the package permanently first.
        init --operator USER also installs the fleet agent, a root service
        on a Unix socket only USER may open, so the workspace running as
        USER manages the others from Settings → Installations.

--tailscale  serve over your tailnet: Tailscale terminates HTTPS and the
             link uses this machine's MagicDNS name (needs Tailscale signed in
             and HTTPS certificates enabled for the tailnet)
--tunnel     serve at a public https://c-… address through a
             Cloudflare tunnel: no domain, no proxy, no open port. Run
             \`${CLI_NAME} login\` once on this machine first.
--domain     serve at https://HOST on your own domain: a pinned Caddy is
             downloaded once and run alongside the server, and gets the
             certificate itself. Point the domain's DNS at this machine and
             open ports 80 and 443.

--no-open   do not open a browser window
--no-pair   skip phone setup and do not print a pairing code
--local     start locally this time, ignoring saved remote-access settings

${HEADLESS_USAGE}

To install, ${INSTALL_HINT}; then type \`${CLI_NAME}\`.
In a checkout of the source, \`pnpm fluffybot\` runs it without installing. Node 24+ is required.
`;
