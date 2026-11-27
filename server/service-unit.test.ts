import { describe, expect, it } from "vitest";

import {
  checkSentinelInstall, launchdPlist, sentinelCommand, sentinelLaunchdPlist, sentinelServicePlan, sentinelSystemdService, sentinelSystemdTimer,
  sentinelUnitCommand, serviceCommand, servicePlan, shippedSentinelCli, systemdUnit, unstableInstallWarning, type ServiceSpec,
} from "./service-unit.ts";

const spec: ServiceSpec = {
  node: "/usr/bin/node",
  script: "/usr/lib/node_modules/fluffybot/cli.js",
  serveArgs: ["--port", "8799", "--data-dir", "/home/maus/.fluffybot", "--domain", "maus.example.com", "--no-pair"],
  dataDir: "/home/maus/.fluffybot",
  user: "maus",
  home: "/home/maus",
  bindsLowPorts: true,
  label: "agentada",
};

describe("service units", () => {
  it("runs the same serve command, with strip-types only for a checkout", () => {
    expect(serviceCommand(spec)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/fluffybot/cli.js", "serve", ...spec.serveArgs]);
    expect(serviceCommand({ ...spec, script: "/srv/FluffyBot/server/fluffybot.ts" })[1]).toBe("--experimental-strip-types");
  });

  it("renders a systemd unit that restarts, runs as the user, and grants low ports only for --domain", () => {
    const unit = systemdUnit(spec);
    expect(unit).toContain("Description=FluffyBot (agentada)");
    expect(unit).toContain("User=maus");
    expect(unit).toContain("Environment=FLUFFYBOT_DATA_DIR=/home/maus/.fluffybot");
    expect(unit).toContain("ExecStart=/usr/bin/node /usr/lib/node_modules/fluffybot/cli.js serve --port 8799 --data-dir /home/maus/.fluffybot --domain maus.example.com --no-pair");
    expect(unit).toContain("Restart=always");
    expect(unit).toContain("AmbientCapabilities=CAP_NET_BIND_SERVICE");
    expect(unit).toContain("WantedBy=multi-user.target");
    const local = systemdUnit({ ...spec, bindsLowPorts: false, serveArgs: ["--port", "8799", "--data-dir", "/home/maus/.fluffybot"] });
    expect(local).not.toContain("CAP_NET_BIND_SERVICE");
    expect(systemdUnit({ ...spec, dataDir: "/home/maus/My Data", serveArgs: ["--data-dir", "/home/maus/My Data"] })).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/fluffybot/cli.js serve --data-dir "/home/maus/My Data"');
  });

  it("renders a launchd agent that keeps the server alive and logs under the data dir", () => {
    const plist = launchdPlist({ ...spec, home: "/Users/maus", dataDir: "/Users/maus/.fluffybot" });
    expect(plist).toContain("<string>com.fluffybot.serve</string>");
    expect(plist).toContain("<string>/usr/bin/node</string>");
    expect(plist).toContain("<string>serve</string>");
    expect(plist).toContain("<string>maus.example.com</string>");
    expect(plist).toContain("<key>KeepAlive</key>");
    expect(plist).toContain("/Users/maus/.fluffybot/logs/service.log");
    expect(launchdPlist({ ...spec, serveArgs: ["--label", "a & b <c>"] })).toContain("<string>a &amp; b &lt;c&gt;</string>");
  });

  it("refuses to point a service at an npx cache, and knows where each platform's file goes", () => {
    expect(unstableInstallWarning("/home/maus/.npm/_npx/abc123/node_modules/fluffybot/cli.js")).toMatch(/\(build the package with `node scripts\/build-npm-package\.mjs` and install the folder it prints with `npm install -g`\) and run `fluffybot service install` from that install\.$/);
    expect(unstableInstallWarning("/usr/lib/node_modules/fluffybot/cli.js")).toBeNull();
    const linux = servicePlan("linux", "/home/maus/.fluffybot");
    expect(linux?.installed).toBe("/etc/systemd/system/fluffybot.service");
    expect(linux?.activate.join("\n")).toContain("systemctl enable --now fluffybot");
    const mac = servicePlan("darwin", "/Users/maus/.fluffybot", "/Users/maus");
    expect(mac?.installed).toBe("/Users/maus/Library/LaunchAgents/com.fluffybot.serve.plist");
    expect(mac?.activate.join("\n")).toContain("launchctl bootstrap gui/$(id -u)");
    expect(servicePlan("win32", "C:\\x")).toBeNull();
  });

  it("renders Sentinel as a launchd agent on an interval, under its own label, logging outside the data dir", () => {
    const out = "/Users/maus/Library/Application Support/fluffybot-sentinel";
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/fluffybot/cli.js", dataDir: "/Users/maus/.fluffybot", home: "/Users/maus", out };
    expect(sentinelCommand(sentinel)).toEqual(["/usr/bin/node", "/usr/lib/node_modules/fluffybot/cli.js", "sentinel", "--once", "--data-dir", "/Users/maus/.fluffybot", "--out", out]);
    expect(sentinelCommand({ ...sentinel, script: "/srv/FluffyBot/server/fluffybot.ts" })[1]).toBe("--experimental-strip-types");
    const plist = sentinelLaunchdPlist(sentinel);
    expect(plist).toContain("<string>com.fluffybot.sentinel</string>");
    expect(plist).toContain("<key>StartInterval</key>\n\t<integer>120</integer>");
    expect(plist).toContain("<string>sentinel</string>");
    expect(plist).not.toContain("KeepAlive");
    expect(plist).toContain(`<string>${out}/sentinel.log</string>`);
    expect(plist).not.toContain(".fluffybot/logs");
    const mac = sentinelServicePlan("darwin", out, "/Users/maus");
    expect(mac?.files).toEqual([{ name: "com.fluffybot.sentinel.plist", installed: "/Users/maus/Library/LaunchAgents/com.fluffybot.sentinel.plist" }]);
    // a path with a space is one argument in the printed commands
    expect(mac?.activate[0]).toBe("mkdir -p /Users/maus/Library/LaunchAgents && cp '/Users/maus/Library/Application Support/fluffybot-sentinel/com.fluffybot.sentinel.plist' /Users/maus/Library/LaunchAgents/com.fluffybot.sentinel.plist");
    expect(mac?.deactivate[0]).toBe("launchctl bootout gui/$(id -u)/com.fluffybot.sentinel");
  });

  it("renders Sentinel as a systemd user timer, with no root", () => {
    const sentinel = { node: "/usr/bin/node", script: "/usr/lib/node_modules/fluffybot/cli.js", dataDir: "/home/maus/My Data", home: "/home/maus", out: "/home/maus/.local/state/fluffybot-sentinel" };
    const unit = sentinelSystemdService(sentinel);
    expect(unit).toContain("Type=oneshot");
    expect(unit).toContain('ExecStart=/usr/bin/node /usr/lib/node_modules/fluffybot/cli.js sentinel --once --data-dir "/home/maus/My Data" --out /home/maus/.local/state/fluffybot-sentinel');
    expect(unit).not.toContain("User=");
    expect(sentinelSystemdTimer()).toContain("OnUnitActiveSec=120s");
    expect(sentinelSystemdTimer()).toContain("WantedBy=timers.target");
    const linux = sentinelServicePlan("linux", sentinel.out, "/home/maus");
    expect(linux?.files.map((file) => file.installed)).toEqual(["/home/maus/.config/systemd/user/fluffybot-sentinel.service", "/home/maus/.config/systemd/user/fluffybot-sentinel.timer"]);
    expect(linux?.activate[0]).toContain("cp /home/maus/.local/state/fluffybot-sentinel/fluffybot-sentinel.service");
    expect(linux?.activate.join("\n")).toContain("systemctl --user enable --now fluffybot-sentinel.timer");
    expect(linux?.activate.join("\n")).not.toContain("sudo");
    expect(sentinelServicePlan("win32", "C:\\x")).toBeNull();
  });

  it("finds the CLI the installed desktop app ships, and runs it as Node", () => {
    const app = "/Applications/FluffyBot.app/Contents";
    const present = new Set([`${app}/MacOS/FluffyBot`, `${app}/Resources/server/fluffybot.js`]);
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => present.has(path))).toEqual({ node: `${app}/MacOS/FluffyBot`, script: `${app}/Resources/server/fluffybot.js` });
    const user = "/Users/maus/Applications/FluffyBot.app/Contents";
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => path.startsWith(user))?.script).toBe(`${user}/Resources/server/fluffybot.js`);
    expect(shippedSentinelCli("linux", "/home/maus", (path) => path.startsWith("/opt/FluffyBot/"))).toEqual({ node: "/opt/FluffyBot/fluffybot", script: "/opt/FluffyBot/resources/server/fluffybot.js" });
    // an app with its script missing, or one released before Sentinel, is no CLI for it
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => path.endsWith("MacOS/FluffyBot"))).toBeNull();
    expect(shippedSentinelCli("darwin", "/Users/maus", (path) => present.has(path), () => false)).toBeNull();
    expect(shippedSentinelCli("win32", "C:\\Users\\maus", () => true)).toBeNull();

    const spec = { node: `${app}/MacOS/FluffyBot`, script: `${app}/Resources/server/fluffybot.js`, dataDir: "/Users/maus/.fluffybot", home: "/Users/maus", out: "/tmp/s", electronRunAsNode: true };
    expect(sentinelLaunchdPlist(spec)).toContain("<key>ELECTRON_RUN_AS_NODE</key>\n\t\t<string>1</string>");
    expect(sentinelSystemdService(spec)).toContain("Environment=ELECTRON_RUN_AS_NODE=1");
    expect(sentinelLaunchdPlist({ ...spec, electronRunAsNode: false })).not.toContain("ELECTRON_RUN_AS_NODE");
  });

  it("keeps every path one quoted value in the systemd unit, and refuses one no unit can hold", () => {
    const spec = { node: "/usr/bin/node", script: "/srv/fluffybot/cli.js", dataDir: "/home/maus/100% $HOME\\", home: "/home/my maus", out: "/home/my maus/.local/state/fluffybot-sentinel" };
    const unit = sentinelSystemdService(spec);
    expect(unit).toContain('Environment="HOME=/home/my maus"');
    // % is no specifier, $ no variable, and the trailing backslash no continuation
    expect(unit).toContain('"/home/maus/100%% $$HOME\\\\"');
    expect(sentinelUnitCommand(unit)).toEqual({ node: "/usr/bin/node", script: "/srv/fluffybot/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService({ ...spec, script: "/srv/100% $x/cli.js" }))?.script).toBe("/srv/100% $x/cli.js");
    for (const bad of ["/home/maus\n[Service]\nExecStartPre=/bin/true", "/home/maus\r", "/home/\0maus"]) {
      expect(() => sentinelSystemdService({ ...spec, home: bad })).toThrow(/line break or NUL/);
      expect(() => sentinelLaunchdPlist({ ...spec, dataDir: bad })).toThrow(/line break or NUL/);
    }
  });

  it("reads back what an installed unit runs, and calls it stale when either path is gone", () => {
    const spec = { node: "/opt/node & co/bin/node", script: "/srv/fluffybot/cli.js", dataDir: "/home/maus/My Data", home: "/home/maus", out: "/home/maus/.local/state/fluffybot-sentinel" };
    expect(sentinelUnitCommand(sentinelLaunchdPlist(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/fluffybot/cli.js" });
    expect(sentinelUnitCommand(sentinelSystemdService(spec))).toEqual({ node: "/opt/node & co/bin/node", script: "/srv/fluffybot/cli.js" });
    expect(sentinelUnitCommand("[Service]\nType=oneshot\n")).toBeNull();

    const unit = "/home/maus/.config/systemd/user/fluffybot-sentinel.service";
    const timer = "/home/maus/.config/systemd/user/fluffybot-sentinel.timer";
    const files = new Map([[unit, sentinelSystemdService(spec)]]);
    const fs = (present: string[]) => ({ exists: (path: string) => files.has(path) || present.includes(path), read: (path: string) => files.get(path)! });
    expect(checkSentinelInstall("linux", "/home/maus", fs([spec.node, spec.script, timer]))).toMatchObject({ status: "ok", unit });
    expect(checkSentinelInstall("linux", "/home/maus", fs([spec.node, timer]))).toMatchObject({ status: "stale", missing: ["/srv/fluffybot/cli.js"] });
    // the service without its timer never runs
    expect(checkSentinelInstall("linux", "/home/maus", fs([spec.node, spec.script]))).toMatchObject({ status: "stale", missing: [timer] });
    expect(checkSentinelInstall("darwin", "/Users/maus", fs([]))).toEqual({ status: "not_installed", unit: "/Users/maus/Library/LaunchAgents/com.fluffybot.sentinel.plist" });
    files.set(unit, "garbage");
    expect(checkSentinelInstall("linux", "/home/maus", fs([]))).toEqual({ status: "unreadable", unit });
    expect(checkSentinelInstall("win32", "C:\\Users\\maus", fs([]))).toEqual({ status: "unsupported" });
  });

  it("checks the schedule an older install left under its earlier name while no current one is installed", () => {
    const spec = { node: "/opt/Dotbox/dotbox", script: "/opt/Dotbox/resources/server/openmausbot.js", dataDir: "/home/maus/.openmausbot", home: "/home/maus", out: "/home/maus/.local/state/openmausbot-sentinel" };
    const earlier = "/home/maus/.config/systemd/user/openmausbot-sentinel.service";
    const files = new Map([[earlier, sentinelSystemdService(spec)]]);
    const fs = { exists: (path: string) => files.has(path), read: (path: string) => files.get(path)! };
    expect(checkSentinelInstall("linux", "/home/maus", fs)).toMatchObject({ status: "stale", unit: earlier, missing: [spec.node, spec.script, "/home/maus/.config/systemd/user/openmausbot-sentinel.timer"] });
  });

  it("stops and removes what an older install named the service and the Sentinel schedule before installing the current ones", () => {
    const present = new Set(["/etc/systemd/system/openmausbot.service", "/Users/maus/Library/LaunchAgents/com.openmausbot.serve.plist",
      "/home/maus/.config/systemd/user/openmausbot-sentinel.timer", "/Users/maus/Library/LaunchAgents/com.openmausbot.sentinel.plist"]);
    const exists = (path: string) => present.has(path);
    const linux = servicePlan("linux", "/home/maus/.fluffybot", "/home/maus", exists)!;
    expect(linux.activate.slice(0, 3)).toEqual(["sudo systemctl disable --now openmausbot", "sudo rm /etc/systemd/system/openmausbot.service", "sudo install -m 644 /home/maus/.fluffybot/fluffybot.service /etc/systemd/system/fluffybot.service"]);
    expect(linux.deactivate).toEqual(["sudo systemctl disable --now openmausbot", "sudo rm /etc/systemd/system/openmausbot.service", "sudo systemctl daemon-reload"]);
    present.add("/etc/systemd/system/fluffybot.service");
    expect(servicePlan("linux", "/home/maus/.fluffybot", "/home/maus", exists)!.deactivate.slice(0, 2)).toEqual(["sudo systemctl disable --now fluffybot", "sudo rm /etc/systemd/system/fluffybot.service"]);
    const mac = servicePlan("darwin", "/Users/maus/.fluffybot", "/Users/maus", exists)!;
    expect(mac.activate.slice(0, 2)).toEqual(["launchctl bootout gui/$(id -u)/com.openmausbot.serve", "rm /Users/maus/Library/LaunchAgents/com.openmausbot.serve.plist"]);
    expect(servicePlan("linux", "/home/maus/.fluffybot", "/home/maus")!.activate[0]).toMatch(/^sudo install /);

    const sentinel = sentinelServicePlan("linux", "/home/maus/.local/state/fluffybot-sentinel", "/home/maus", exists)!;
    expect(sentinel.activate.slice(0, 2)).toEqual(["systemctl --user disable --now openmausbot-sentinel.timer",
      "rm /home/maus/.config/systemd/user/openmausbot-sentinel.service /home/maus/.config/systemd/user/openmausbot-sentinel.timer"]);
    expect(sentinel.activate.at(-1)).toBe("systemctl --user enable --now fluffybot-sentinel.timer");
    expect(sentinel.deactivate).toEqual([...sentinel.activate.slice(0, 2), "systemctl --user daemon-reload"]);
    expect(sentinelServicePlan("darwin", "/x", "/Users/maus", exists)!.activate[0]).toBe("launchctl bootout gui/$(id -u)/com.openmausbot.sentinel");
  });
});
