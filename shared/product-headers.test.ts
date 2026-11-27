import { describe, expect, it } from "vitest";

import { adoptLegacyHeaders, legacyHeaderName, productHeaderValue, readProductHeader, withLegacyHeaders } from "./product-headers.ts";

describe("product headers under the names older installs used", () => {
  it("names each header exactly as an older install sent it", () => {
    expect(legacyHeaderName("x-fluffybot-cloud-signature")).toBe("x-omb-cloud-signature");
    expect(legacyHeaderName("X-FluffyBot-Hosted-Model-Policy")).toBe("x-omb-hosted-model-policy");
    expect(legacyHeaderName("x-fluffybot-hosted-contract-version")).toBe("x-omb-hosted-contract-version");
    expect(legacyHeaderName("x-fluffybot-poller")).toBe("x-omb-poller");
    expect(legacyHeaderName("x-fluffybot-seam")).toBe("x-omb-seam");
    expect(legacyHeaderName("x-fluffybot-background")).toBe("x-omb-background");
    expect(legacyHeaderName("x-fluffybot-sha256")).toBe("x-omb-sha256");
    expect(legacyHeaderName("x-fluffybot-cli")).toBe("x-openmausbot-cli");
    expect(legacyHeaderName("x-fluffybot-cli-owner")).toBe("x-openmausbot-cli-owner");
    expect(legacyHeaderName("x-fluffybot-companion-auth")).toBe("x-openmausbot-companion-auth");
    expect(legacyHeaderName("x-fluffybot-companion-device")).toBe("x-openmausbot-companion-device");
    expect(legacyHeaderName("x-fluffybot-desktop-owner")).toBe("x-openmausbot-desktop-owner");
    expect(legacyHeaderName("x-fluffybot-control-token")).toBe("x-openmausbot-control-token");
    expect(legacyHeaderName("x-fluffybot-folder")).toBe("x-openmausbot-folder");
    expect(legacyHeaderName("x-fluffybot-handover")).toBe("x-dotbox-handover");
    expect(legacyHeaderName("content-type")).toBe("content-type");
  });

  it("sends both spellings of each product header and leaves other headers alone", () => {
    expect(withLegacyHeaders({ accept: "application/json", "x-fluffybot-cloud-nonce": "n", "x-fluffybot-cli": "1" })).toEqual({
      accept: "application/json", "x-fluffybot-cloud-nonce": "n", "x-omb-cloud-nonce": "n", "x-fluffybot-cli": "1", "x-openmausbot-cli": "1",
    });
  });

  it("gives a header an older install sent its current name, never over one sent under the current name", () => {
    const headers: Record<string, string | string[] | undefined> = {
      "x-omb-cloud-timestamp": "1", "x-openmausbot-companion-device": "phone-1", "x-dotbox-handover": "1",
      "x-omb-background": "1", "x-fluffybot-cli": "new", "x-openmausbot-cli": "old",
    };
    adoptLegacyHeaders(headers);
    expect(headers["x-fluffybot-cloud-timestamp"]).toBe("1");
    expect(headers["x-fluffybot-companion-device"]).toBe("phone-1");
    expect(headers["x-fluffybot-handover"]).toBe("1");
    expect(headers["x-fluffybot-background"]).toBe("1");
    expect(headers["x-fluffybot-cli"]).toBe("new");
  });

  it("reads a header under either name", () => {
    expect(readProductHeader(new Headers({ "x-openmausbot-folder": "1" }), "x-fluffybot-folder")).toBe("1");
    expect(readProductHeader(new Headers({ "x-omb-research-pending": "true" }), "x-fluffybot-research-pending")).toBe("true");
    expect(readProductHeader(new Headers({ "x-fluffybot-folder": "1" }), "x-fluffybot-folder")).toBe("1");
    expect(readProductHeader(new Headers(), "x-fluffybot-folder")).toBeNull();
    expect(productHeaderValue({ "x-openmausbot-control-token": "t" }, "x-fluffybot-control-token")).toBe("t");
  });
});
