// Ports for suites that boot real servers: probe first, so two suites at once never lose an unchecked bind.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";

import { mcpOAuthRedirectUri } from "../mcp-oauth.ts";

const isFree = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });

/** Test processes that run side by side on one machine (CI's Linux lanes) set FLUFFYBOT_TEST_PORT_SLICE to
 * "<index>/<count>": each draws its blocks from its own share of the range, so a probe in one cannot lose a port to a
 * bind in another between probe and bind. Within one process suites run one file at a time. */
export function laneShare(from: number, span: number, widest: number, slice = process.env.FLUFFYBOT_TEST_PORT_SLICE): { from: number; span: number } {
  const match = /^(\d+)\/(\d+)$/.exec(slice ?? "");
  if (!match) return { from, span };
  const index = Number(match[1]), count = Number(match[2]);
  if (!(count > 0 && index < count)) return { from, span };
  const share = Math.floor(span / count);
  return { from: from + index * share, span: Math.max(1, share - widest) };
}

/** A base where every `base + offset` is free (the harness also opens a webhook receiver one above
 * itself). A probe, not a reservation: the ports are released before they are returned. */
export async function freePortBlock(offsets: number[], from = 19_600, span = 3_000): Promise<number> {
  ({ from, span } = laneShare(from, span, Math.max(0, ...offsets)));
  for (let attempt = 0; attempt < 40; attempt++) {
    const base = from + Math.floor(Math.random() * span);
    const checks = await Promise.all(offsets.map((offset) => isFree(base + offset)));
    if (checks.every(Boolean)) return base;
  }
  throw new Error(`no free port block for offsets ${offsets.join(",")} in ${from}..${from + span}`);
}

/** The lowest port the OS hands out itself: Linux's ip_local_port_range, else IANA's dynamic range (macOS, Windows). */
function ephemeralFloor(): number {
  try {
    return Number(readFileSync("/proc/sys/net/ipv4/ip_local_port_range", "utf8").trim().split(/\s+/)[0]) || 49_152;
  } catch {
    return 49_152;
  }
}

/** A pre-registered sign-in app returns to one loopback port derived from the URL (mcpOAuthRedirectUri).
 * On Linux the top of 20000-39999 is the ephemeral range, held by client connections and TIME_WAIT, so
 * a query moves the derived port below it. */
export async function withFreeSignInPort(url: string): Promise<string> {
  const floor = ephemeralFloor();
  for (let attempt = 0; attempt < 200; attempt++) {
    const candidate = new URL(url);
    candidate.searchParams.set("app", String(attempt));
    const port = Number(new URL(mcpOAuthRedirectUri(candidate.toString())).port);
    if (port < floor && await isFree(port)) return candidate.toString();
  }
  throw new Error(`no free sign-in redirect port below ${floor} for ${url}`);
}
