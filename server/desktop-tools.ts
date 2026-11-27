// FluffyBot desktop control mode. Screenshots and mouse clicks (CLOUD_COMPUTER_TOOLS) are always there; when the person
// asks for it, by starting a message with "!desktop", the turn also gets vercel-labs/agent-desktop's accessibility-tree
// tools: read an app as a tree of elements with refs, act on a ref, and only fall back to pixels when the tree is empty.
import type { WireMessage } from "../shared/wire.ts";
import { sandboxCommand } from "./sandbox-commands.ts";

export const DESKTOP_MARKER = "!desktop";

/** True when the latest thing the person typed in this conversation asked for desktop control. Words an app sent
 * (fromApp), another bot asked (peerAsk) or a relay carried (relayed) are not the person typing. */
export function desktopModeRequested(messages: readonly Pick<WireMessage, "role" | "kind" | "text" | "peerAsk" | "fromApp" | "relayed">[]): boolean {
  const latest = messages.findLast((message) => message.role === "user" && message.kind === "text" && !message.peerAsk && !message.fromApp && !message.relayed);
  return Boolean(latest?.text?.trimStart().toLowerCase().startsWith(DESKTOP_MARKER));
}

type Schema = Record<string, unknown>;
const tool = (name: string, description: string, properties: Schema = {}, required: string[] = []) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
});

const REF_PATTERN = "^@[A-Za-z0-9]+:e[0-9]+$";
const ref = { type: "string", pattern: REF_PATTERN, description: "An element ref from the latest desktop_snapshot, such as @s8f3k2p9:e12." };
const app = { type: "string", minLength: 1, maxLength: 200, description: "App name exactly as desktop_list_apps prints it." };
const text = (max: number) => ({ type: "string", maxLength: max });

const GUIDE = [
  "Desktop control mode: read apps through their accessibility tree instead of guessing from pixels.",
  "Loop: desktop_list_apps → desktop_snapshot (big app: skeleton=true first, then root=<ref> to drill in) → act on a ref → snapshot again to confirm.",
  "Refs belong to one snapshot; take a new snapshot after the UI changes. Prefer desktop_input set-value over typing.",
  "If a snapshot is empty or an element is missing (canvas apps, terminals, games), fall back to screenshot + click.",
  "Errors are JSON with error.code and error.suggestion; retry only when error.disposition.retry is \"safe\".",
].join(" ");

export const DESKTOP_TOOLS = [
  tool("desktop_list_apps", "List the apps running on the cloud desktop and the names other desktop tools take."),
  tool("desktop_launch", "Launch an app on the cloud desktop by its command or desktop name, then wait for it before a snapshot.", {
    app,
    args: { type: "array", items: text(500), maxItems: 8, description: "Arguments for the app, such as a URL or a file path." },
  }, ["app"]),
  tool("desktop_snapshot", `See an app as an accessibility tree with element refs. ${GUIDE}`, {
    app,
    root: { ...ref, description: "Only the subtree under this ref." },
    skeleton: { type: "boolean", description: "A shallow map of a big app, to choose a region to drill into." },
    surface: { type: "string", enum: ["focused", "menu", "menubar", "sheet", "popover", "alert"], description: "Which surface to read; default the focused window." },
  }),
  tool("desktop_find", "Find elements by role and/or name without a full snapshot.", {
    app,
    root: ref,
    role: { type: "string", maxLength: 60, description: "button, textfield, checkbox, link, menuitem, …" },
    name: text(200),
    exact: { type: "boolean" },
    first: { type: "boolean", description: "Return only the first match." },
  }),
  tool("desktop_act", "Act on one element by its ref.", {
    action: { type: "string", enum: ["click", "double-click", "right-click", "focus", "clear", "check", "uncheck", "toggle", "expand", "collapse", "scroll-to"] },
    ref,
  }, ["action", "ref"]),
  tool("desktop_input", "Put text into an element: set-value replaces its value (preferred), type types it key by key, select picks an option by name.", {
    action: { type: "string", enum: ["set-value", "type", "select"] },
    ref,
    value: text(4000),
  }, ["action", "ref", "value"]),
  tool("desktop_scroll", "Scroll inside an element.", {
    ref,
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer", minimum: 1, maximum: 30 },
  }, ["ref", "direction"]),
  tool("desktop_press", "Press a key or shortcut in the focused app, such as return, escape, ctrl+s.", {
    keys: { type: "string", pattern: "^[A-Za-z0-9_+-]{1,60}$" },
  }, ["keys"]),
  tool("desktop_wait", "Wait until text, a window or an element appears, instead of sleeping.", {
    app,
    text: text(200),
    window: text(200),
    element: ref,
    timeout_ms: { type: "integer", minimum: 100, maximum: 60_000 },
  }),
];

export const DESKTOP_TOOL_NAMES: ReadonlySet<string> = new Set(DESKTOP_TOOLS.map((entry) => entry.name));

export const DESKTOP_MODE_OFF = `Desktop control is off for this turn. The person turns it on by starting a message with ${DESKTOP_MARKER}; use screenshot and click meanwhile.`;

const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
const refOk = (value: unknown): value is string => typeof value === "string" && new RegExp(REF_PATTERN).test(value);

/** The shell command for one desktop tool call; arguments are already schema-checked, and every value is quoted. */
export function desktopCommand(name: string, args: Record<string, unknown>): string {
  const argv: string[] = [];
  const flag = (option: string, value: unknown) => {
    if (typeof value === "string" && value) argv.push(option, quote(value));
  };
  switch (name) {
    case "desktop_list_apps":
      argv.push("list-apps");
      break;
    case "desktop_launch":
      argv.push("launch", quote(String(args.app)));
      for (const arg of (args.args as string[] | undefined) ?? []) argv.push(`--arg=${quote(arg)}`);
      break;
    case "desktop_snapshot":
      argv.push("snapshot");
      flag("--app", args.app);
      if (refOk(args.root)) argv.push("--root", args.root);
      if (args.skeleton === true) argv.push("--skeleton");
      flag("--surface", args.surface);
      argv.push("-i", "--compact");
      break;
    case "desktop_find":
      argv.push("find");
      flag("--app", args.app);
      if (refOk(args.root)) argv.push("--root", args.root);
      flag("--role", args.role);
      flag("--name", args.name);
      if (args.exact === true) argv.push("--exact");
      if (args.first === true) argv.push("--first");
      break;
    case "desktop_act":
      if (!refOk(args.ref)) throw new Error("ref must come from a desktop_snapshot");
      argv.push(String(args.action), args.ref);
      break;
    case "desktop_input":
      if (!refOk(args.ref)) throw new Error("ref must come from a desktop_snapshot");
      argv.push(String(args.action), args.ref, quote(String(args.value)));
      break;
    case "desktop_scroll":
      if (!refOk(args.ref)) throw new Error("ref must come from a desktop_snapshot");
      argv.push("scroll", args.ref, "--direction", String(args.direction), "--amount", String(args.amount ?? 3));
      break;
    case "desktop_press":
      argv.push("press", quote(String(args.keys)));
      break;
    case "desktop_wait":
      argv.push("wait");
      flag("--app", args.app);
      flag("--text", args.text);
      flag("--window", args.window);
      if (refOk(args.element)) argv.push("--element", args.element);
      argv.push("--timeout", String(args.timeout_ms ?? 10_000));
      break;
    default:
      throw new Error("Unknown desktop tool.");
  }
  // fluffybot-exec joins the desktop's D-Bus and accessibility session; without it (a plain image) run the CLI as is.
  return `${sandboxCommand("exec")} agent-desktop ${argv.join(" ")}`;
}

const MAX_RESULT = 60_000;

/** A desktop tool's result as the model reads it: agent-desktop's JSON envelope, trimmed to a sane size. */
export function desktopResult(result: { ok: boolean; exitCode: number | null; stdout: string; stderr: string }) {
  const out = result.stdout.trim() || result.stderr.trim() || JSON.stringify({ ok: false, error: { code: "NO_OUTPUT", exitCode: result.exitCode } });
  const text = out.length > MAX_RESULT
    ? `${out.slice(0, MAX_RESULT)}\n… (cut at ${MAX_RESULT} characters: use skeleton=true or root=<ref> for a smaller snapshot)`
    : out;
  return { isError: !result.ok, content: [{ type: "text" as const, text }] };
}
