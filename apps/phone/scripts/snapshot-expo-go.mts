import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.argv[2];
if (!out) throw new Error("usage: snapshot-expo-go.mts <output folder>");
const port = process.env.SNAPSHOT_PORT ?? "8199";
const origin = `http://127.0.0.1:${port}`;
const PLACEHOLDER_HOST = "dotbox-host.invalid";
const BOUNDARY = "dotbox-expo-go";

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
  const manifest = JSON.parse(body.slice(body.indexOf("{"), body.lastIndexOf("}") + 1)) as { id: string; launchAsset: { url: string } };
  if (/^https?:/.test(manifest.launchAsset.url)) throw new Error(`the ${platform} manifest has an absolute bundle URL`);
  write(join(out, `manifest-${platform}.multipart`), body.split(boundary).join(BOUNDARY).split(PLACEHOLDER_HOST).join("{{.Host}}"));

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
