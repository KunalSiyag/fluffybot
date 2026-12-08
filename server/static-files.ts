// The desktop bundle served from FLUFFYBOT_STATIC_DIR: content types, cache rules, compression and the SPA fallback.
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlib, gzip } from "node:zlib";

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};
const COMPRESSIBLE = new Set([".html", ".js", ".css", ".txt", ".svg", ".json", ".webmanifest"]);
const MIN_COMPRESS_BYTES = 1024;
const COMPRESSED_CACHE_LIMIT_BYTES = 64 * 1024 * 1024;

/** Never framed (a hidden frame could act on a pair or sign-in page unseen), and no Referer. */
const PAGE_HEADERS = { "content-security-policy": "frame-ancestors 'none'", "x-frame-options": "DENY", "referrer-policy": "no-referrer" } as const;

/** Pages with an entry of their own: the app, and the desktop window's rail of places. */
const PAGES: Record<string, string> = { "/": "/index.html", "/rail": "/rail.html" };

type Encoding = "br" | "gzip";
const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const compressedAssets = new Map<string, Promise<Buffer>>();
let compressedAssetBytes = 0;

export function acceptedEncoding(header: string | string[] | undefined): Encoding | null {
  const offered = new Map((Array.isArray(header) ? header.join(",") : header ?? "").split(",").flatMap((part) => {
    const [name = "", ...params] = part.trim().toLowerCase().split(";");
    const q = params.map((param) => /^\s*q=([\d.]+)\s*$/.exec(param)?.[1]).find(Boolean);
    return name ? [[name, q === undefined ? 1 : Number(q)] as const] : [];
  }));
  return (offered.get("br") ?? 0) > 0 ? "br" : (offered.get("gzip") ?? 0) > 0 ? "gzip" : null;
}

/** A browser on this machine (the desktop window) gains nothing from compression; one behind a local proxy does. */
function directLoopback(req: IncomingMessage): boolean {
  const peer = req.socket?.remoteAddress ?? "";
  return !req.headers["x-forwarded-for"] && (peer === "::1" || peer.startsWith("127.") || peer.startsWith("::ffff:127."));
}

function compress(data: Buffer, encoding: Encoding): Promise<Buffer> {
  return encoding === "br"
    ? brotli(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 5, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length } })
    : gzipAsync(data, { level: 6 });
}

/** Hashed assets never change under one URL, so each is compressed once per encoding while the cache has room. */
function compressedAsset(file: string, data: Buffer, encoding: Encoding): Promise<Buffer> {
  const key = `${encoding}\0${file}`;
  const cached = compressedAssets.get(key);
  if (cached) return cached;
  const pending = compress(data, encoding);
  compressedAssets.set(key, pending);
  pending.then(
    (out) => {
      if (compressedAssetBytes + out.length <= COMPRESSED_CACHE_LIMIT_BYTES) compressedAssetBytes += out.length;
      else compressedAssets.delete(key);
    },
    () => compressedAssets.delete(key),
  );
  return pending;
}

function send(res: ServerResponse, req: IncomingMessage | undefined, file: string, data: Buffer, headers: Record<string, string>, immutable: boolean): void {
  const encoding = req && COMPRESSIBLE.has(extname(file)) && data.length >= MIN_COMPRESS_BYTES && !directLoopback(req)
    ? acceptedEncoding(req.headers["accept-encoding"])
    : null;
  if (!encoding) {
    res.writeHead(200, { ...headers, ...(req ? { vary: "accept-encoding" } : {}) });
    res.end(data);
    return;
  }
  (immutable ? compressedAsset(file, data, encoding) : compress(data, encoding)).then(
    (body) => {
      res.writeHead(200, { ...headers, vary: "accept-encoding", "content-encoding": encoding, "content-length": String(body.length) });
      res.end(body);
    },
    () => {
      res.writeHead(200, { ...headers, vary: "accept-encoding" });
      res.end(data);
    },
  );
}

/** Public by design: the same bundle anyone can download, with no secrets, and /pair must load before a session exists. */
export function serveStatic(res: ServerResponse, path: string, staticDir: string | null, req?: IncomingMessage): boolean {
  if (!staticDir) return false;
  const safe = PAGES[path] ?? path.replace(/\.\./g, "");
  const file = join(staticDir, safe);
  try {
    const data = readFileSync(file);
    const type = MIME[extname(file)] ?? "application/octet-stream";
    // Vite content-hashes every file under /assets/, so those URLs are immutable while public/ has no assets/ dir.
    const immutable = type !== "text/html" && safe.startsWith("/assets/");
    const cache = type === "text/html" ? "no-cache" : immutable ? "public, max-age=31536000, immutable" : null;
    send(res, req, file, data, { "content-type": type, ...(type === "text/html" ? PAGE_HEADERS : {}), ...(cache ? { "cache-control": cache } : {}) }, immutable);
    return true;
  } catch {
      // SPA fallback, never immutable: a missing chunk answered with the page must not stay cached under the chunk's URL.
    try {
      const index = join(staticDir, "index.html");
      send(res, req, index, readFileSync(index), { "content-type": "text/html", "cache-control": "no-cache", ...PAGE_HEADERS }, false);
      return true;
    } catch {
      return false;
    }
  }
}
