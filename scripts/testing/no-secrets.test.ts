import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SKIPPED = /(^|\/)(node_modules|third_party)\/|(^|\/)(pnpm-lock\.yaml|package-lock\.json)$|\.(png|jpe?g|gif|webp|ico|icns|woff2?|ttf|mp3|mp4|wasm|zip|gz|tgz|pdf)$/i;

/** Credential formats with a provider prefix; the capture is the part a real key makes random. */
const KEYS: ReadonlyArray<[string, RegExp]> = [
  ["AWS access key", /\bAKIA([0-9A-Z]{16})\b/g],
  ["GitHub token", /\bgh[pousr]_([A-Za-z0-9]{36,})\b/g],
  ["Slack token", /\bxox[abprs]-([0-9A-Za-z-]{10,})/g],
  ["Anthropic or OpenAI key", /\bsk-(?:ant-[a-z0-9]+-|proj-|or-v1-)?([A-Za-z0-9_-]{32,})/g],
  ["Google API key", /\bAIza([0-9A-Za-z_-]{35})\b/g],
];
const PEM = /-----BEGIN ([A-Z ]*)PRIVATE KEY-----([\s\S]*?)-----END \1PRIVATE KEY-----/g;

/** Tests of redaction need key-shaped text; theirs is written to look made up, which a real key never does. */
function madeUp(body: string): boolean {
  if (/test|fixture|fake|unit|secret|example|dummy|sample|placeholder|redact|activity|shared/i.test(body)) return true;
  if (/(.)\1{3}/.test(body)) return true;
  let ascending = 1;
  for (let index = 1; index < body.length; index += 1) {
    ascending = body.charCodeAt(index) === body.charCodeAt(index - 1) + 1 ? ascending + 1 : 1;
    if (ascending >= 5) return true;
  }
  return false;
}

function leaks(file: string, text: string): string[] {
  const found: string[] = [];
  for (const [kind, pattern] of KEYS) {
    for (const match of text.matchAll(pattern)) {
      if (!madeUp(match[1]!)) found.push(`${file}: ${kind} ${match[0].slice(0, 12)}…`);
    }
  }
  for (const match of text.matchAll(PEM)) {
    const body = match[2]!.replace(/\\n|\s/g, "");
    if (body.length >= 200 && /^[A-Za-z0-9+/=]+$/.test(body)) found.push(`${file}: a private key`);
  }
  return found;
}

it("tells a made-up key from one that looks real", () => {
  expect(madeUp("abcdefghijklmnopqrstuvwxyz0123456789")).toBe(true);
  expect(madeUp("AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH")).toBe(true);
  expect(madeUp("activity-fixture-secret-0123456789abcdef")).toBe(true);
  expect(madeUp("Zq8vR2nLx4Tp9WcK1mHy7DfB3sJg6NaE")).toBe(false);
  // Joined at run time, so this file holds no key-shaped literal of its own.
  const realLooking = ["sk-ant-api03", "Zq8vR2nLx4Tp9WcK1mHy7DfB3sJg6NaE"].join("-");
  expect(leaks("x.ts", `const key = "${realLooking}";`)).toEqual(["x.ts: Anthropic or OpenAI key sk-ant-api03…"]);
  const pem = (body: string) => ["-----BEGIN", " PRIVATE KEY-----\n", body, "\n-----END", " PRIVATE KEY-----"].join("");
  expect(leaks("x.ts", pem("MIIBVgIBADANBgkqhkiG9w0BAQEFAASCAUAwggE8AgEAAkEA"))).toEqual([]);
  expect(leaks("x.ts", pem("A".repeat(64).replace(/A/g, (_, index: number) => "Zq8vR2nLx4Tp9WcK"[index % 16]!).repeat(4)))).toEqual(["x.ts: a private key"]);
});

it("commits no credential that looks real", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n").filter((file) => file && !SKIPPED.test(file));
  const found: string[] = [];
  for (const file of files) {
    const path = join(ROOT, file);
    let text: string;
    try {
      if (statSync(path).size > 2_000_000) continue;
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    found.push(...leaks(file, text));
  }
  expect(found, "Remove the credential, then rotate it: a committed key is public").toEqual([]);
});
