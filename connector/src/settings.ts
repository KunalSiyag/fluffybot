// Names, paths and limits the connector, install.sh and the e2e share. install.sh repeats the names it needs, and a
// test holds them equal.

import { existsSync } from "node:fs";
import { join } from "node:path";

import { LEGACY_CONNECTOR_APPARMOR_PROFILE, LEGACY_CONNECTOR_ID, LEGACY_CONNECTOR_SECCOMP_FILE } from "./legacy-names.generated.ts";

export const CONNECTOR_VERSION = "1.0.0";

const namesFor = (id: string) => ({
  connector: `${id}-connector`,
  connectorNext: `${id}-connector-next`,
  home: `${id}-home`,
  dataVolume: `${id}-data`,
  stateVolume: `${id}-connector`,
  snapshotVolume: `${id}-snapshot`,
  backupPrefix: `${id}-backup-`,
});

const labelsFor = (id: string) => ({
  role: `com.${id}.role`,
  instance: `com.${id}.instance`,
  created: `com.${id}.created`,
  image: `com.${id}.image`,
  env: `com.${id}.env`,
});

type InstallNames = Readonly<ReturnType<typeof namesFor>>;
type InstallLabels = Readonly<ReturnType<typeof labelsFor>>;

/** Docker objects the connector owns. A server an older connector set up keeps its own (adoptInstallNames). */
export let NAMES: InstallNames = namesFor("fluffybot");
export let LABELS: InstallLabels = labelsFor("fluffybot");

/**
 * Names this server's Docker objects as its install did: an older connector's (named with LEGACY_CONNECTOR_ID)
 * when only those exist, so its data, backups and enrolment stay where they are. Each command calls it once, first.
 */
export async function adoptInstallNames(docker: { volumeInspect(name: string): Promise<unknown> }): Promise<boolean> {
  const current = namesFor("fluffybot");
  const earlier = namesFor(LEGACY_CONNECTOR_ID);
  const exists = async (name: string) => Boolean(await docker.volumeInspect(name));
  const isEarlier = !(await exists(current.dataVolume)) && !(await exists(current.stateVolume))
    && ((await exists(earlier.dataVolume)) || (await exists(earlier.stateVolume)));
  NAMES = isEarlier ? earlier : current;
  LABELS = labelsFor(isEarlier ? LEGACY_CONNECTOR_ID : "fluffybot");
  return isEarlier;
}

/** Backups the connector keeps; a newer one replaces the oldest. */
export const BACKUPS_KEPT = 3;

/** The host folder an older install mounted for its connector, at the same path inside it. */
const EARLIER_HOST_CONFIG = `/etc/${LEGACY_CONNECTOR_ID}`;

/** Inside the connector's container. */
export const PATHS = {
  state: process.env.FLUFFYBOT_STATE_DIR || "/state",
  docker: process.env.FLUFFYBOT_DOCKER_SOCKET || "/var/run/docker.sock",
  /** /etc/fluffybot on the host, mounted read-only: the seccomp profile install.sh put there. */
  hostConfig: process.env.FLUFFYBOT_HOST_CONFIG_DIR || (!existsSync("/etc/fluffybot") && existsSync(EARLIER_HOST_CONFIG) ? EARLIER_HOST_CONFIG : "/etc/fluffybot"),
  /** The connector's own copies, which install.sh installs from this image. */
  profiles: process.env.FLUFFYBOT_PROFILES_DIR || "/app/profiles",
} as const;

/** The bot box's profiles as this connector ships them (in PATHS.profiles) and install.sh installs them. */
export const SHIPPED_SECCOMP_FILE = "seccomp-fluffybot-home.json";
export const SHIPPED_APPARMOR_PROFILE = "fluffybot-home-narrow";

/** The profiles a server has installed: an older install's, until install.sh runs again and puts this connector's there. */
export function installedProfiles(hostConfig: string, exists: (path: string) => boolean = existsSync): { seccomp: string; apparmor: string } {
  return !exists(join(hostConfig, SHIPPED_SECCOMP_FILE)) && exists(join(hostConfig, LEGACY_CONNECTOR_SECCOMP_FILE))
    ? { seccomp: LEGACY_CONNECTOR_SECCOMP_FILE, apparmor: LEGACY_CONNECTOR_APPARMOR_PROFILE }
    : { seccomp: SHIPPED_SECCOMP_FILE, apparmor: SHIPPED_APPARMOR_PROFILE };
}

const installed = installedProfiles(PATHS.hostConfig);
export const SECCOMP_FILE = installed.seccomp;
export const APPARMOR_PROFILE = installed.apparmor;

/** Where the home's edge listens on the server: loopback only, reached by the tunnel and by the connector. */
export const HOME_PORT = 8080;

/**
 * On a stock Docker host the bot box needs our AppArmor and seccomp profiles and no masked /proc paths; the home needs
 * Docker's init, shared memory for Chrome, time to stop cleanly (its launcher kills its children at 20 s), and only the
 * four capabilities its root launcher uses. No --privileged, no added capability, no restart policy: the connector
 * restarts the home.
 */
export const HOME_CAPABILITIES = ["CHOWN", "SETUID", "SETGID", "KILL"] as const;
export const HOME_STOP_TIMEOUT_S = 30;
export const HOME_SHM_BYTES = 512 * 1024 * 1024;
export const HOME_OOM_SCORE_ADJ = -800;

/** The first home image whose launcher clears another container's data-directory lease itself. */
export const LEASE_FIXED_VERSION = [0, 1, 131] as const;

export function envSeconds(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? NaN : Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}
