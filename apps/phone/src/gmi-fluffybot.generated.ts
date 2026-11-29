// Generated from shared/gmi-fluffybot.ts by scripts/gen-shared-copies.mjs. Edit that file, then run the script.
/**
 * A person's own FluffyBot, found or created in their GMI account with their GMI API key.
 *
 * This file is the one source for the desktop and phone copies (scripts/gen-shared-copies.mjs), so it uses only
 * what Hermes, Electron's main process and Node all have: fetch, AbortController and timers.
 */
import { PRODUCT_ID } from "./brand.generated";
import { LEGACY_GMI_DEPLOYMENT_PREFIXES, LEGACY_GMI_TASK_NAMES, LEGACY_HANDOVER_PATHS } from "./legacy-names.generated";
import { HEADER_PREFIX, legacyHeaderName } from "./product-headers.generated";
import { ENVIRONMENT_PATH, wellKnownPaths } from "./server-identity.generated";

/** GMI's agents gateway (docs/fluffybot/agentbox-api.md). */
export const GMI_AGENTS_API = "https://api.gmi-serving.com/v1/agents";

export const GMI_KEY_PATTERN = /^[\x21-\x7e]{8,256}$/;

/** An Expo account name as Expo CLI writes it into the manifest Expo Go loads. */
export const EXPO_USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export interface FluffyBotRelease {
  /**
   * The GMI deployment's name. A deployment keeps the image and settings it was made with, so every image gets its
   * own name, and a FluffyBot made for an Expo account adds that account to it.
   */
  title: string;
  image: string;
  idc: string;
  instanceType: string;
  /** Settings that are not secrets. The person's key is added as the secret GMI_AGENTBOX_API_KEY. */
  env: Record<string, string>;
}

export const FLUFFYBOT_RELEASE: FluffyBotRelease = {
  title: "fluffybot-app-14",
  image: "docker.io/kunalsiyag1/fluffybot:app-14",
  idc: "us-central-iowa1",
  instanceType: "gmi.container.intel.x4660.large",
  env: {
    OPENAI_COMPAT_URL: "https://api.gmi-serving.com/v1",
    OPENAI_COMPAT_MODEL: "openai/gpt-6-astra",
    GMI_AGENTBOX_API_VERSION: "v2",
    FLUFFYBOT_AGENTBOX_AGENT: "fluffybot-desktop",
    FLUFFYBOT_AGENTBOX_SANDBOX_IMAGE: "docker.io/kunalsiyag1/fluffybot-sandbox:app-11",
    FLUFFYBOT_AGENTBOX_RESUME_CMD: "/usr/local/bin/fluffybot-desktop-start",
    FLUFFYBOT_HANDOVER: "previous",
  },
};

export type FluffyBotStep = "key" | "find" | "create" | "build" | "start" | "boot";

export type FluffyBotSetupCode =
  /** GMI refused the key. */
  | "bad-key"
  /** GMI or the FluffyBot server could not be reached. */
  | "offline"
  /** The account has no FluffyBot and this call was not allowed to create one. */
  | "no-fluffybot"
  /** GMI answered, and said no; the message is GMI's own. */
  | "gmi"
  | "bad-expo-username"
  | "timeout";

export class FluffyBotSetupError extends Error {
  readonly code: FluffyBotSetupCode;
  constructor(code: FluffyBotSetupCode, message: string) {
    super(message);
    this.name = "FluffyBotSetupError";
    this.code = code;
  }
}

export interface EnsureFluffyBotOptions {
  fetcher?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  apiBase?: string;
  release?: FluffyBotRelease;
  /** Creating a FluffyBot starts a container GMI bills the person for, so only a sign-in they started may do it. */
  create?: boolean;
  onStep?: (step: FluffyBotStep) => void;
  /**
   * The Expo account Expo Go is signed in to on the person's iPhone. Expo Go for iOS (since its SDK 57 release) opens
   * a development project only when the manifest names that account, so a FluffyBot created by this call serves its
   * phone app for it.
   */
  expoUsername?: string;
  /** How long a new container may take from launch to answering. */
  startTimeoutMs?: number;
  /**
   * Start this release's FluffyBot even though another one runs. The new one takes the running one's home (chats, bots,
   * keys, sign-ins) before it starts, when that one can send it; the old one then stays stopped until it is deleted.
   */
  replace?: boolean;
  /** Told the new container's address as soon as GMI runs it, before its server answers. */
  onStarted?: (origin: string) => void;
  /** A container just deleted, which GMI may list as running for a while yet. */
  ignoreTask?: string;
}

export interface EnsuredFluffyBot {
  origin: string;
  created: boolean;
  /** The GMI task the FluffyBot runs as, when GMI listed it. */
  taskId?: string;
  /** The setup it was started from; another one than `deploymentTitle` names is an older release or Expo account. */
  deployment?: string;
  /** Its server has stopped answering, though the box runs and can still send its home to a newer one. */
  serverDown?: boolean;
}

interface GmiTask {
  id: string;
  status: string;
  endpoint: string;
  deployment: string;
  name: string;
  lastError: string;
  /** When GMI started it, in ms since the epoch; 0 when GMI did not say. */
  createdAt: number;
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

function readTask(raw: unknown): GmiTask | null {
  if (!raw || typeof raw !== "object") return null;
  const task = raw as Record<string, unknown>;
  const id = text(task.id) || text(task.task_id);
  if (!id) return null;
  return {
    id,
    status: text(task.task_status) || text(task.status),
    endpoint: text(task.endpoint_url),
    deployment: text(task.deployment_slug),
    name: text(task.display_name),
    lastError: text(task.last_error),
    createdAt: Date.parse(text(task.created_at)) || 0,
  };
}

const DEPLOYMENT_PREFIXES: readonly string[] = [`${PRODUCT_ID}-app-`, ...LEGACY_GMI_DEPLOYMENT_PREFIXES];
const TASK_NAMES: readonly string[] = [PRODUCT_ID, ...LEGACY_GMI_TASK_NAMES];

/** Whether a GMI deployment is one of the product's releases, under its current name or an earlier one. */
export function isReleaseDeployment(deployment: string): boolean {
  return DEPLOYMENT_PREFIXES.some((prefix) => deployment.startsWith(prefix));
}

/**
 * The release a deployment runs: 6 for `fluffybot-app-6` and `fluffybot-app-6-<expo account>`, and the same for a
 * release titled under an earlier name, so the numbers go on across a rename; 0 for any other name.
 */
export function releaseNumber(deployment: string): number {
  for (const prefix of DEPLOYMENT_PREFIXES) {
    const match = deployment.startsWith(prefix) ? /^(\d+)(?:-|$)/.exec(deployment.slice(prefix.length)) : null;
    if (match) return Number(match[1]);
  }
  return 0;
}

/** Whether a GMI task is the product's own server; a bot's computer is a task too, and only these names count. */
export function isOwnTask(task: { deployment: string; name: string }): boolean {
  return isReleaseDeployment(task.deployment) || TASK_NAMES.includes(task.name);
}

/** React Native's URL does not implement `origin` in every version, so the https origin is read from the text. */
function originOf(endpoint: string): string | null {
  const match = /^https:\/\/[a-z0-9.-]+(:\d+)?(?=[/?#]|$)/i.exec(endpoint);
  return match ? match[0].toLowerCase() : null;
}

export function deploymentTitle(release: FluffyBotRelease, expoUsername: string): string {
  if (!expoUsername) return release.title;
  const tag = expoUsername.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24).replace(/^-+|-+$/g, "");
  return `${release.title}-${tag}`;
}

/** The Expo account a FluffyBot serves its phone app for, read from the manifest it gives Expo Go on an iPhone. */
export async function servedExpoUsername(origin: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetcher(`${origin}/`, {
      headers: { "expo-platform": "ios", accept: "multipart/mixed" },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = await response.text();
    const manifest = JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1)) as { extra?: { expoGo?: { username?: unknown } } };
    return text(manifest.extra?.expoGo?.username) || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const STARTING = ["pending", "creating", "resuming"];
/** Longer than a box takes to boot and take an older box's home, so one that still does not answer has a stopped server. */
const BOOT_GRACE_MS = 40 * 60_000;
const ENVIRONMENT_PATHS: readonly string[] = wellKnownPaths(ENVIRONMENT_PATH);
const ENDED = ["error", "deleted", "stopped", "stopping"];

export async function ensureFluffyBot(key: string, options: EnsureFluffyBotOptions = {}): Promise<EnsuredFluffyBot> {
  const fetcher = options.fetcher ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const api = (options.apiBase ?? GMI_AGENTS_API).replace(/\/+$/, "");
  const release = options.release ?? FLUFFYBOT_RELEASE;
  const step = options.onStep ?? (() => {});
  // A replacement answers only once the old FluffyBot's home has arrived.
  const startTimeoutMs = options.startTimeoutMs ?? (options.replace ? 35 : 12) * 60_000;

  const trimmed = key.trim();
  if (!GMI_KEY_PATTERN.test(trimmed)) throw new FluffyBotSetupError("bad-key", "Enter your GMI API key from the GMI console.");
  const expoUsername = options.expoUsername?.trim() ?? "";
  if (expoUsername && !EXPO_USERNAME_PATTERN.test(expoUsername)) {
    throw new FluffyBotSetupError("bad-expo-username", "That is not an Expo account name. Use the name Expo Go shows on its account page.");
  }
  const title = deploymentTitle(release, expoUsername);

  const call = async (url: string, init: { method?: string; body?: unknown; auth?: boolean; timeoutMs?: number } = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 20_000);
    try {
      const headers: Record<string, string> = { accept: "application/json", "user-agent": "fluffybot-app" };
      if (init.auth !== false) headers.authorization = `Bearer ${trimmed}`;
      if (init.body !== undefined) headers["content-type"] = "application/json";
      const response = await fetcher(url, {
        method: init.method ?? "GET",
        headers,
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: controller.signal,
      });
      const raw = await response.text().catch(() => "");
      let body: unknown = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = null;
      }
      return { status: response.status, ok: response.ok, body: body as Record<string, unknown> | null };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };

  const gmi = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const answer = await call(`${api}${path}`, init);
    if (!answer) throw new FluffyBotSetupError("offline", "GMI could not be reached. Check your connection and try again.");
    if (answer.status === 401 || answer.status === 403) {
      throw new FluffyBotSetupError("bad-key", "GMI refused that key. Copy it again from the GMI console.");
    }
    return answer;
  };

  const refusal = (what: string, answer: { status: number; body: Record<string, unknown> | null }) => {
    const said = text(answer.body?.message) || text(answer.body?.error);
    return new FluffyBotSetupError("gmi", `GMI could not ${what}${said ? `: ${said}` : ` (${answer.status})`}`);
  };

  const listTasks = async (): Promise<GmiTask[]> => {
    const answer = await gmi("/tasks?page_size=100");
    if (!answer.ok) throw refusal("list what is running in your account", answer);
    const items = Array.isArray(answer.body?.items) ? (answer.body.items as unknown[]) : [];
    return items.map(readTask).filter((task): task is GmiTask => task !== null);
  };

  const isFluffyBot = async (origin: string): Promise<boolean> => {
    for (const path of ENVIRONMENT_PATHS) {
      const answer = await call(`${origin}${path}`, { auth: false, timeoutMs: 8_000 });
      if (answer?.ok && text(answer.body?.environmentId)) return true;
    }
    return false;
  };

  const ours = (task: GmiTask) => task.deployment === title || isOwnTask(task);

  /** A box of ours that has run past its boot and whose handover answers, though its server does not. */
  const serverStopped = async (task: GmiTask): Promise<boolean> => {
    if (!ours(task) || !task.createdAt || now() - task.createdAt < BOOT_GRACE_MS) return false;
    const found = await handoverStatus(originOf(task.endpoint)!, fetcher);
    return found !== null && found.status.state !== "moved";
  };

  /** The running FluffyBot, or the one that is still starting. An update leaves the older one running, so the newest wins. */
  const find = async (tasks: GmiTask[]): Promise<{ origin?: string; task?: GmiTask; serverDown?: boolean; starting?: GmiTask }> => {
    const running = tasks.filter((task) => task.status === "running" && originOf(task.endpoint));
    running.sort((a, b) => Number(ours(b)) - Number(ours(a)) || releaseNumber(b.deployment) - releaseNumber(a.deployment));
    const answers = await Promise.all(running.slice(0, 20).map(async (task) => ((await isFluffyBot(originOf(task.endpoint)!)) ? task : null)));
    const task = answers.find((value): value is GmiTask => value !== null);
    if (task) return { origin: originOf(task.endpoint)!, task };
    const stopped = await Promise.all(running.slice(0, 20).map(async (candidate) => ((await serverStopped(candidate)) ? candidate : null)));
    const down = stopped.find((value): value is GmiTask => value !== null);
    if (down) return { origin: originOf(down.endpoint)!, task: down, serverDown: true };
    const starting = tasks.find((task) => ours(task) && (STARTING.includes(task.status) || task.status === "running"));
    return starting ? { starting } : {};
  };

  const waitForServer = async (origin: string, deadline: number) => {
    step("boot");
    while (now() < deadline) {
      const answer = await call(`${origin}/api/health`, { auth: false, timeoutMs: 8_000 });
      if (answer?.ok) return;
      await sleep(3_000);
    }
    throw new FluffyBotSetupError("timeout", "Your FluffyBot started but is not answering yet. Try again in a minute.");
  };

  const waitForTask = async (watch: (task: GmiTask) => boolean, deadline: number): Promise<string> => {
    step("start");
    while (now() < deadline) {
      const tasks = await listTasks();
      const task = tasks.find(watch);
      if (task && ENDED.includes(task.status)) {
        throw new FluffyBotSetupError("gmi", `GMI could not start your FluffyBot${task.lastError ? `: ${task.lastError}` : ` (it is ${task.status})`}`);
      }
      const origin = task?.status === "running" ? originOf(task.endpoint) : null;
      if (origin) return origin;
      await sleep(5_000);
    }
    throw new FluffyBotSetupError("timeout", "Your FluffyBot is taking longer than usual to start. Try again in a few minutes.");
  };

  const described = (task: GmiTask) => ({ taskId: task.id, ...(task.deployment ? { deployment: task.deployment } : {}) });

  step("key");
  const tasks = (await listTasks()).filter((task) => task.id !== options.ignoreTask);
  step("find");
  const deadline = now() + startTimeoutMs;
  if (options.replace) {
    const own = tasks.find((task) => task.deployment === title && (STARTING.includes(task.status) || task.status === "running"));
    if (own) {
      const origin = await waitForTask((task) => task.id === own.id, deadline);
      options.onStarted?.(origin);
      await waitForServer(origin, deadline);
      return { origin, created: false, ...described(own) };
    }
  } else {
    const found = await find(tasks);
    if (found.origin && found.task) return { origin: found.origin, created: false, ...described(found.task), ...(found.serverDown ? { serverDown: true } : {}) };
    if (found.starting) {
      const starting = found.starting;
      const origin = await waitForTask((task) => task.id === starting.id, deadline);
      await waitForServer(origin, deadline);
      return { origin, created: false, ...described(starting) };
    }
  }

  if (!options.create) {
    throw new FluffyBotSetupError("no-fluffybot", "Your GMI account has no FluffyBot running. Sign in to set one up.");
  }

  step("create");
  let slug = title;
  let deployment = await gmi(`/deployments/${encodeURIComponent(title)}`);
  if (deployment.status === 404) {
    deployment = await gmi("/deployments", {
      method: "POST",
      body: {
        title,
        image_url: release.image,
        idc: release.idc,
        instance_type: release.instanceType,
        runtime: "container",
        deployment_type: "gmi-ce",
        assign_public_ip: false,
        ports: [{ container_port: 8080, application_name: "web", protocol: "HTTPS/1.1" }],
        env: [
          ...Object.keys(release.env).map((name) => ({ name, value: release.env[name]!, secret: false })),
          ...(expoUsername ? [{ name: "FLUFFYBOT_EXPO_USERNAME", value: expoUsername, secret: false }] : []),
          { name: "GMI_AGENTBOX_API_KEY", value: trimmed, secret: true },
        ],
      },
    });
    if (!deployment.ok) throw refusal("set up your FluffyBot", deployment);
    slug = text(deployment.body?.slug) || slug;
  } else if (!deployment.ok) {
    throw refusal("read your FluffyBot setup", deployment);
  }

  step("build");
  while (now() < deadline) {
    const build = text(deployment.body?.template_build_status);
    if (build === "error") {
      throw new FluffyBotSetupError("gmi", `GMI could not prepare the FluffyBot image${text(deployment.body?.template_build_error) ? `: ${text(deployment.body?.template_build_error)}` : ""}`);
    }
    if (build === "" || build === "ready") break;
    await sleep(5_000);
    deployment = await gmi(`/deployments/${encodeURIComponent(slug)}`);
    if (!deployment.ok) throw refusal("read your FluffyBot setup", deployment);
  }

  const before = new Set((await listTasks()).map((task) => task.id));
  const launched = await gmi(`/deployments/${encodeURIComponent(slug)}/tasks`, {
    method: "POST",
    body: { idc_name: release.idc, instance_type: release.instanceType, display_name: "fluffybot" },
  });
  // GMI can answer 502 and still have created the task (docs/fluffybot/agentbox-api.md), so only a clear refusal ends here.
  if (!launched.ok && launched.status < 500) throw refusal("start your FluffyBot", launched);
  const taskId = text(launched.body?.task_id);
  let started: GmiTask | undefined;
  const origin = await waitForTask((task) => {
    const match = taskId ? task.id === taskId : !before.has(task.id) && ours(task);
    if (match) started = task;
    return match;
  }, deadline);
  options.onStarted?.(origin);
  await waitForServer(origin, deadline);
  return { origin, created: true, ...(started ? described(started) : taskId ? { taskId } : {}) };
}

/** Deletes one FluffyBot's container. GMI cannot bring it back: everything only it holds is gone. */
export async function deleteFluffyBotTask(key: string, taskId: string, options: { fetcher?: typeof fetch; apiBase?: string } = {}): Promise<void> {
  const fetcher = options.fetcher ?? fetch;
  const api = (options.apiBase ?? GMI_AGENTS_API).replace(/\/+$/, "");
  let response: Response;
  try {
    response = await fetcher(`${api}/tasks/${encodeURIComponent(taskId)}`, {
      method: "DELETE",
      headers: { accept: "application/json", authorization: `Bearer ${key.trim()}`, "user-agent": "fluffybot-app" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new FluffyBotSetupError("offline", "GMI could not be reached. Check your connection and try again.");
  }
  if (response.status === 401 || response.status === 403) throw new FluffyBotSetupError("bad-key", "GMI refused that key. Copy it again from the GMI console.");
  if (!response.ok && response.status !== 404) throw new FluffyBotSetupError("gmi", `GMI could not delete the old FluffyBot (${response.status})`);
}

/** Where a FluffyBot answers about moving its home; every route but this status needs its GMI key. */
export const HANDOVER_PATH = `/${PRODUCT_ID}/handover`;
/** Every address a box has answered about moving its home on, newest first. A box serves them all; an older one only its own. */
export const HANDOVER_PATHS: readonly string[] = [HANDOVER_PATH, ...LEGACY_HANDOVER_PATHS];
/** The response header that marks a home archive, under every name a box has sent it. A box sends them all. */
export const HANDOVER_ARCHIVE_HEADERS: readonly string[] = [`${HEADER_PREFIX}handover`, legacyHeaderName(`${HEADER_PREFIX}handover`)];

/** What a box's handover status answers (server/fluffybot-handover.ts HandoverStatus), as read from any release. */
export interface HandoverAnswer {
  version?: unknown;
  instance?: unknown;
  state?: unknown;
  adopted?: { from?: unknown };
  restored?: { at?: unknown };
  error?: unknown;
  parts?: unknown;
}

/** The handover address the box at `origin` answers on and what it says there; "unreachable" when no request got an answer. */
async function readHandover(origin: string, fetcher: typeof fetch): Promise<{ path: string; status: HandoverAnswer } | "unreachable" | null> {
  let answered = false;
  for (const path of HANDOVER_PATHS) {
    const response = await fetcher(`${origin}${path}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (response) answered = true;
    const body = response?.ok ? ((await response.json().catch(() => null)) as HandoverAnswer | null) : null;
    if (body?.version === 1) return { path, status: body };
  }
  return answered ? null : "unreachable";
}

/** The handover address the box at `origin` answers on, and what it says there; null when it answers on none. */
export async function handoverStatus(origin: string, fetcher: typeof fetch = fetch): Promise<{ path: string; status: HandoverAnswer } | null> {
  const found = await readHandover(origin, fetcher);
  return found === "unreachable" ? null : found;
}

/** What a FluffyBot's handover status says about where its home came from. */
export async function adoptedFrom(origin: string, fetcher: typeof fetch = fetch): Promise<string | null> {
  const found = await handoverStatus(origin, fetcher);
  return found ? text(found.status.adopted?.from) || null : null;
}

export type HandoverVerdict = "yes" | "too-old" | "other-key" | "busy" | "self" | "unreachable";

/**
 * Whether the FluffyBot at `origin` can hand its home to a newer one on this key. `self` is the asking FluffyBot's own
 * handover instance, which a container finds among its person's FluffyBots too.
 */
export async function canHandOver(origin: string, key: string, options: { fetcher?: typeof fetch; self?: string } = {}): Promise<HandoverVerdict> {
  const fetcher = options.fetcher ?? fetch;
  try {
    const found = await readHandover(origin, fetcher);
    if (found === "unreachable") return "unreachable";
    if (!found) return "too-old";
    if (options.self && found.status.instance === options.self) return "self";
    if (found.status.state !== "serving") return "busy";
    const checked = await fetcher(`${origin}${found.path}/check`, {
      method: "POST",
      headers: { authorization: `Bearer ${key.trim()}` },
      signal: AbortSignal.timeout(15_000),
    });
    return checked.ok ? "yes" : "other-key";
  } catch {
    return "unreachable";
  }
}

export interface HandoverCandidate {
  origin: string;
  deployment: string;
  taskId: string;
  verdict: HandoverVerdict;
}

/** The person's running FluffyBots and whether each can hand its home over; `listed` is false when GMI gave no list. */
export async function handoverCandidates(key: string, options: { fetcher?: typeof fetch; apiBase?: string; self?: string } = {}): Promise<{ listed: boolean; boxes: HandoverCandidate[] }> {
  const fetcher = options.fetcher ?? fetch;
  const api = (options.apiBase ?? GMI_AGENTS_API).replace(/\/+$/, "");
  let items: unknown[] | null = null;
  try {
    const listed = await fetcher(`${api}/tasks?page_size=100`, {
      headers: { authorization: `Bearer ${key.trim()}`, accept: "application/json", "user-agent": "fluffybot-app" },
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await listed.json().catch(() => null)) as { items?: unknown } | null;
    if (listed.ok && Array.isArray(body?.items)) items = body.items;
  } catch {
    items = null;
  }
  if (!items) return { listed: false, boxes: [] };
  const tasks = items.map(readTask).filter((task): task is GmiTask => task !== null && task.status === "running" && isOwnTask(task) && originOf(task.endpoint) !== null);
  const boxes = await Promise.all(tasks.map(async (task) => {
    const origin = originOf(task.endpoint)!;
    return { origin, deployment: task.deployment, taskId: task.id, verdict: await canHandOver(origin, key, options) };
  }));
  return { listed: true, boxes };
}

/** The person's other running FluffyBots that can hand their home to the asking one. */
export async function handoverSources(key: string, options: { fetcher?: typeof fetch; apiBase?: string; self?: string } = {}): Promise<string[]> {
  return (await handoverCandidates(key, options)).boxes.filter((box) => box.verdict === "yes").map((box) => box.origin);
}

/** One part of a home carried across in parts: a few seconds of upload, far inside the platform's request limits. */
const RELAY_PART_BYTES = 4 * 1024 * 1024;
/** The old FluffyBot's home stops arriving for this long: the carry is given up. */
const RELAY_IDLE_MS = 2 * 60_000;
const RELAY_PART_TRIES = 4;

type RelayResult = { ok: true } | { ok: false; error: string };

/**
 * Carries the home of the FluffyBot at `from` to the one at `to`, which waits for it, through the caller: for when the
 * new one cannot reach the old one itself. A new one that takes parts gets the home a few megabytes a request, so no
 * single request runs long enough for the platform's front door to cut it off. The old one is told where its home
 * went, or to run again when it did not arrive.
 */
export async function relayHome(from: string, to: string, key: string, fetcher: typeof fetch = fetch,
  options: { onProgress?: (bytes: number) => void } = {}): Promise<RelayResult> {
  const auth = { authorization: `Bearer ${key.trim()}` };
  const [source, target] = await Promise.all([handoverStatus(from, fetcher), handoverStatus(to, fetcher)]);
  if (!source) return { ok: false, error: "the old FluffyBot does not answer about its home" };
  if (!target || target.status.state !== "adopting") return { ok: false, error: `the new FluffyBot is not waiting for a home${target ? ` (it is ${text(target.status.state)})` : ""}` };
  const idle = new AbortController();
  let watchdog = setTimeout(() => idle.abort(), RELAY_IDLE_MS);
  const alive = () => {
    clearTimeout(watchdog);
    watchdog = setTimeout(() => idle.abort(), RELAY_IDLE_MS);
  };
  const cancelOld = () => fetcher(`${from}${source.path}/cancel`, { method: "POST", headers: auth, signal: AbortSignal.timeout(20_000) }).catch(() => undefined);
  try {
    const exported = await fetcher(`${from}${source.path}/export`, { method: "POST", headers: auth, signal: idle.signal }).catch(() => null);
    if (!exported?.ok || !exported.body || !HANDOVER_ARCHIVE_HEADERS.some((name) => exported.headers.get(name) === "1")) {
      await exported?.body?.cancel().catch(() => undefined);
      return { ok: false, error: `the old FluffyBot did not send its home (${exported ? exported.status : "no answer"})` };
    }
    const carried = target.status.parts === true
      ? await carryInParts(exported.body, `${to}${target.path}`, auth, fetcher, alive, idle.signal, options.onProgress)
      : await carryWhole(exported.body, `${to}${target.path}`, auth, fetcher, idle.signal);
    if (!carried.ok) {
      await cancelOld();
      return carried;
    }
  } catch (cause) {
    await cancelOld();
    return { ok: false, error: idle.signal.aborted ? "the home stopped arriving from the old FluffyBot" : `the home could not be carried across (${cause instanceof Error ? cause.message : String(cause)})` };
  } finally {
    clearTimeout(watchdog);
  }
  await fetcher(`${from}${source.path}/done`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ to }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => undefined);
  return { ok: true };
}

/** "408" or "422: the archive is incomplete", reading the answer's body once. */
const answered = async (response: Response | null) => {
  if (!response) return "no answer";
  const why = text(((await response.json().catch(() => null)) as { error?: unknown } | null)?.error);
  return `${response.status}${why ? `: ${why}` : ""}`;
};

/** The whole archive in one request, for a new FluffyBot from before parts. */
async function carryWhole(body: ReadableStream<Uint8Array>, target: string, auth: Record<string, string>, fetcher: typeof fetch, signal: AbortSignal): Promise<RelayResult> {
  const imported = await fetcher(`${target}/import`, {
    method: "PUT", headers: { ...auth, "content-type": "application/gzip" }, body, duplex: "half", signal,
  } as RequestInit).catch(() => null);
  if (imported?.ok) return { ok: true };
  return { ok: false, error: `the new FluffyBot did not take the home (${await answered(imported)})` };
}

async function carryInParts(body: ReadableStream<Uint8Array>, target: string, auth: Record<string, string>, fetcher: typeof fetch,
  alive: () => void, signal: AbortSignal, onProgress?: (bytes: number) => void): Promise<RelayResult> {
  const reader = body.getReader();
  let sent = 0;
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const flush = async (): Promise<RelayResult> => {
    if (!pendingBytes) return { ok: true };
    const part = new Uint8Array(pendingBytes);
    let at = 0;
    for (const piece of pending) {
      part.set(piece, at);
      at += piece.length;
    }
    pending = [];
    pendingBytes = 0;
    let last = "no answer";
    for (let attempt = 1; attempt <= RELAY_PART_TRIES; attempt++) {
      alive();
      const answer = await fetcher(`${target}/import/part?offset=${sent}`, {
        method: "PUT", headers: { ...auth, "content-type": "application/octet-stream" }, body: part,
        signal: AbortSignal.any([signal, AbortSignal.timeout(2 * 60_000)]),
      }).catch(() => null);
      if (answer?.ok) {
        sent += part.length;
        alive();
        onProgress?.(sent);
        return { ok: true };
      }
      last = await answered(answer);
      // Only a busy front door or a dropped connection is worth another try; a refusal is final.
      if (answer && answer.status !== 408 && answer.status !== 429 && answer.status < 500) break;
      await new Promise((resolve) => setTimeout(resolve, 2_000 * attempt));
    }
    return { ok: false, error: `the new FluffyBot did not take part of the home at byte ${sent} (${last})` };
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    alive();
    pending.push(value);
    pendingBytes += value.length;
    if (pendingBytes >= RELAY_PART_BYTES) {
      const flushed = await flush();
      if (!flushed.ok) {
        await reader.cancel().catch(() => undefined);
        return flushed;
      }
    }
  }
  const flushed = await flush();
  if (!flushed.ok) return flushed;
  const finished = await fetcher(`${target}/import/finish`, {
    method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ bytes: sent }),
    signal: AbortSignal.timeout(10 * 60_000),
  }).catch(() => null);
  if (finished?.ok) return { ok: true };
  return { ok: false, error: `the new FluffyBot could not put the home in place (${await answered(finished)})` };
}
