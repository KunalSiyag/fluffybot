// Whether this machine can run the bot box, decided once at boot: on by default on a Cloud home, off everywhere else
// unless FLUFFYBOT_BOT_BOX=1, and never on without a working unprivileged bubblewrap (a kernel that refuses user namespaces,
// or an image without bwrap, reports `off` with its reason rather than running turns unboxed by surprise: the report
// says so, and the Admin shows it). An image whose root entrypoint started the box helper (user-helper.ts) names it in
// BOX_HELPER_ENV: then engines run as the bots' own user (`user`), and stay that way if the helper later fails (their
// spawns fail rather than run as the server).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

export type BoxKind = "bwrap" | "gvisor" | "user" | "off";

export interface BoxDetection {
  box: BoxKind;
  /** Why the box is off, as a fixed code; never free text from a tool. */
  reason: "switched-off" | "not-linux" | "no-bwrap" | "userns-refused" | "not-cloud" | "helper-misconfigured" | null;
  /** The found tools, when the box is on. */
  tools: { bwrap: string; socat: string | null } | null;
  /** `user`: the root helper's socket and the group the bots' files share. */
  helper?: BoxHelper;
}

export interface BoxHelper { socket: string; gid: number }

/** Set by the root entrypoint that started the helper. */
export const BOX_HELPER_ENV = "FLUFFYBOT_BOX_HELPER";
export const BOX_GID_ENV = "FLUFFYBOT_BOX_GID";

/** The helper named in the environment, `null` when none is, or `invalid` when one is named badly. */
export function boxHelper(env: Record<string, string | undefined>): BoxHelper | null | "invalid" {
  const socket = env[BOX_HELPER_ENV]?.trim();
  if (!socket) return null;
  const gid = env[BOX_GID_ENV]?.trim() ?? "";
  if (!isAbsolute(socket) || !/^[1-9]\d{0,9}$/.test(gid)) return "invalid";
  return { socket, gid: Number(gid) };
}

export interface DetectInput {
  env: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  /** Runs bwrap once with a harmless command; true when the box works. */
  probe?: (bwrap: string) => boolean;
  which?: (name: string) => string | null;
}

/** A Cloud home (`home`, or the Team Cloud role `team`) boxes turns unless told not to. */
export function cloudRole(env: Record<string, string | undefined>): boolean {
  return env.FLUFFYBOT_CLOUD_ROLE === "home" || env.FLUFFYBOT_CLOUD_ROLE === "team";
}

/** `FLUFFYBOT_BOT_BOX`: unset (Cloud homes on, others off), 0/off, 1/on/bwrap. */
export function boxWanted(env: Record<string, string | undefined>): "on" | "off" | "default" {
  const raw = (env.FLUFFYBOT_BOT_BOX ?? "").trim().toLowerCase();
  if (raw === "0" || raw === "off" || raw === "false" || raw === "no") return "off";
  if (raw === "1" || raw === "on" || raw === "bwrap" || raw === "true" || raw === "yes") return "on";
  return "default";
}

export function whichOnPath(name: string, env: Record<string, string | undefined> = process.env): string | null {
  for (const dir of (env.PATH ?? "/usr/local/bin:/usr/bin:/bin").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** bubblewrap with the namespaces the box uses, running /bin/true: the one thing Fly's kernel must allow. */
export function probeBwrap(bwrap: string): boolean {
  try {
    const result = spawnSync(bwrap, [
      "--unshare-user", "--unshare-pid", "--unshare-net", "--unshare-ipc", "--unshare-uts", "--die-with-parent",
      "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
      "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "/bin/true",
    ], { timeout: 5_000, stdio: "ignore" });
    return result.status === 0;
  } catch {
    return false;
  }
}

export function detectBox(input: DetectInput): BoxDetection {
  const wanted = boxWanted(input.env);
  if (wanted === "off") return { box: "off", reason: "switched-off", tools: null };
  const helper = boxHelper(input.env);
  if (helper === "invalid") return { box: "off", reason: "helper-misconfigured", tools: null };
  if (helper && (input.platform ?? process.platform) === "linux") return { box: "user", reason: null, tools: null, helper };
  if (wanted === "default" && !cloudRole(input.env)) return { box: "off", reason: "not-cloud", tools: null };
  if ((input.platform ?? process.platform) !== "linux") return { box: "off", reason: "not-linux", tools: null };
  const which = input.which ?? ((name) => whichOnPath(name, input.env));
  const bwrap = which("bwrap");
  if (!bwrap) return { box: "off", reason: "no-bwrap", tools: null };
  if (!(input.probe ?? probeBwrap)(bwrap)) return { box: "off", reason: "userns-refused", tools: null };
  return { box: "bwrap", reason: null, tools: { bwrap, socat: which("socat") } };
}
