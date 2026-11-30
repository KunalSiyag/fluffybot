import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { adoptInstallNames, installedProfiles, LABELS, NAMES } from "../src/settings.ts";

const docker = (volumes: string[]) => ({ volumeInspect: async (name: string) => (volumes.includes(name) ? { Name: name } : null) });

afterEach(async () => {
  await adoptInstallNames(docker([]));
});

describe("a server's install names", () => {
  it("keeps an older connector's Docker objects and labels on a server it set up, so its data and enrolment are found", async () => {
    expect(await adoptInstallNames(docker(["mausbot-data", "mausbot-connector", "mausbot-backup-20261028-000000-ab12"]))).toBe(true);
    expect(NAMES).toEqual({
      connector: "mausbot-connector", connectorNext: "mausbot-connector-next", home: "mausbot-home", dataVolume: "mausbot-data",
      stateVolume: "mausbot-connector", snapshotVolume: "mausbot-snapshot", backupPrefix: "mausbot-backup-",
    });
    expect(LABELS).toEqual({ role: "com.mausbot.role", instance: "com.mausbot.instance", created: "com.mausbot.created", image: "com.mausbot.image", env: "com.mausbot.env" });
    expect(await adoptInstallNames(docker(["mausbot-connector"]))).toBe(true);
    expect(NAMES.dataVolume).toBe("mausbot-data");
  });

  it("uses the current names on a new server, and once the current install's volumes exist", async () => {
    expect(await adoptInstallNames(docker([]))).toBe(false);
    expect(NAMES.dataVolume).toBe("fluffybot-data");
    expect(LABELS.role).toBe("com.fluffybot.role");
    expect(await adoptInstallNames(docker(["fluffybot-connector", "mausbot-data"]))).toBe(false);
    expect(NAMES.connector).toBe("fluffybot-connector");
  });

  it("runs the bot box under the profiles the server has: an older install's until install.sh puts the current ones there", () => {
    const has = (...paths: string[]) => (path: string) => paths.includes(path);
    expect(installedProfiles("/etc/mausbot", has(join("/etc/mausbot", "seccomp-omb-home.json")))).toEqual({ seccomp: "seccomp-omb-home.json", apparmor: "omb-home-narrow" });
    expect(installedProfiles("/etc/fluffybot", has(join("/etc/fluffybot", "seccomp-fluffybot-home.json"), join("/etc/fluffybot", "seccomp-omb-home.json"))))
      .toEqual({ seccomp: "seccomp-fluffybot-home.json", apparmor: "fluffybot-home-narrow" });
    expect(installedProfiles("/etc/fluffybot", has())).toEqual({ seccomp: "seccomp-fluffybot-home.json", apparmor: "fluffybot-home-narrow" });
  });
});
