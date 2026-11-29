#!/usr/bin/env node
// Finds your FluffyBot on GMI, or starts one, and prints the address the phone app opens in Expo Go.
//
//   node scripts/fluffybot/up.mjs            asks for your GMI API key (typed hidden), and before starting anything
//   node scripts/fluffybot/up.mjs --find     only looks; never starts a container
//   When your FluffyBot is an older release, it offers to update it: the new one takes the old one's chats, bots,
//   connected apps and sign-ins before it opens, and the old one stops. --update says yes to that ahead of time.
//   node scripts/fluffybot/up.mjs --expo-user <name>     the Expo account Expo Go is signed in to on your iPhone;
//                                                     left out, it is the account Expo's tools on this computer use
//   GMI_API_KEY=… node scripts/fluffybot/up.mjs --yes     no questions, for a script
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { adoptLegacyEnv } from "../../electron/brand.generated.mjs";
import {
  adoptedFrom,
  canHandOver,
  deleteFluffyBotTask,
  FLUFFYBOT_RELEASE,
  deploymentTitle,
  FluffyBotSetupError,
  EXPO_USERNAME_PATTERN,
  ensureFluffyBot,
  handoverCandidates,
  handoverStatus,
  isReleaseDeployment,
  relayHome,
  releaseNumber,
  servedExpoUsername,
} from "../../electron/gmi-fluffybot.generated.mjs";

adoptLegacyEnv(process.env);

const STEPS = {
  key: "Checking your key with GMI",
  find: "Looking for your FluffyBot",
  create: "Setting up your FluffyBot in your GMI account",
  build: "GMI is preparing the FluffyBot image (a few minutes the first time)",
  start: "Starting your FluffyBot",
  boot: "Waiting for your FluffyBot to answer",
};

/** The key never appears on screen or in shell history: it is typed with echo off, or comes from GMI_API_KEY or a pipe. */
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
    const done = () => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off("data", onData);
      process.stdout.write("\n");
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n" || char === "\u0004") { done(); resolve(key.trim()); return; }
        if (char === "\u0003") { done(); process.exit(130); }
        if (char === "\u007f" || char === "\b") key = key.slice(0, -1);
        else key += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

function ask(question) {
  if (!process.stdin.isTTY) return Promise.resolve(false);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => prompt.question(question, (answer) => { prompt.close(); resolve(/^y(es)?$/i.test(answer.trim())); }));
}

async function showQr(link) {
  try {
    const { default: qrcode } = await import("qrcode-terminal");
    qrcode.generate(link, { small: true });
  } catch {
    // the QR is a convenience; the printed address is enough
  }
}

/** The account `expo whoami` reports for the phone project, or "" when Expo's tools are not installed or not signed in. */
function expoCliAccount() {
  const phone = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "apps", "phone");
  const cli = join(phone, "node_modules", "expo", "bin", "cli");
  if (!existsSync(cli)) return Promise.resolve("");
  return new Promise((resolve) => {
    execFile(process.execPath, [cli, "whoami"], { cwd: phone, timeout: 30_000, env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1" } }, (error, stdout) => {
      const name = error ? "" : stdout.trim().split(/\r?\n/).pop().trim();
      resolve(EXPO_USERNAME_PATTERN.test(name) ? name : "");
    });
  });
}

/**
 * When the running FluffyBot is an older release, or was made for another Expo account, offers to start this release's
 * FluffyBot in its place. Answers the FluffyBot to use from here on.
 */
async function offerUpdate(key, fluffybot, options, expoUsername) {
  const latest = deploymentTitle(FLUFFYBOT_RELEASE, expoUsername ?? "");
  if (!isReleaseDeployment(fluffybot.deployment ?? "") || fluffybot.deployment === latest) return fluffybot;
  const ready = await canHandOver(fluffybot.origin, key);
  console.log(`\nYour FluffyBot runs ${fluffybot.deployment}; the latest is ${latest}.`);
  if (fluffybot.serverDown) console.log("Its server has stopped answering, but it can still send its home to a new FluffyBot.");
  if (ready === "busy") {
    console.log("It is moving its home to another FluffyBot right now. Run this again in a few minutes.");
    return fluffybot;
  }
  if (ready === "unreachable") {
    console.log("It does not answer about its home right now. Run this again in a few minutes.");
    return fluffybot;
  }
  if (ready === "yes") {
    console.log("Updating starts the new one, which takes this one's chats, bots, connected apps and agent sign-ins");
    console.log("before it opens; this one then stops. GMI bills both while they overlap (usually a few minutes).");
  } else if (ready === "other-key") {
    console.log("It runs on a different GMI key and is from before a new key could take over its data. Either run this");
    console.log("with that old key to update it with everything in it, or start a new FluffyBot on this key, which starts");
    console.log("empty: you would connect your apps and sign in to your agents again, this once. From this release on,");
    console.log("any key of your GMI account can update your FluffyBot.");
    console.log("The old one keeps running until you delete it. GMI bills both while both run.");
  } else {
    console.log("This FluffyBot is from before updates kept your data, so the new one starts empty: you would connect your");
    console.log("apps and sign in to your agents again, this once. Every update after this one keeps everything.");
    console.log("This one keeps running until you delete it. GMI bills both while both run.");
  }
  const agreed = ready === "yes" && flags.has("--update") ? true
    : await ask(ready === "yes" ? "Update now? [y/N] " : ready === "other-key" ? "Start a new FluffyBot on this key? [y/N] " : "Update anyway? [y/N] ");
  if (!agreed) {
    console.log("Nothing was changed.");
    return fluffybot;
  }
  if (ready === "yes") return moveHome(key, fluffybot, options);
  const updated = await ensureFluffyBot(key, { ...options, create: true, replace: true });
  console.log(`\nThe new FluffyBot is up. The old one (${fluffybot.origin}) still runs with your old chats.`);
  await offerDelete(key, fluffybot, "Delete the old one now? Its chats and connections go with it, and GMI cannot bring them back. [y/N] ");
  return updated;
}

const gmiApi = process.env.FLUFFYBOT_GMI_API ? { apiBase: process.env.FLUFFYBOT_GMI_API } : {};
/** The older FluffyBot, as the rest of this script reports one it found. */
const asFound = async (old) => ({ origin: old.origin, created: false, taskId: old.taskId, deployment: old.deployment, ...((await answers(old.origin)) ? {} : { serverDown: true }) });
/** When the home backup the FluffyBot at `origin` was restored from was made, or null when it took no backup. */
const restoredAt = async (origin) => {
  const at = (await handoverStatus(origin))?.status.restored?.at;
  return typeof at === "string" ? at : null;
};
const when = (at) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const answers = async (origin) => (await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(8_000) }).catch(() => null))?.ok === true;

/**
 * Starts this release's FluffyBot to take `old`'s home. When the new one waits for that home but cannot fetch it, this
 * computer, which reaches both, carries it across.
 */
async function moveHome(key, old, options) {
  let started = null;
  const updated = await ensureFluffyBot(key, { ...options, create: true, replace: true, onStarted: (origin) => { started = carryHome(old.origin, origin, key); } });
  await started?.catch(() => undefined);
  if ((await adoptedFrom(updated.origin)) !== old.origin) {
    const restored = await restoredAt(updated.origin);
    if (restored) {
      console.log(`\nThe new FluffyBot could not take the old one's home live, so it restored your latest home backup instead, made ${when(restored)}.`);
      console.log(`Anything done on the old one (${old.origin}) after that is not on the new one; the old one keeps running until you delete it.`);
      await offerDelete(key, old, "Delete the old one now? Check first that what you need is on the new one: GMI cannot bring it back. [y/N] ");
      return updated;
    }
    console.log("\nThe new FluffyBot could not take the old one's home, so it started without it. The old one runs again by itself");
    console.log(`within 15 minutes with everything in it (${old.origin}). Run this again to move the home once more.`);
    return asFound(old);
  }
  console.log("\nEverything moved to the new FluffyBot. The old one is stopped and holds nothing the new one lacks.");
  await offerDelete(key, old, "Delete the old one now, so GMI stops billing it? [y/N] ");
  return updated;
}

/** Watches the new FluffyBot until it has a home; when it waits for one and says it cannot fetch it, sends it from here. */
async function carryHome(from, to, key) {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const found = await handoverStatus(to);
    const state = found?.status.state;
    if (found && state !== "adopting") return;
    if (state === "adopting" && typeof found.status.error === "string" && found.status.error) {
      console.log("• Your new FluffyBot cannot fetch the old one's home itself; sending it through this computer…");
      let shown = 0;
      const relayed = await relayHome(from, to, key, fetch, { onProgress: (bytes) => {
        if (bytes - shown < 20 * 1024 * 1024) return;
        shown = bytes;
        console.log(`• Sent ${Math.round(bytes / (1024 * 1024))} MB…`);
      } });
      console.log(relayed.ok ? "• Your home arrived." : `• That did not work: ${relayed.error}.`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}

/**
 * When the FluffyBot found started without the home an older one still holds, offers to delete it and start this release
 * to take that home. Without this, the apps would keep signing in to the newer FluffyBot, which lacks the home. Answers
 * null when that is not the case, so the usual update offer runs.
 */
async function offerRetry(key, fluffybot, options, latest) {
  if (!fluffybot.taskId || fluffybot.serverDown || (await adoptedFrom(fluffybot.origin)) || (await restoredAt(fluffybot.origin))) return null;
  const { boxes } = await handoverCandidates(key, gmiApi);
  const old = boxes.find((box) => box.verdict === "yes" && releaseNumber(box.deployment) < releaseNumber(fluffybot.deployment ?? ""));
  if (!old) return null;
  console.log(`\nYour FluffyBot ${fluffybot.deployment} started without your home, which ${old.deployment} (${old.origin}) still holds.`);
  console.log(`Moving it deletes ${fluffybot.deployment}, with anything done in it since it started, and starts ${latest} to take the home.`);
  if (!(await ask("Move your home now? [y/N] "))) {
    console.log("Nothing was changed.");
    return fluffybot;
  }
  await deleteFluffyBotTask(key, fluffybot.taskId, gmiApi);
  if (!(await gone(key, fluffybot.taskId))) {
    console.log(`\nGMI still runs ${fluffybot.deployment} after it was deleted. Run this again in a few minutes.`);
    return asFound(old);
  }
  return moveHome(key, old, { ...options, ignoreTask: fluffybot.taskId });
}

/** Waits until GMI no longer runs the container, so a new FluffyBot cannot take the home of the one being deleted. */
async function gone(key, taskId) {
  for (let i = 0; i < 36; i++) {
    const { listed, boxes } = await handoverCandidates(key, gmiApi);
    if (listed && !boxes.some((box) => box.taskId === taskId)) return true;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  return false;
}

async function offerDelete(key, fluffybot, question) {
  if (!fluffybot.taskId) {
    console.log("Delete it in the GMI console when you are ready.");
    return;
  }
  if (!(await ask(question))) {
    console.log("It stays; delete it in the GMI console when you are ready.");
    return;
  }
  await deleteFluffyBotTask(key, fluffybot.taskId, process.env.FLUFFYBOT_GMI_API ? { apiBase: process.env.FLUFFYBOT_GMI_API } : {});
  console.log("The old FluffyBot is deleted.");
}

const args = process.argv.slice(2);
const flags = new Set(args);
const named = args.find((arg) => arg.startsWith("--expo-user="))?.slice("--expo-user=".length) ?? (flags.has("--expo-user") ? args[args.indexOf("--expo-user") + 1] ?? "" : null);

try {
  const key = await readKey();
  const expoUsername = named ?? (await expoCliAccount());
  const options = {
    ...(process.env.FLUFFYBOT_GMI_API ? { apiBase: process.env.FLUFFYBOT_GMI_API } : {}),
    ...(expoUsername ? { expoUsername } : {}),
    onStep: (step) => console.log(`• ${STEPS[step]}…`),
  };
  let fluffybot;
  try {
    fluffybot = await ensureFluffyBot(key, options);
  } catch (error) {
    if (!(error instanceof FluffyBotSetupError) || error.code !== "no-fluffybot") throw error;
    if (flags.has("--find")) {
      console.log("\nYour GMI account has no FluffyBot running. Run this again without --find to start one.");
      process.exit(1);
    }
    console.log(`\nYour GMI account has no FluffyBot running. Starting one runs ${FLUFFYBOT_RELEASE.image}`);
    console.log(`on ${FLUFFYBOT_RELEASE.instanceType} in ${FLUFFYBOT_RELEASE.idc}. GMI bills your account while it runs.`);
    console.log(expoUsername
      ? `Its phone app will open in Expo Go signed in as "${expoUsername}".`
      : "No Expo account was found on this computer, so Expo Go on an iPhone will refuse its phone app (--expo-user <name> sets one).");
    if (!flags.has("--yes") && !(await ask("Start it now? [y/N] "))) {
      console.log("Nothing was started.");
      process.exit(1);
    }
    fluffybot = await ensureFluffyBot(key, { ...options, create: true });
  }
  const found = fluffybot.origin;
  if (!flags.has("--find")) {
    fluffybot = (await offerRetry(key, fluffybot, options, deploymentTitle(FLUFFYBOT_RELEASE, expoUsername ?? "")))
      ?? (await offerUpdate(key, fluffybot, options, expoUsername));
  }
  if (fluffybot.serverDown) {
    console.log(`\nYour FluffyBot runs at ${fluffybot.origin}, but its server is not answering.`);
    console.log("node scripts/fluffybot/check.mjs shows its state; the task's logs in the GMI console say why it stopped.");
    process.exit(1);
  }
  const host = fluffybot.origin.replace(/^https:\/\//, "");
  console.log(`\nYour FluffyBot is ${fluffybot.created ? "up" : "running"}: ${fluffybot.origin}`);
  if (fluffybot.origin !== found) {
    const moved = (await adoptedFrom(fluffybot.origin)) === found;
    console.log(moved
      ? "Its address changed with the update: open the new one below in Expo Go once. If the app asks for your GMI key,\npaste it; your chats and connections are already there."
      : "This is a new FluffyBot at a new address: open it below in Expo Go and sign in with this GMI key.");
  }

  // Expo Go for iOS (since its SDK 57 release) refuses a project that does not name the Expo account it is signed in to.
  const served = await servedExpoUsername(fluffybot.origin);
  if (!expoUsername && !served) {
    console.log("\niPhone: Expo Go will refuse this FluffyBot's phone app, because it names no Expo account.");
    console.log("Sign in to Expo on this computer (cd apps/phone && npx expo login) or pass --expo-user <name>,");
    console.log("then run this again and choose to update. Android is not affected.");
  } else if (expoUsername && served !== expoUsername) {
    console.log(`\niPhone: this FluffyBot serves the phone app for ${served ? `the Expo account "${served}"` : "no Expo account"}, so Expo Go signed in as`);
    console.log(`"${expoUsername}" will refuse it. Run this again and choose to update, which moves it to one for your`);
    console.log("account. Android is not affected.");
  } else {
    console.log(`\niPhone: sign in to Expo Go as "${served}" first (the account icon, top right).`);
  }

  console.log("\nOn your phone, open Expo Go, choose “Enter URL manually” and open:");
  console.log(`\n  exps://${host}\n`);
  console.log("or scan this with the phone's camera, then sign in once with the same GMI key:\n");
  await showQr(`exps://${host}`);
} catch (error) {
  console.error(`\n${error instanceof FluffyBotSetupError ? error.message : `Something went wrong: ${error?.message ?? error}`}`);
  process.exit(1);
}
