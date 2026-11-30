// Served at POST /api/internal/computer/mcp behind a turn-scoped capability, so the Boat credential never leaves this server.
import type { ValidateFunction } from "ajv";
import { randomBytes } from "node:crypto";
import { runCommand, screenshotBoat } from "./boat.ts";
import { isolatedRemoteCommand } from "./boat-commands.ts";
import { isRedditAddress, REDDIT_REFUSAL } from "./browser/egress/reddit.ts";
import type { AppConfig } from "./config.ts";
import { controlRefusal, type ControlState } from "./control-client.ts";
import { HARNESS_CALL_BUDGET_MS } from "./harness-budget.ts";
import { compileToolSchema } from "./mcp-schema-validator.ts";
import { DESKTOP_MODE_OFF, DESKTOP_TOOL_NAMES, DESKTOP_TOOLS, desktopCommand, desktopResult } from "./desktop-tools.ts";
import { sandboxCommand } from "./sandbox-commands.ts";

const coordinate = { type: "integer", minimum: 0, maximum: 32767 };
const tool = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) =>
  ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });
const SHOWS_SCREEN = " Returns a screenshot taken right after.";
const SHOWS_PAGE = " Returns the page snapshot after it.";
const url = { type: "string", pattern: "^https?://", maxLength: 2000 };
const pageRef = { type: "string", pattern: "^@?e[0-9]{1,6}$", description: "An element ref from the latest page snapshot, such as @e12." };
export const CLOUD_COMPUTER_TOOLS = [
  tool("screenshot", "See the assigned cloud desktop at native pixel resolution."),
  tool("get_screen_size", "Get the cloud desktop width and height."),
  tool("click", `Click a point on the cloud desktop.${SHOWS_SCREEN}`, { x: coordinate, y: coordinate, button: { type: "string", enum: ["left", "middle", "right"] }, count: { type: "integer", minimum: 1, maximum: 3 } }, ["x", "y"]),
  tool("move", `Move the cloud mouse pointer.${SHOWS_SCREEN}`, { x: coordinate, y: coordinate }, ["x", "y"]),
  tool("drag", `Drag on the cloud desktop.${SHOWS_SCREEN}`, { x: coordinate, y: coordinate, to_x: coordinate, to_y: coordinate }, ["x", "y", "to_x", "to_y"]),
  tool("type_text", `Type Unicode text into the focused cloud application.${SHOWS_SCREEN}`, { text: { type: "string", maxLength: 4000 } }, ["text"]),
  tool("key_press", `Press an X11 key or shortcut.${SHOWS_SCREEN}`, { key: { type: "string", pattern: "^[A-Za-z0-9_+]+$", minLength: 1, maxLength: 100 } }, ["key"]),
  tool("scroll", `Scroll at a point on the cloud desktop.${SHOWS_SCREEN}`, { x: coordinate, y: coordinate, direction: { type: "string", enum: ["up", "down", "left", "right"] }, amount: { type: "integer", minimum: 1, maximum: 30 } }, ["x", "y", "direction"]),
  tool("open_url", `Request opening an HTTP or HTTPS URL in the cloud desktop browser.${SHOWS_SCREEN} The page may still be loading in it.`, { url }, ["url"]),
  tool("exec", "Run a shell command on the assigned cloud computer, as root: install software here (apt-get update && apt-get install -y …, pip, npm) and run it here. A command still running after about 100 seconds keeps going in the background as a job; read it with exec_output.", { command: { type: "string", minLength: 1, maxLength: 4000 } }, ["command"]),
  tool("exec_output", "Wait up to about 100 seconds for a job that exec left running on the cloud computer, then return its output and exit code, or its latest output while it still runs.", { job: { type: "string", pattern: "^[a-f0-9]{12}$" } }, ["job"]),
  tool("browser_open", `Open a URL in the cloud computer's Chrome and wait for it to load. For web pages prefer the browser_* tools: they read the page as text with element refs, which is faster and more exact than screenshots and clicks.${SHOWS_PAGE}`, { url }, ["url"]),
  tool("browser_snapshot", "Read the current page as an accessibility tree of its interactive elements, each with a ref (@e1, @e2, …) to click or fill. Refs change when the page does."),
  tool("browser_click", `Click a page element by its ref.${SHOWS_PAGE}`, { ref: pageRef }, ["ref"]),
  tool("browser_fill", "Clear a page input by its ref and type text into it.", { ref: pageRef, text: { type: "string", maxLength: 4000 } }, ["ref", "text"]),
  tool("browser_press", `Press a key in the page, such as Enter, Tab, Escape or Control+a.${SHOWS_PAGE}`, { key: { type: "string", pattern: "^[A-Za-z0-9+]{1,40}$" } }, ["key"]),
  tool("browser_scroll", "Scroll the page.", { direction: { type: "string", enum: ["up", "down", "left", "right"] }, pixels: { type: "integer", minimum: 1, maximum: 20_000 } }, ["direction"]),
  tool("browser_read", "Read the current page's main text."),
  tool("browser_back", `Go back to the previous page.${SHOWS_PAGE}`),
];/** Calls that point at no place on the screen, so the call that woke the computer may still make them once it is up. */
export const CALLS_SAFE_AFTER_WAKE: ReadonlySet<string> = new Set(["screenshot", "get_screen_size", "open_url", "exec", "exec_output",
  "browser_open", "browser_snapshot", "browser_read"]);

/** A command's job on the computer: its script, output, errors and, once it ends, its exit code. */
const JOB_DIR = "/tmp/fluffybot-jobs";
const JOB_RUNNING = "__FLUFFYBOT_JOB_RUNNING__";
const JOB_KEPT_MS = 6 * 60 * 60_000;
/** Jobs still running on each owner's computer: while one runs the computer is in use, so it is not put to sleep. */
const runningJobs = new Map<string, Map<string, number>>();

/** Whether a job exec started on `owner`'s computer may still be running. */
export function cloudJobsRunning(owner: string, now = Date.now()): boolean {
  const jobs = runningJobs.get(owner);
  if (!jobs) return false;
  for (const [job, startedAt] of jobs) if (now - startedAt > JOB_KEPT_MS) jobs.delete(job);
  if (!jobs.size) runningJobs.delete(owner);
  return jobs.size > 0;
}

/** Waits up to `waitSeconds` for job `id` to end, then prints its output and exits with its code; while it runs, prints
 * the running marker and its latest output instead. */
function jobResult(id: string, waitSeconds: number): string {
  const ticks = Math.max(1, Math.round(waitSeconds * 5));
  return [
    `d=${JOB_DIR}/${id}`,
    `[ -d "$d" ] || { echo "There is no job ${id} on this computer: it was read already, or the computer restarted." >&2; exit 2; }`,
    `for i in $(seq 1 ${ticks}); do [ -f "$d/exit" ] && break; sleep 0.2; done`,
    `if [ -f "$d/exit" ]; then cat "$d/out"; cat "$d/err" >&2; code=$(cat "$d/exit"); rm -rf "$d"; exit "$code"; fi`,
    `echo "${JOB_RUNNING}"; tail -c 3000 "$d/out"; tail -c 1000 "$d/err" >&2; exit 0`,
  ].join("\n");
}

/** Starts `command` as job `id` in its own session, so it outlives this call, and waits for it as jobResult does. */
function jobCommand(command: string, id: string, waitSeconds: number): string {
  return [
    `d=${JOB_DIR}/${id}`,
    `mkdir -p "$d" && printf %s ${quote(Buffer.from(command).toString("base64"))} | base64 -d > "$d/cmd"`,
    `setsid nohup /bin/bash -c '/bin/bash "$1" > "$2/out" 2> "$2/err" < /dev/null; echo $? > "$2/exit"' _ "$d/cmd" "$d" > /dev/null 2>&1 < /dev/null &`,
    jobResult(id, waitSeconds),
  ].join("\n");
}

/** A call the gate let through while no Boat had landed for the turn. */
export const CLOUD_COMPUTER_NOT_READY = "The cloud computer is not ready. This call was not performed. Take a fresh screenshot in a moment.";
export const CLOUD_COMPUTER_LATE = "The cloud computer did not answer in time. This call may still have run; take a fresh screenshot before repeating it.";
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
const buttons: Record<string, number> = { left: 1, middle: 2, right: 3 };
const scrollButtons: Record<string, number> = { up: 4, down: 5, left: 6, right: 7 };
const SETTLE_MS: Record<string, number> = { click: 300, move: 200, drag: 300, type_text: 300, key_press: 300, scroll: 300, open_url: 1500 };
const CDP_UP = "curl -sf --max-time 2 http://127.0.0.1:9222/json/version >/dev/null";
/** Chrome needs about 20 s on 2 vCPUs before its CDP port answers. */
const ENSURE_BROWSER = `{ ${CDP_UP} || { ${sandboxCommand("browser")} about:blank >/dev/null 2>&1; for i in $(seq 120); do ${CDP_UP} && break; sleep 0.5; done; }; }`;
const AGENT_BROWSER = "agent-browser --cdp 9222";
const PAGE_SNAPSHOT = `${AGENT_BROWSER} snapshot -i -c`;
const MAX_PAGE_TEXT = 60_000;

let validators: Map<string, ValidateFunction> | undefined;

/** x and y reach the remote shell unquoted, so only the advertised integer schema stands between a model's arguments and a command line.
 * A cloud computer browses from a data centre, so it never opens Reddit. */
export function cloudComputerCallProblem(name: unknown, args: unknown): string | null {
  validators ??= new Map([...CLOUD_COMPUTER_TOOLS, ...DESKTOP_TOOLS].map(entry => [entry.name, compileToolSchema(entry.inputSchema)]));
  const validate = typeof name === "string" ? validators.get(name) : undefined;
  if (!validate) return "Unknown cloud computer tool. Use one of the advertised computer tools.";
  if (!args || typeof args !== "object" || Array.isArray(args) || !validate(args)) {
    return "Tool arguments do not match the advertised input schema; use its required fields and types.";
  }
  if ((name === "open_url" || name === "browser_open") && isRedditAddress(String((args as { url: unknown }).url))) return REDDIT_REFUSAL;
  return null;
}

export type CloudComputerResult = {
  content: Array<{ type: "text"; text: string } | { type: "image"; mimeType: string; data: string }>;
  isError?: boolean;
};

/** The caller has already checked the arguments and the person's control. */
export async function runCloudComputerTool(
  cfg: AppConfig,
  boxId: string,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
  options: { owner?: string; waitMs?: number } = {},
): Promise<CloudComputerResult> {
  const problem = cloudComputerCallProblem(name, args);
  if (problem) return { isError: true, content: [{ type: "text", text: problem }] };
  signal.throwIfAborted();
  if (DESKTOP_TOOL_NAMES.has(name)) {
    const result = await runCommand(cfg, boxId, isolatedRemoteCommand(desktopCommand(name, args)), { signal });
    signal.throwIfAborted();
    return desktopResult(result);
  }
  if (name === "screenshot") {
    const shot = await screenshotBoat(cfg, "", boxId, { signal, nativeSize: true });
    signal.throwIfAborted();
    return { content: [{ type: "image", mimeType: "image/jpeg", data: shot.png }] };
  }
  const a = args;
  if (name.startsWith("browser_")) return browserResult(await runCommand(cfg, boxId, isolatedRemoteCommand(browserCommand(name, a)), { signal }), signal);
  if (name === "exec" || name === "exec_output") {
    const waitSeconds = Math.max(1, Math.min(100, Math.floor((options.waitMs ?? 100_000) / 1000)));
    const id = name === "exec" ? randomBytes(6).toString("hex") : String(a.job);
    const script = name === "exec" ? jobCommand(String(a.command), id, waitSeconds) : jobResult(id, waitSeconds);
    const result = await runCommand(cfg, boxId, isolatedRemoteCommand(script), { signal });
    signal.throwIfAborted();
    const jobs = options.owner ? runningJobs.get(options.owner) ?? new Map<string, number>() : null;
    if (result.ok && result.stdout.startsWith(JOB_RUNNING)) {
      if (jobs && options.owner) {
        if (!jobs.has(id)) jobs.set(id, Date.now());
        runningJobs.set(options.owner, jobs);
      }
      const latest = result.stdout.slice(JOB_RUNNING.length).trim();
      return { content: [{ type: "text", text: `Still running on the computer as job ${id}; it keeps going in the background. Read it with exec_output {"job": "${id}"}.${latest ? `\nLatest output:\n${latest}` : ""}${result.stderr.trim() ? `\nLatest errors:\n${result.stderr.trim()}` : ""}` }] };
    }
    jobs?.delete(id);
    return { isError: !result.ok, content: [{ type: "text", text: JSON.stringify(result) }] };
  }
  const mouse = `xdotool mousemove ${a.x} ${a.y}`;
  let command: string;
  switch (name) {
    case "get_screen_size": command = "xdotool getdisplaygeometry"; break;
    case "click": command = `${mouse} click --repeat ${a.count ?? 1} --delay 100 ${buttons[String(a.button ?? "left")]}`; break;
    case "move": command = mouse; break;
    case "drag": command = `${mouse} mousedown 1 sleep 0.1 mousemove ${a.to_x} ${a.to_y} sleep 0.1 mouseup 1`; break;
    case "type_text": command = `printf %s ${quote(Buffer.from(String(a.text)).toString("base64"))} | base64 -d | xclip -selection clipboard && xdotool key --clearmodifiers ctrl+v`; break;
    case "key_press": command = `xdotool key --clearmodifiers ${quote(String(a.key))}`; break;
    case "scroll": command = `${mouse} click --repeat ${a.amount ?? 3} --delay 80 ${scrollButtons[String(a.direction)]}`; break;
    case "open_url": command = `nohup xdg-open ${quote(String(a.url))} >/dev/null 2>&1 </dev/null &`; break;
    default: return { isError: true, content: [{ type: "text", text: "Unknown cloud computer tool." }] };
  }
  const result = await runCommand(cfg, boxId, isolatedRemoteCommand(command), { signal });
  signal.throwIfAborted();
  const summary = name === "open_url" && result.ok
    ? "Browser launch requested. The page may still be loading in the screenshot; take another before relying on it."
    : JSON.stringify(result);
  const settleMs = SETTLE_MS[name];
  if (!result.ok || settleMs === undefined) return { isError: !result.ok, content: [{ type: "text", text: summary }] };
  return { content: [{ type: "text", text: summary }, await screenAfter(cfg, boxId, settleMs, signal)] };
}

async function screenAfter(cfg: AppConfig, boxId: string, settleMs: number, signal: AbortSignal): Promise<CloudComputerResult["content"][number]> {
  try {
    const shot = await screenshotBoat(cfg, "", boxId, { signal, nativeSize: true, settleMs });
    return { type: "image", mimeType: "image/jpeg", data: shot.png };
  } catch (error) {
    signal.throwIfAborted();
    return { type: "text", text: `The action ran, but the screenshot after it failed (${error instanceof Error ? error.message : "error"}); take one before continuing.` };
  }
}

/** Arguments are already schema-checked; every free-text value is quoted. */
function browserCommand(name: string, a: Record<string, unknown>): string {
  const ref = () => quote(`@${String(a.ref).replace(/^@/, "")}`);
  const thenSnapshot = (step: string) => `${ENSURE_BROWSER} && ${AGENT_BROWSER} ${step} && ${PAGE_SNAPSHOT}`;
  /** A click or key can start a navigation a moment later; the snapshot waits for the page it leads to. */
  const thenSettledSnapshot = (step: string) =>
    `${ENSURE_BROWSER} && ${AGENT_BROWSER} ${step} && { ${AGENT_BROWSER} wait 300 >/dev/null; ${AGENT_BROWSER} wait --load domcontentloaded >/dev/null 2>&1; ${PAGE_SNAPSHOT}; }`;
  switch (name) {
    case "browser_open": return thenSnapshot(`open ${quote(String(a.url))}`);
    case "browser_snapshot": return `${ENSURE_BROWSER} && ${PAGE_SNAPSHOT}`;
    case "browser_click": return thenSettledSnapshot(`click ${ref()}`);
    case "browser_fill": return `${ENSURE_BROWSER} && ${AGENT_BROWSER} fill ${ref()} ${quote(String(a.text))}`;
    case "browser_press": return thenSettledSnapshot(`press ${quote(String(a.key))}`);
    case "browser_scroll": return `${ENSURE_BROWSER} && ${AGENT_BROWSER} scroll ${String(a.direction)} ${Number(a.pixels ?? 600)}`;
    case "browser_read": return `${ENSURE_BROWSER} && ${AGENT_BROWSER} get text body`;
    case "browser_back": return thenSettledSnapshot("back");
    default: throw new Error("Unknown browser tool.");
  }
}

function browserResult(result: { ok: boolean; exitCode: number | null; stdout: string; stderr: string }, signal: AbortSignal): CloudComputerResult {
  signal.throwIfAborted();
  const out = result.ok
    ? result.stdout.trim() || "Done."
    : result.stderr.trim() || result.stdout.trim() || `The browser command failed (exit ${result.exitCode ?? "unknown"}).`;
  const text = out.length > MAX_PAGE_TEXT ? `${out.slice(0, MAX_PAGE_TEXT)}\n… (cut at ${MAX_PAGE_TEXT} characters)` : out;
  return { isError: !result.ok, content: [{ type: "text", text }] };
}
/** The order is the safety argument: arguments, then the control gate (which may create or wake the Boat), then the Boat
 * read; the turn's capability must be live before and after the Boat acts. Listing touches no Boat. */
export async function cloudComputerRpc(
  request: { method?: unknown; params?: unknown } | null | undefined,
  deps: {
    cfg: AppConfig;
    /** The Boat this call acts on, read after the gate. */
    boxId(): string | null | undefined;
    gate(name?: string): Promise<Pick<ControlState, "held" | "reason" | "blockedReason">>;
    assertActive(): void;
    signal: AbortSignal;
    /** The whole call, the gate's wait included, answers within this. */
    budgetMs?: number;
    /** FluffyBot: the person asked for desktop (accessibility-tree) control in this turn. */
    desktopMode?(): boolean;
    /** Whose computer this is, so a job left running keeps it awake. */
    owner?: string;
  },
): Promise<{ tools: Array<(typeof CLOUD_COMPUTER_TOOLS)[number] | (typeof DESKTOP_TOOLS)[number]> } | CloudComputerResult> {
  const deadline = Date.now() + (deps.budgetMs ?? HARNESS_CALL_BUDGET_MS);
  if (request?.method === "tools/list") {
    deps.assertActive();
    return { tools: deps.desktopMode?.() ? [...CLOUD_COMPUTER_TOOLS, ...DESKTOP_TOOLS] : CLOUD_COMPUTER_TOOLS };
  }
  if (request?.method !== "tools/call") throw Object.assign(new Error("unsupported computer method"), { status: 400 });
  const params = (request.params && typeof request.params === "object" ? request.params : {}) as { name?: unknown; arguments?: unknown };
  const args = params.arguments ?? {};
  const problem = cloudComputerCallProblem(params.name, args);
  if (problem) return { isError: true, content: [{ type: "text", text: problem }] };
  if (DESKTOP_TOOL_NAMES.has(params.name as string) && !deps.desktopMode?.()) return { isError: true, content: [{ type: "text", text: DESKTOP_MODE_OFF }] };
  const control = await deps.gate(params.name as string);
  deps.assertActive();
  if (control.held) return { isError: true, content: [{ type: "text", text: controlRefusal(control) }] };
  const boxId = deps.boxId();
  if (!boxId) return { isError: true, content: [{ type: "text", text: CLOUD_COMPUTER_NOT_READY }] };
  const late = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
  let result: CloudComputerResult;
  try {
    result = await runCloudComputerTool(deps.cfg, boxId, params.name as string, args as Record<string, unknown>, AbortSignal.any([deps.signal, late]),
      { ...(deps.owner ? { owner: deps.owner } : {}), waitMs: deadline - Date.now() - 15_000 });
  } catch (error) {
    if (!late.aborted || deps.signal.aborted) throw error;
    return { isError: true, content: [{ type: "text", text: CLOUD_COMPUTER_LATE }] };
  }
  deps.assertActive();
  return result;
}
