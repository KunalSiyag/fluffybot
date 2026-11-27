import { createHash, createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isCloudCredential } from "./cloud-credentials.ts";
import { teamPolicySignature } from "./cloud-team-policy.ts";
import { bugReportsHomeSignature } from "./devs-report-send.ts";
import { pagesAuthHeaders, pagesHomeSignature } from "./pages/access.ts";
import { adoptLegacySessionCookie, legacySessionCookieName, resolveRequestAuth, sessionCookieName } from "./request-auth.ts";
import { generatePairingCredential, isPairingCredential, SessionRegistry } from "./sessions.ts";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const request = (headers: Record<string, string>, method = "GET") => ({ headers, method }) as unknown as IncomingMessage;

describe("sign-ins made before the rename", () => {
  let dir: string;
  let sessions: SessionRegistry;
  const oldToken = `omb_sess_${"o".repeat(43)}`;
  const cookieName = sessionCookieName(8799, "3f2a-env");

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fluffybot-compat-"));
    const now = Date.now();
    writeFileSync(join(dir, "sessions.json"), JSON.stringify({ version: 1, sessions: [{
      id: "old-phone", tokenHash: sha256(oldToken), label: "Phone", scopes: ["admin", "client"], createdAt: now, lastSeenAt: now, expiresAt: now + 86_400_000,
    }] }));
    sessions = new SessionRegistry({ file: join(dir, "sessions.json") });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const resolve = (req: IncomingMessage) =>
    resolveRequestAuth(req, { sessions, cookieName, streamPath: "/api/events", url: new URL("/api/bots", "http://x") });

  it("still accepts an omb_sess_ bearer token, and issues fluffybot_sess_ ones", () => {
    expect(resolve(request({ host: "bots.example.com", authorization: `Bearer ${oldToken}` })).auth).toMatchObject({ kind: "session", via: "bearer" });
    expect(sessions.issue({ label: "new", scopes: ["client"] }).token).toMatch(/^fluffybot_sess_[A-Za-z0-9_-]{43}$/);
  });

  it("reads a browser's omb_session_ cookie as its session, and reports it so the reply renames it", () => {
    const legacy = legacySessionCookieName(8799, "3f2a-env");
    expect(legacy).toBe("omb_session_8799_3f2aenv");
    expect(cookieName).toBe("fluffybot_session_8799_3f2aenv");
    const req = request({ host: "bots.example.com", origin: "http://bots.example.com", cookie: `other=1; ${legacy}=${oldToken}` });
    expect(adoptLegacySessionCookie(req, cookieName, legacy)).toBe(true);
    expect(resolve(req).auth).toMatchObject({ kind: "session", via: "cookie" });
    const current = request({ cookie: `${cookieName}=new; ${legacy}=old` });
    expect(adoptLegacySessionCookie(current, cookieName, legacy)).toBe(true);
    expect(current.headers.cookie).toBe(`${cookieName}=new; ${legacy}=old`);
    expect(adoptLegacySessionCookie(request({ cookie: `${cookieName}=new` }), cookieName, legacy)).toBe(false);
  });

  it("takes an omb_pair_ credential for a pairing credential, and hands out fluffybot_pair_ ones", () => {
    expect(isPairingCredential(`omb_pair_${"p".repeat(43)}`)).toBe(true);
    expect(generatePairingCredential()).toMatch(/^fluffybot_pair_[A-Za-z0-9_-]{43}$/);
  });
});

describe("requests signed for the upstream Cloud", () => {
  const hmac = (label: string) => createHmac("sha256", "secret").update(`${label}\nm-1\n1700000000\nnonce\n${createHash("sha256").update("{}").digest("base64url")}`).digest("base64url");

  it("sign with the labels the Cloud Admin checks", () => {
    expect(bugReportsHomeSignature("secret", "m-1", "1700000000", "nonce", "{}")).toBe(hmac("omb-bug-reports-v1"));
    expect(pagesHomeSignature("secret", "m-1", "1700000000", "nonce", "{}")).toBe(hmac("omb-pages-v1"));
    expect(teamPolicySignature("secret", "m-1", "1700000000", "nonce", "{}")).toBe(hmac("omb-team-policy-v1"));
  });

  it("carry the signed headers under the names the Cloud Admin reads, and the current ones", () => {
    const headers = pagesAuthHeaders({ kind: "home", url: "https://cloud.example", machineId: "m-1", secret: "secret" }, "{}", 1_700_000_000_000);
    for (const part of ["machine", "timestamp", "nonce", "signature"]) {
      expect(headers[`x-omb-cloud-${part}`], part).toBeTruthy();
      expect(headers[`x-fluffybot-cloud-${part}`], part).toBe(headers[`x-omb-cloud-${part}`]);
    }
  });

  it("accept the credentials the upstream Cloud issues, under its omb_ prefixes", () => {
    const body = "c".repeat(43);
    expect(isCloudCredential("includedAi", `omb_ai_${body}`)).toBe(true);
    expect(isCloudCredential("pages", `omb_pd_${body}`)).toBe(true);
    expect(isCloudCredential("desktopRelay", `omb_xd_${body}`)).toBe(true);
    expect(isCloudCredential("hostedWorkspace", `omb_workspace_${body}`)).toBe(true);
    expect(isCloudCredential("includedAi", `fluffybot_ai_${body}`)).toBe(true);
    expect(isCloudCredential("includedAi", `omb_pd_${body}`)).toBe(false);
    expect(isCloudCredential("includedAi", `omb_ai_${body}=`)).toBe(false);
  });
});
