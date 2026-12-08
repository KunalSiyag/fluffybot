#!/usr/bin/env node
// Runs FluffyBot's Docker image on an instabox box, its home on the box's persistent /data disk, reachable only through
// an `instabox port-forward` tunnel. Needs the instabox CLI, signed in (`instabox login`) or with INSTABOX_API_KEY.
// See docs/fluffybot/instabox.md.
//
//   node scripts/fluffybot/instabox-host.mjs up [--box fluffybot] [--image IMAGE] [--env-file .env]
//   node scripts/fluffybot/instabox-host.mjs status [--box fluffybot]
//   node scripts/fluffybot/instabox-host.mjs stop [--box fluffybot]
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";

import { FLUFFYBOT_RELEASE } from "../../electron/gmi-fluffybot.generated.mjs";

const CONTAINER = "fluffybot";
const HOME_DIR = "/data/fluffybot";
const ENV_PATH = "/data/fluffybot.env";
const WEB_PORT = 8080;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    box: { type: "string", default: "fluffybot" },
    image: { type: "string", default: FLUFFYBOT_RELEASE.image },
    "env-file": { type: "string" },
  },
});
const command = positionals[0] ?? "up";
const box = values.box;

/** Runs the instabox CLI; output is returned, never printed, so an env file's values stay out of the terminal. */
function instabox(args, { check = true, input } = {}) {
  const result = spawnSync("instabox", args, { encoding: "utf8", input, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw new Error(`could not run the instabox CLI (${result.error.message}); install it from https://instabox.sh`);
  if (check && result.status !== 0) throw new Error(`instabox ${args[0]} failed: ${(result.stderr || result.stdout).trim().split("\n").at(-1)}`);
  return result;
}

const inBox = (script, timeout = 60) => instabox(["exec", box, "--timeout", String(timeout), "--", script]);
const quote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;

function boxState() {
  const result = instabox(["get", box, "--json"], { check: false });
  if (result.status === 4) return null;
  if (result.status !== 0) throw new Error(`instabox get failed: ${result.stderr.trim()}`);
  return JSON.parse(result.stdout);
}

function ensureBox() {
  const existing = boxState();
  if (!existing) {
    console.log(`creating instabox box ${box} (agent-browser: Docker, a 20 GiB /data disk)…`);
    instabox(["create", "--name", box, "--meta", "fluffybot-host=1"]);
    return;
  }
  if (existing.state === "suspended") instabox(["resume", box]);
  else if (existing.state === "stopped") instabox(["start", box]);
  console.log(`using instabox box ${box}`);
}

function pullImage(image) {
  console.log(`pulling ${image} on the box…`);
  const started = instabox(["exec", "--background", "--json", box, "--", `docker pull ${quote(image)} || docker image inspect ${quote(image)} >/dev/null`]);
  const { jobId } = JSON.parse(started.stdout);
  instabox(["jobs", "wait", box, jobId, "--timeout", "30m"]);
}

function runContainer(image, envFile) {
  if (envFile) {
    if (!existsSync(envFile)) throw new Error(`${envFile} does not exist`);
    instabox(["push", box, envFile, ENV_PATH]);
    inBox(`chmod 600 ${ENV_PATH}`);
  }
  const hasEnv = inBox(`test -f ${ENV_PATH} && echo yes || true`).stdout.trim() === "yes";
  inBox([
    `mkdir -p ${HOME_DIR}`,
    `docker rm -f ${CONTAINER} >/dev/null 2>&1 || true`,
    [
      "docker run -d", `--name ${CONTAINER}`, "--restart unless-stopped", "--init", "--shm-size 512m",
      `-v ${HOME_DIR}:/data`, `-p 127.0.0.1:${WEB_PORT}:8080`,
      `-e FLUFFYBOT_PUBLIC_URL=http://127.0.0.1:${WEB_PORT}`,
      hasEnv ? `--env-file ${ENV_PATH}` : "",
      quote(image),
    ].filter(Boolean).join(" "),
  ].join(" && "));
}

function health() {
  const result = instabox(["exec", box, "--", `curl -sf http://127.0.0.1:${WEB_PORT}/api/health`], { check: false });
  return result.status === 0 && /fluffybot/.test(result.stdout);
}

function pairingCode() {
  const logs = instabox(["exec", box, "--", `docker logs ${CONTAINER} 2>&1 | grep 'pairing code for the web app' | tail -1`], { check: false }).stdout;
  return /pairing code for the web app: (\S+)/.exec(logs)?.[1] ?? null;
}

async function up() {
  ensureBox();
  pullImage(values.image);
  runContainer(values.image, values["env-file"]);
  process.stdout.write("waiting for FluffyBot to answer");
  for (let attempt = 0; attempt < 60 && !health(); attempt += 1) {
    process.stdout.write(".");
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  console.log("");
  if (!health()) throw new Error(`FluffyBot did not answer; see instabox exec ${box} -- docker logs ${CONTAINER}`);
  const code = pairingCode();
  console.log(`FluffyBot runs on ${box}, its home in ${HOME_DIR} on the box's /data disk.`);
  console.log(`Reach it from this computer:  instabox port-forward ${box} ${WEB_PORT}`);
  console.log(`then open http://127.0.0.1:${WEB_PORT}/pair${code ? ` and type the pairing code ${code} (single use, minutes only)` : ""}.`);
}

function status() {
  const state = boxState();
  if (!state) return console.log(`no box named ${box}`);
  console.log(`box ${box}: ${state.state}`);
  if (state.state !== "running") return;
  console.log(inBox(`docker ps -a --filter name=^${CONTAINER}$ --format '{{.Status}} {{.Image}}'`).stdout.trim() || "no FluffyBot container");
  console.log(health() ? "FluffyBot answers on the box" : "FluffyBot does not answer");
}

try {
  if (command === "up") await up();
  else if (command === "status") status();
  else if (command === "stop") {
    instabox(["stop", box]);
    console.log(`stopped ${box}; its disks, FluffyBot's home included, are kept. \`up\` starts it again.`);
  } else throw new Error(`unknown command ${command}: use up, status or stop`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
