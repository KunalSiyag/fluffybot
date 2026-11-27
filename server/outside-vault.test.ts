import { describe, expect, it } from "vitest";

import { OUTSIDE_VAULT_REFUSAL, outsideVaultRefusal, VAULT_ROUTES } from "./outside-vault.ts";

describe("the vault during outside work", () => {
  it("refuses every vault route to a turn an email or webhook started", () => {
    for (const path of VAULT_ROUTES) {
      expect(outsideVaultRefusal({ method: "POST", path, startedOutside: true })).toBe(OUTSIDE_VAULT_REFUSAL);
    }
  });

  it("lets the person's own turn use the vault", () => {
    for (const path of VAULT_ROUTES) expect(outsideVaultRefusal({ method: "POST", path, startedOutside: false })).toBeNull();
  });

  it("still lets outside work list MCP servers and use routes that hold no secret", () => {
    expect(outsideVaultRefusal({ method: "GET", path: "/api/internal/mcp-servers", startedOutside: true })).toBeNull();
    expect(outsideVaultRefusal({ method: "POST", path: "/api/internal/email/reply", startedOutside: true })).toBeNull();
  });
});
