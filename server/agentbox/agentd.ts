// The in-sandbox half of the persistent command channel: a tiny Node program the adapter runs inside a GMI sandbox's
// /shell PTY. Requests and replies are base64 JSON frames, so PTY echo, CRLF translation and stray output cannot be
// mistaken for a reply.
import { createHash } from "node:crypto";

export const REQUEST_PREFIX = "@@Q:";
export const REQUEST_END = "!";
export const REPLY_PREFIX = "@@R:";

/** Runs on the sandbox's Node 22 as CommonJS. */
export const AGENTD_SOURCE = String.raw`"use strict";
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const MAX_OUTPUT = 16 * 1024 * 1024;
const MAX_INPUT = 8 * 1024 * 1024;
const EXIT_GRACE_MS = 150;
if (process.stdin.isTTY) process.stdin.setRawMode(true);
const reply = (message) => process.stdout.write("\n@@R:" + Buffer.from(JSON.stringify(message)).toString("base64") + "\n");
const running = new Map();

function collector() {
  const chunks = [];
  let size = 0;
  let truncated = false;
  return {
    add(chunk) {
      if (size >= MAX_OUTPUT) { truncated = true; return; }
      if (size + chunk.length > MAX_OUTPUT) { truncated = true; chunk = chunk.subarray(0, MAX_OUTPUT - size); }
      size += chunk.length;
      chunks.push(chunk);
    },
    base64() { return Buffer.concat(chunks).toString("base64"); },
    get truncated() { return truncated; },
  };
}

function exec(id, command) {
  let child;
  try {
    child = spawn("/bin/bash", ["-c", command], { detached: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    reply({ id, error: String(error && error.message || error) });
    return;
  }
  const stdout = collector();
  const stderr = collector();
  let done = false;
  child.stdout.on("data", (chunk) => stdout.add(chunk));
  child.stderr.on("data", (chunk) => stderr.add(chunk));
  const finish = (code, signal) => {
    if (done) return;
    done = true;
    running.delete(id);
    child.stdout.destroy();
    child.stderr.destroy();
    const exitCode = typeof code === "number" ? code : signal ? 128 + (os.constants.signals[signal] || 0) : null;
    reply({ id, exitCode, stdout: stdout.base64(), stderr: stderr.base64(), stdoutTruncated: stdout.truncated, stderrTruncated: stderr.truncated });
  };
  // A command that backgrounds a process keeps the pipes open after it exits; answer shortly after the exit anyway.
  child.on("exit", (code, signal) => setTimeout(() => finish(code, signal), EXIT_GRACE_MS));
  child.on("close", finish);
  child.on("error", (error) => {
    if (done) return;
    done = true;
    running.delete(id);
    reply({ id, error: String(error && error.message || error) });
  });
  running.set(id, child);
}

function read(id, path, maxBytes) {
  fs.promises.stat(path).then((stat) => {
    if (!stat.isFile()) return reply({ id, error: "not a file", code: "not_file" });
    if (stat.size > maxBytes) return reply({ id, error: "file is too large", code: "too_large" });
    return fs.promises.readFile(path).then((data) => {
      if (data.length > maxBytes) return reply({ id, error: "file is too large", code: "too_large" });
      reply({ id, data: data.toString("base64") });
    });
  }).catch((error) => reply({ id, error: String(error && error.message || error), code: error && error.code === "ENOENT" ? "not_found" : "read_failed" }));
}

function cancel(id) {
  const child = running.get(id);
  if (!child) return;
  try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
}

function handle(message) {
  if (!message || typeof message !== "object") return;
  const id = message.id;
  if (message.op === "ping") return reply({ id, pong: true });
  if (message.op === "exec" && typeof message.command === "string") return exec(id, message.command);
  if (message.op === "read" && typeof message.path === "string") return read(id, message.path, Number(message.maxBytes) || MAX_OUTPUT);
  if (message.op === "cancel") return cancel(message.target);
  reply({ id, error: "unknown request" });
}

let input = "";
process.stdin.on("data", (chunk) => {
  input += chunk.toString("latin1");
  for (;;) {
    const start = input.indexOf("@@Q:");
    if (start < 0) { input = input.slice(-3); return; }
    const end = input.indexOf("!", start);
    if (end < 0) {
      input = input.slice(start);
      if (input.length > MAX_INPUT) input = "";
      return;
    }
    const body = input.slice(start + 4, end);
    input = input.slice(end + 1);
    let message = null;
    try { message = JSON.parse(Buffer.from(body, "base64").toString("utf8")); } catch {}
    handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));
reply({ hello: true });
`;

export const AGENTD_VERSION = createHash("sha256").update(AGENTD_SOURCE).digest("hex").slice(0, 12);

export function encodeRequest(message: Record<string, unknown>): string {
  return `${REQUEST_PREFIX}${Buffer.from(JSON.stringify(message)).toString("base64")}${REQUEST_END}`;
}

/** Splits a byte stream from the PTY into reply objects; everything outside a reply frame is dropped. */
export function createReplyReader(onReply: (message: Record<string, unknown>) => void, maxPending = 64 * 1024 * 1024) {
  let pending = "";
  return (chunk: string) => {
    pending += chunk;
    for (;;) {
      const start = pending.indexOf(REPLY_PREFIX);
      if (start < 0) {
        pending = pending.slice(-(REPLY_PREFIX.length - 1));
        return;
      }
      const end = pending.indexOf("\n", start);
      if (end < 0) {
        pending = pending.slice(start);
        if (pending.length > maxPending) pending = "";
        return;
      }
      const body = pending.slice(start + REPLY_PREFIX.length, end).replace(/\r/g, "");
      pending = pending.slice(end + 1);
      try {
        const parsed: unknown = JSON.parse(Buffer.from(body, "base64").toString("utf8"));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) onReply(parsed as Record<string, unknown>);
      } catch {
      }
    }
  };
}
