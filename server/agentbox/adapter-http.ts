import { AgentboxError } from "./client.ts";
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const SAFE_CODE = /^[a-z0-9_]{1,64}$/;

const MAX_JSON_BYTES = 1024 * 1024;

export class HttpError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (value: string) => createHash("sha256").update(value).digest();

export function tokenMatches(expected: string, header: string | undefined): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(header ?? "");
  if (!match) return false;
  return timingSafeEqual(sha256(expected), sha256(match[1].trim()));
}

export function send(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text), "cache-control": "no-store" });
  res.end(text);
}

export function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  send(res, status, { ok: false, message, error: { code: SAFE_CODE.test(code) ? code : "error", message } });
}

/** Agentbox failures in Boat's vocabulary. The adapter's own key being refused is a server fault, not the person's token. */
export function translate(error: unknown): HttpError {
  if (error instanceof HttpError) return error;
  if (error instanceof AgentboxError) {
    const code = (error.code ?? "").toLowerCase();
    const safe = SAFE_CODE.test(code) ? code : "agentbox_error";
    if (error.status === 0) return new HttpError(502, "agentbox_unreachable", "Agentbox could not be reached");
    if (error.status === 401 || error.status === 403) {
      return new HttpError(502, "agentbox_auth", "Agentbox rejected the adapter's GMI_AGENTBOX_API_KEY");
    }
    if (error.status >= 500) return new HttpError(502, safe, `Agentbox: ${error.message}`);
    if ([400, 404, 409, 410, 413, 422, 429].includes(error.status)) return new HttpError(error.status, safe, `Agentbox: ${error.message}`);
    return new HttpError(502, safe, `Agentbox: ${error.message}`);
  }
  return new HttpError(500, "internal", "adapter error");
}

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > limit) throw new HttpError(413, "payload_too_large", "request body is too large");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: IncomingMessage, limit = MAX_JSON_BYTES): Promise<Record<string, unknown>> {
  const raw = await readBody(req, limit);
  if (!raw.length) return {};
  try {
    const parsed: unknown = JSON.parse(raw.toString("utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
  }
  throw new HttpError(400, "invalid_json", "request body must be a JSON object");
}
