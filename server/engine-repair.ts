import { existsSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { DATA_DIR } from "./config.ts";
import { enginesBinDir, enginesPrefix, installNpmEngine } from "./engine-install.ts";

/** An engine's npm package and the command it puts on PATH, from its driver's install descriptor. */
export interface NpmEngine {
  pkg: string;
  cli: string;
}

function packageDir(prefix: string, pkg: string, platform: NodeJS.Platform): string {
  return platform === "win32" ? join(prefix, "node_modules", pkg) : join(prefix, "lib", "node_modules", pkg);
}

/** Engines npm put a command for in the app's own folder whose package is no longer there: what a home restored from a
 * backup that leaves out node_modules holds. An engine with no command there was never installed by the app. */
export function brokenNpmEngines(engines: readonly NpmEngine[], baseDir = DATA_DIR, platform: NodeJS.Platform = process.platform): NpmEngine[] {
  const bin = enginesBinDir(baseDir, platform);
  const prefix = enginesPrefix(baseDir);
  const suffixes = platform === "win32" ? [".cmd", ".ps1", ""] : [""];
  return engines.filter(({ pkg, cli }) => {
    const commands = suffixes.map((suffix) => join(bin, cli + suffix)).filter((path) => lstatSync(path, { throwIfNoEntry: false }));
    return commands.length > 0 && (commands.some((path) => !existsSync(path)) || !existsSync(packageDir(prefix, pkg, platform)));
  });
}

interface RepairOptions {
  baseDir?: string;
  install?: (pkg: string, options: { baseDir: string; cli: string }) => Promise<void>;
  log?: (line: string) => void;
}

/** Installs each broken engine again, one npm run at a time into the one prefix; returns the packages it reinstalled. */
export async function repairNpmEngines(engines: readonly NpmEngine[], { baseDir = DATA_DIR, install = installNpmEngine, log = (line) => console.warn(line) }: RepairOptions = {}): Promise<string[]> {
  const repaired: string[] = [];
  for (const { pkg, cli } of brokenNpmEngines(engines, baseDir)) {
    log(`engine repair: ${cli} (${pkg}) links to a package that is gone; reinstalling it`);
    try {
      await install(pkg, { baseDir, cli });
      repaired.push(pkg);
      log(`engine repair: reinstalled ${pkg}`);
    } catch (error) {
      log(`engine repair: could not reinstall ${pkg}: ${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim()}`);
    }
  }
  return repaired;
}
