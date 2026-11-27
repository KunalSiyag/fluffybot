// Which FluffyBot conversation each Discord thread continues, and that thread's computer control mode. Written atomically
// to a private file so a restart keeps every conversation where it was.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import { PRODUCT_ID } from "../../shared/brand.ts";
import { LEGACY_DISCORD_STATE_FOLDERS } from "../../shared/legacy-names.ts";

import type { Audience } from "./policy.ts";

/** pixel: screenshots and mouse clicks only (the default). desktop: agent-desktop accessibility tools as well. */
export type ComputerMode = "pixel" | "desktop";

export interface Link {
  botId: string;
  threadId: string;
  audience: Audience;
  mode: ComputerMode;
  createdAt: number;
  /** The Discord user who opened it; may reset or stop a public thread. */
  createdBy?: string;
}

interface StateFile {
  version: 1;
  links: Record<string, Link>;
}

export interface LinkStore {
  get(discordId: string): Link | undefined;
  set(discordId: string, link: Link): void;
  setMode(discordId: string, mode: ComputerMode): Link | undefined;
}

export function memoryLinkStore(initial: Record<string, Link> = {}): LinkStore {
  const links = new Map(Object.entries(initial));
  return {
    get: (id) => links.get(id),
    set: (id, link) => void links.set(id, link),
    setMode(id, mode) {
      const link = links.get(id);
      if (!link) return undefined;
      const next = { ...link, mode };
      links.set(id, next);
      return next;
    },
  };
}

/** Where the bridge keeps its state unless FLUFFYBOT_DISCORD_STATE names a file: relative to its working folder. */
export const DEFAULT_STATE_PATH = join(`.${PRODUCT_ID}`, "discord-state.json");

/** Moves the default state file out of the folder an earlier version kept it in, when only that one exists. */
function adoptLegacyState(path: string): void {
  if (path !== DEFAULT_STATE_PATH || existsSync(path)) return;
  const legacy = LEGACY_DISCORD_STATE_FOLDERS.map((folder) => join(folder, basename(path))).find((candidate) => existsSync(candidate));
  if (!legacy) return;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  renameSync(legacy, path);
}

export function fileLinkStore(path: string): LinkStore {
  adoptLegacyState(path);
  let links: Record<string, Link> = {};
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<StateFile>;
    if (parsed.version === 1 && parsed.links && typeof parsed.links === "object") links = parsed.links;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`${path} is not a FluffyBot Discord state file`);
  }
  const memory = memoryLinkStore(links);
  const MAX_LINKS = 5_000;
  const save = () => {
    const ids = Object.keys(links);
    if (ids.length > MAX_LINKS) {
      for (const id of ids.sort((a, b) => links[a]!.createdAt - links[b]!.createdAt).slice(0, ids.length - MAX_LINKS)) delete links[id];
    }
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ version: 1, links } satisfies StateFile, null, 2), { mode: 0o600 });
    renameSync(temp, path);
  };
  return {
    get: memory.get,
    set(id, link) {
      memory.set(id, link);
      links[id] = link;
      save();
    },
    setMode(id, mode) {
      const next = memory.setMode(id, mode);
      if (next) {
        links[id] = next;
        save();
      }
      return next;
    },
  };
}
