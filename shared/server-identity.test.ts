import { describe, expect, it } from "vitest";

import { isPairingCredential, isSessionToken, isWholePairingCredential, PAIRING_CREDENTIAL_PREFIX, SESSION_TOKEN_PREFIX } from "./credentials.ts";
import { currentWellKnownPath, ENVIRONMENT_PATH, HEALTH_APP, isOwnHealthApp, wellKnownPaths } from "./server-identity.ts";

describe("a server of any age", () => {
  it("answers health as fluffybot, and an older server's openmausbot is still ours", () => {
    expect(HEALTH_APP).toBe("fluffybot");
    expect(isOwnHealthApp("fluffybot")).toBe(true);
    expect(isOwnHealthApp("openmausbot")).toBe(true);
    expect(isOwnHealthApp("something-else")).toBe(false);
    expect(isOwnHealthApp(undefined)).toBe(false);
  });

  it("serves its public routes under the folder an older server used too", () => {
    expect(ENVIRONMENT_PATH).toBe("/.well-known/fluffybot/environment");
    expect(currentWellKnownPath("/.well-known/openmausbot/environment")).toBe("/.well-known/fluffybot/environment");
    expect(currentWellKnownPath("/.well-known/openmausbot/domain-check/ab")).toBe("/.well-known/fluffybot/domain-check/ab");
    expect(currentWellKnownPath("/.well-known/fluffybot/environment")).toBe("/.well-known/fluffybot/environment");
    expect(currentWellKnownPath("/api/health")).toBe("/api/health");
    expect(wellKnownPaths(ENVIRONMENT_PATH)).toEqual(["/.well-known/fluffybot/environment", "/.well-known/openmausbot/environment"]);
    expect(wellKnownPaths("/api/health")).toEqual(["/api/health"]);
  });

  it("issues fluffybot_ credentials and accepts the omb_ ones an older server issued", () => {
    const body = "a".repeat(43);
    expect(SESSION_TOKEN_PREFIX).toBe("fluffybot_sess_");
    expect(PAIRING_CREDENTIAL_PREFIX).toBe("fluffybot_pair_");
    expect(isSessionToken(`omb_sess_${body}`)).toBe(true);
    expect(isSessionToken(`fluffybot_sess_${body}`)).toBe(true);
    expect(isSessionToken(`omb_pair_${body}`)).toBe(false);
    expect(isPairingCredential(`omb_pair_${body}`)).toBe(true);
    expect(isWholePairingCredential(`omb_pair_${body}`)).toBe(true);
    expect(isWholePairingCredential(`fluffybot_pair_${body}`)).toBe(true);
    expect(isWholePairingCredential(`omb_pair_${body}x`)).toBe(false);
    expect(isWholePairingCredential(`dotbox_pair_${body}`)).toBe(false);
  });
});
