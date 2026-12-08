import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DATA_DIR } from "../config.ts";
import { brokerSocketPath } from "../procs.ts";

/** In a folder of its own, which the bot box puts back read-only: a bind of the file alone would keep showing the box the
 * copy it was started with after a turn renames a new token over it. */
export function hookTokenFile(threadId: string, botId?: string): string {
  const digest = createHash("sha256").update(`${botId ?? ""}\0${threadId}`).digest("hex").slice(0, 24);
  return join(DATA_DIR, "hook-tokens", digest, "token");
}

export function permissionSocketPath(threadId: string, botId?: string) {
  // Half the tag digests the full bot+thread key: Windows named pipes share one global namespace
  // and are never unlinked, and 8 chars keeps POSIX paths under the 104-byte sun_path limit.
  const key = botId ? `${botId}\0${threadId}` : threadId;
  const prefix = threadId.replace(/[^\w-]/g, "").slice(0, 4);
  const digest = createHash("sha256").update(key).digest("hex").slice(0, 4);
  return brokerSocketPath(DATA_DIR, `${prefix}${digest}`);
}

/** Broker bind paths, in order. Windows pipe names are never unlinkable (a hung child can hold one
 * for minutes), and macOS rejects socket paths past `sun_path`, hence the short temp fallback. */
export function brokerSocketCandidates(threadId: string, botId?: string): string[] {
  const base = permissionSocketPath(threadId, botId);
  if (process.platform !== "win32") {
    const scope = createHash("sha256")
      .update(`${DATA_DIR}\0${process.pid}\0${botId ?? ""}\0${threadId}`)
      .digest("hex")
      .slice(0, 16);
    return [base, join(tmpdir(), `fluffybot-perm-${scope}.sock`)];
  }
  return [
    base,
    `${base}-${randomBytes(3).toString("hex")}`,
    `${base}-${randomBytes(3).toString("hex")}`,
  ];
}

const TOKEN_KEY = randomBytes(32);

/** Security: what a thread's permission proxy presents with each ask. Unguessable, and the same for the thread while this
 * server runs, so a retained engine's proxy keeps matching its broker. */
export function permissionTokenFor(threadId: string, botId?: string): string {
  return createHmac("sha256", TOKEN_KEY).update(`${botId ?? ""}\0${threadId}`).digest("hex");
}

const brokerTokens = new Map<string, string>();

/** The token the proxy of the open broker bound at `socketPath` presents with each ask. */
export function permissionBrokerToken(socketPath: string): string | undefined {
  return brokerTokens.get(socketPath);
}

export function holdBrokerToken(socketPath: string, token: string | undefined): void {
  if (token === undefined) brokerTokens.delete(socketPath);
  else brokerTokens.set(socketPath, token);
}

export function sameToken(given: unknown, token: string): boolean {
  return typeof given === "string" && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));
}
