// The saved servers' file (environments.json): read back with each local environment's folder checked, written whole
// through a temporary file so a crash never leaves half a list.
import environmentsModule from "./environments.cjs";

const { LOCAL_ID, parseEnvironments, serializeEnvironments } = environmentsModule;

/**
 * `currentDataDir` gives the path a local environment's folder has now when it was saved under an earlier name, and
 * `legacyDataDirs` where that folder may still be until its lease moves it; such an entry is saved again with the new path.
 * @param {{ file(): string, fs: typeof import("node:fs"), path: typeof import("node:path"), log?(line: string): void,
 *   currentDataDir?(dir: string): string, legacyDataDirs?(dir: string): string[] }} deps
 */
export function createEnvironmentsFile({ file, fs, path, log = () => {}, currentDataDir = (dir) => dir, legacyDataDirs = () => [] }) {
  const store = {
    read() {
      let state;
      try {
        state = parseEnvironments(fs.readFileSync(file(), "utf8"));
      } catch {
        return { environments: [], activeId: LOCAL_ID };
      }
      let renamed = false;
      const environments = state.environments.map((entry) => {
        if (entry.kind !== "local") return { ...entry, missing: false };
        const dataDir = currentDataDir(entry.dataDir);
        if (dataDir !== entry.dataDir) renamed = true;
        return { ...entry, dataDir, missing: ![dataDir, ...legacyDataDirs(dataDir)].some((dir) => fs.existsSync(dir)) };
      });
      const current = { ...state, environments };
      if (renamed) {
        try { store.write(current); } catch {}
      }
      return current;
    },
    write(state) {
      const target = file();
      const temporary = `${target}.${process.pid}.tmp`;
      try {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(temporary, serializeEnvironments(state), { mode: 0o600 });
        fs.renameSync(temporary, target);
      } catch (error) {
        try { fs.rmSync(temporary, { force: true }); } catch {}
        log(`environments save failed: ${error?.message ?? error}`);
        throw new Error("Could not save server connections on this computer. Please try again.");
      }
    },
  };
  return store;
}
