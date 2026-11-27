// A shell exporting FLUFFYBOT_* (or an old name of one) leaks them into every child and import-time env snapshot.
import { ENV_PREFIX, isProductEnvName } from "../../shared/brand.ts";

export function isAmbientFluffyBotKey(key: string): boolean {
  return isProductEnvName(key);
}

/** Removes every setting named the way an earlier version named it: a program's entry adopts those names, so one left in
 * a test's environment (a developer's own OMB_DATA_DIR) would point the test at real data. */
export function dropOldSettingNames(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) if (isProductEnvName(key) && !key.startsWith(ENV_PREFIX)) delete env[key];
}

export function stripFluffyBotEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!isAmbientFluffyBotKey(key)) clean[key] = value;
  }
  return clean;
}

export function childEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...stripFluffyBotEnv(process.env), ...overrides };
}
