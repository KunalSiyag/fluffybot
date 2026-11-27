import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { PHONE_EXPO_GO_SCOPE_KEY } from "../src/legacy-names.generated.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) throw new Error("usage: snapshot-expo-go.mts <output folder>");
const port = process.env.SNAPSHOT_PORT ?? "8199";
const origin = `http://127.0.0.1:${port}`;
const PLACEHOLDER_HOST = "fluffybot-host.invalid";
const PLACEHOLDER_ACCOUNT = "fluffybot-expo-account.invalid";
const BOUNDARY = "fluffybot-expo-go";

interface RegisteredAsset { httpServerLocation: string; name: string; type: string; hash: string; scales: number[] }

const expo = spawn(process.execPath, [join(root, "node_modules", "expo", "bin", "cli"), "start", "--no-dev", "--minify", "--host", "localhost", "--port", port], {
  cwd: root,
  env: { ...process.env, CI: "1", EXPO_OFFLINE: "1", EXPO_NO_TELEMETRY: "1" },
  stdio: ["ignore", "ignore", "inherit"],
});

async function waitForExpo() {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    const status = await fetch(`${origin}/status`).then((response) => response.text()).catch(() => "");
    if (status.includes("packager-status:running")) return;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error("the Expo server did not start");
}

async function bytes(url: string): Promise<Buffer> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

function write(path: string, data: Buffer | string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

interface Manifest {
  id: string;
  launchAsset: { url: string };
  extra?: {
    scopeKey?: string;
    expoGo?: { username?: string };
    expoClient?: {
      icon?: string;
      iconUrl?: string;
      splash?: { image?: string; imageUrl?: string };
      android?: { adaptiveIcon?: { foregroundImage?: string; foregroundImageUrl?: string } };
    };
  };
}

/** Saves a project icon where the edge serves it and gives the address Expo Go asks for. */
function servedIcon(path: string): string {
  const name = /^\.\/assets\/([a-z0-9-]+\.png)$/.exec(path)?.[1];
  if (!name) throw new Error(`app.json names an icon the edge cannot serve: ${path}`);
  write(join(out, "icons", name), readFileSync(join(root, "assets", name)));
  return `https://${PLACEHOLDER_HOST}/assets/assets/${name}`;
}

async function snapshot(platform: "ios" | "android") {
  const response = await fetch(`${origin}/`, {
    headers: {
      "expo-platform": platform,
      accept: "multipart/mixed,application/expo+json,application/json",
      "expo-protocol-version": "1",
      forwarded: `host=${PLACEHOLDER_HOST};proto=https`,
    },
  });
  const boundary = response.headers.get("content-type")?.match(/boundary=([^;]+)/)?.[1];
  if (!response.ok || !boundary) throw new Error(`the ${platform} manifest answered ${response.status} ${response.headers.get("content-type")}`);
  const body = await response.text();
  const json = { from: body.indexOf("{"), to: body.lastIndexOf("}") + 1 };
  const manifest = JSON.parse(body.slice(json.from, json.to)) as Manifest;
  if (/^https?:/.test(manifest.launchAsset.url)) throw new Error(`the ${platform} manifest has an absolute bundle URL`);

  // Expo Go keeps an app's SecureStore and AsyncStorage under extra.scopeKey, which Expo CLI (SDK 58) makes up anew for
  // each offline build; every release serves the same one, so an update keeps the phone signed in.
  if (!manifest.extra?.scopeKey) throw new Error(`the ${platform} manifest has no extra.scopeKey`);
  manifest.extra.scopeKey = PHONE_EXPO_GO_SCOPE_KEY;

  // Expo CLI (SDK 58) adds the icon and splash addresses only after downloading its config schema from Expo's servers,
  // which an offline build cannot do. Expo Go shows its own logo for an address it cannot load, so each is absolute.
  const client = manifest.extra?.expoClient;
  if (client?.icon) client.iconUrl = servedIcon(client.icon);
  if (client?.splash?.image) client.splash.imageUrl = servedIcon(client.splash.image);
  const adaptive = client?.android?.adaptiveIcon;
  if (adaptive?.foregroundImage) adaptive.foregroundImageUrl = servedIcon(adaptive.foregroundImage);

  // Expo Go for iOS (since its SDK 57 release) opens a development project on a real iPhone only when
  // extra.expoGo.username is the Expo account it is signed in to. A signed-in Expo CLI writes that name; this build is
  // offline, so the edge writes the account its FluffyBot was started for, in the same place.
  const expoGo = manifest.extra?.expoGo;
  if (!expoGo) throw new Error(`the ${platform} manifest has no extra.expoGo`);
  expoGo.username = PLACEHOLDER_ACCOUNT;
  const account = `,"username":"${PLACEHOLDER_ACCOUNT}"`;
  const saved = body.slice(0, json.from) + JSON.stringify(manifest) + body.slice(json.to);
  if (saved.split(account).length !== 2) throw new Error(`the ${platform} manifest does not take an account where expected`);
  write(
    join(out, `manifest-${platform}.multipart`),
    saved
      .split(boundary).join(BOUNDARY)
      .split(PLACEHOLDER_HOST).join("{{.Host}}")
      .split(account).join('{{with env "FLUFFYBOT_EXPO_USERNAME"}},"username":{{toJson .}}{{end}}'),
  );

  const bundle = (await bytes(new URL(manifest.launchAsset.url, `${origin}/`).href)).toString("utf8");
  write(join(out, "bundles", `${platform}.js`), bundle);

  let files = 0;
  for (const match of bundle.matchAll(/registerAsset\((\{[\s\S]*?\})\)/g)) {
    const asset = JSON.parse(match[1]!) as RegisteredAsset;
    for (const scale of new Set(asset.scales)) {
      const file = `${asset.name}${scale === 1 ? "" : `@${scale}x`}.${asset.type}`;
      const target = join(out, "assets", asset.hash, file);
      if (existsSync(target)) continue;
      write(target, await bytes(`${origin}${asset.httpServerLocation}/${file}?platform=${platform}&hash=${asset.hash}`));
      files += 1;
    }
  }
  console.log(`${platform}: manifest ${manifest.id}, bundle ${Math.round(bundle.length / 1024)} KB, ${files} new asset files`);
}

try {
  await waitForExpo();
  await snapshot("ios");
  await snapshot("android");
} finally {
  expo.kill("SIGTERM");
}
