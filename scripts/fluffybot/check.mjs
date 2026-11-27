#!/usr/bin/env node
// Lists the FluffyBots in your GMI account and what each one says about itself. Read-only: it starts, stops and
// changes nothing. The GMI API key is typed hidden, or read from GMI_API_KEY.
//
//   node scripts/fluffybot/check.mjs
import { adoptLegacyEnv } from "../../electron/brand.generated.mjs";
import { GMI_AGENTS_API, handoverStatus, isOwnTask } from "../../electron/gmi-fluffybot.generated.mjs";

adoptLegacyEnv(process.env);

async function readKey() {
  const fromEnv = process.env.GMI_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) {
    let piped = "";
    for await (const chunk of process.stdin) piped += chunk;
    return piped.trim();
  }
  process.stdout.write("GMI API key (typing is hidden): ");
  return new Promise((resolve) => {
    let key = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stdout.write("\n");
          resolve(key.trim());
          return;
        }
        if (char === "\u0003") process.exit(130);
        if (char === "\u007f" || char === "\b") key = key.slice(0, -1);
        else key += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

const api = (process.env.FLUFFYBOT_GMI_API ?? GMI_AGENTS_API).replace(/\/+$/, "");
const str = (value) => (typeof value === "string" ? value : "");

async function getJson(url, headers = {}) {
  try {
    const response = await fetch(url, { headers: { accept: "application/json", "user-agent": "fluffybot-app", ...headers }, signal: AbortSignal.timeout(15_000) });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

// Security: a task record can carry its deployment's env, which holds the GMI key; only these plain fields print.
const TIME_FIELD = /(_at|_time|time|restart\w*|_count|reason)$/i;
function safeFields(task) {
  const out = {};
  for (const [name, value] of Object.entries(task)) {
    if (TIME_FIELD.test(name) && (typeof value === "string" || typeof value === "number")) out[name] = value;
  }
  return out;
}

const key = await readKey();
const listed = await getJson(`${api}/tasks?page_size=100`, { authorization: `Bearer ${key}` });
if (listed.status === 401 || listed.status === 403) {
  console.log("GMI refused that key.");
  process.exit(1);
}
const items = Array.isArray(listed.body?.items) ? listed.body.items : [];
const fluffybots = items.filter((task) => isOwnTask({ deployment: str(task.deployment_slug), name: str(task.display_name) }));
if (!fluffybots.length) {
  console.log(`No FluffyBot in this GMI account (${items.length} other task(s)).`);
  process.exit(0);
}

for (const task of fluffybots) {
  const origin = /^https:\/\/[^/?#]+/i.exec(str(task.endpoint_url))?.[0] ?? null;
  console.log(`\n${str(task.deployment_slug) || "(no deployment)"}  task ${str(task.id) || str(task.task_id)}`);
  console.log(`  status:   ${str(task.task_status) || str(task.status)}`);
  console.log(`  address:  ${origin ?? "(none)"}`);
  if (str(task.last_error)) console.log(`  error:    ${str(task.last_error)}`);
  for (const [name, value] of Object.entries(safeFields(task))) console.log(`  ${name}: ${value}`);
  if (!origin) continue;
  const health = await getJson(`${origin}/api/health`);
  console.log(`  answers:  ${health.status === 200 ? "yes" : `no (${health.status || "unreachable"})`}`);
  const handover = (await handoverStatus(origin))?.status;
  if (handover) {
    console.log(`  home:     ${handover.adopted?.from ? `taken from ${handover.adopted.from}` : "its own (started empty)"}`);
    console.log(`  state:    ${str(handover.state)}`);
    if (str(handover.error)) console.log(`  waiting:  ${str(handover.error)}`);
  } else {
    console.log("  home:     (a release without handover)");
  }
}
