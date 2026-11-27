import { describe, expect, it } from "vitest";
import { FluffyBotApiError, httpFluffyBotApi } from "./fluffybot-api.ts";

describe("mintPairingCode", () => {
  it("posts without the bridge token: bearer auth would beat owner loopback trust and be refused", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return Response.json({ code: "ABCD-EFGH-IJKL", expiresAt: 1_700_000_000_000, url: "https://box.example/pair#code=ABCD-EFGH-IJKL" });
    }) as unknown as typeof fetch;
    const api = httpFluffyBotApi("http://127.0.0.1:8799", "bridge-token", fetcher);

    const pairing = await api.mintPairingCode("discord owner");

    expect(pairing).toEqual({ code: "ABCD-EFGH-IJKL", expiresAt: 1_700_000_000_000, url: "https://box.example/pair#code=ABCD-EFGH-IJKL" });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("http://127.0.0.1:8799/api/auth/pairing");
    expect(seen[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ label: "discord owner" });
    expect(new Headers(seen[0]!.init.headers).get("authorization")).toBeNull();
  });

  it("throws FluffyBotApiError with the server's message on refusal", async () => {
    const fetcher = (async () => Response.json({ error: "nope" }, { status: 403 })) as unknown as typeof fetch;
    const api = httpFluffyBotApi("http://127.0.0.1:8799", undefined, fetcher);
    await expect(api.mintPairingCode("x")).rejects.toThrowError(FluffyBotApiError);
    await expect(api.mintPairingCode("x")).rejects.toThrowError("nope");
  });
});
