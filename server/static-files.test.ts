import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";

import { acceptedEncoding, serveStatic } from "./static-files.ts";

const dir = mkdtempSync(join(tmpdir(), "fluffybot-static-"));
writeFileSync(join(dir, "index.html"), "app");
writeFileSync(join(dir, "rail.html"), "rail");
mkdirSync(join(dir, "assets"));
writeFileSync(join(dir, "assets", "rail-1a2b.js"), "js");
const bundle = "export const answer = 42;\n".repeat(400);
writeFileSync(join(dir, "assets", "App-9f8e.js"), bundle);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function get(path: string, staticDir: string = dir) {
  const answer: { status?: number; headers: Record<string, string>; body?: string } = { headers: {} };
  const res = {
    writeHead(status: number, headers: Record<string, string>) { answer.status = status; answer.headers = headers; return res; },
    end(data: Buffer) { answer.body = String(data); },
  } as unknown as ServerResponse;
  return { served: serveStatic(res, path, staticDir), ...answer };
}

function fetchFrom(path: string, peer: string, headers: Record<string, string>) {
  return new Promise<{ headers: Record<string, string>; body: Buffer }>((resolve) => {
    let sent: Record<string, string> = {};
    const res = {
      writeHead(_status: number, headers: Record<string, string>) { sent = headers; return res; },
      end(data: Buffer) { resolve({ headers: sent, body: Buffer.from(data) }); },
    } as unknown as ServerResponse;
    serveStatic(res, path, dir, { headers, socket: { remoteAddress: peer } } as unknown as IncomingMessage);
  });
}

describe("serveStatic", () => {
  it("answers the window's rail with its own small page, never cached", () => {
    const rail = get("/rail");
    expect(rail.body).toBe("rail");
    expect(rail.headers).toMatchObject({ "content-type": "text/html", "cache-control": "no-cache", "x-frame-options": "DENY" });
  });

  it("answers the app's paths with the app, and keeps hashed assets for good", () => {
    expect(get("/").body).toBe("app");
    expect(get("/settings").body).toBe("app");
    expect(get("/rail/more").body).toBe("app");
    expect(get("/assets/rail-1a2b.js").headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });

  it("compresses the bundle for a browser over the network, brotli first", async () => {
    const br = await fetchFrom("/assets/App-9f8e.js", "203.0.113.7", { "accept-encoding": "gzip, deflate, br" });
    expect(br.headers).toMatchObject({ "content-encoding": "br", vary: "accept-encoding", "cache-control": "public, max-age=31536000, immutable" });
    expect(br.body.length).toBeLessThan(bundle.length / 10);
    expect(brotliDecompressSync(br.body).toString()).toBe(bundle);
    const gz = await fetchFrom("/assets/App-9f8e.js", "203.0.113.7", { "accept-encoding": "gzip" });
    expect(gz.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(gz.body).toString()).toBe(bundle);
    const again = await fetchFrom("/assets/App-9f8e.js", "203.0.113.7", { "accept-encoding": "br" });
    expect(again.body.equals(br.body)).toBe(true);
  });

  it("sends the bundle as it is to the desktop window, and compresses for a proxy on this machine", async () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
      const local = await fetchFrom("/assets/App-9f8e.js", peer, { "accept-encoding": "gzip, br" });
      expect(local.headers["content-encoding"], peer).toBeUndefined();
      expect(local.body.toString()).toBe(bundle);
    }
    const proxied = await fetchFrom("/assets/App-9f8e.js", "127.0.0.1", { "accept-encoding": "gzip, br", "x-forwarded-for": "198.51.100.4" });
    expect(proxied.headers["content-encoding"]).toBe("br");
  });

  it("leaves small files and clients without a shared encoding alone", async () => {
    expect((await fetchFrom("/assets/rail-1a2b.js", "203.0.113.7", { "accept-encoding": "br" })).headers["content-encoding"]).toBeUndefined();
    expect((await fetchFrom("/assets/App-9f8e.js", "203.0.113.7", {})).body.toString()).toBe(bundle);
  });

  it("honours a refused encoding", () => {
    expect(acceptedEncoding("gzip, deflate, br")).toBe("br");
    expect(acceptedEncoding("br;q=0, gzip;q=0.8")).toBe("gzip");
    expect(acceptedEncoding(["gzip;q=0", "br;q=0"])).toBeNull();
    expect(acceptedEncoding("identity")).toBeNull();
    expect(acceptedEncoding(undefined)).toBeNull();
  });
});
