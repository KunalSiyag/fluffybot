import { describe, expect, it, vi } from "vitest";
import { createGmiAuth, gmiAuthConfigFromEnv } from "./gmi-auth.ts";

const KEY = "gmi_test_key_abcd1234";
const config = { apiBase: "https://gmi.test/v1/agents", deployment: "dotbox" };

const fetcher = (status: number) => vi.fn(async () => new Response("{}", { status }));

describe("GMI key sign-in", () => {
  it("accepts a key GMI recognizes for the deployment, hitting GMI with the key as the bearer token", async () => {
    const f = fetcher(200);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(KEY)).resolves.toEqual({ ok: true });
    expect(f).toHaveBeenCalledOnce();
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gmi.test/v1/agents/deployments/dotbox");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
  });

  it.each([401, 403, 404])("refuses keys GMI answers %i, and caches the refusal briefly", async (status) => {
    const f = fetcher(status);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    const first = await auth.verify(KEY);
    expect(first).toMatchObject({ ok: false, status: 401 });
    const second = await auth.verify(KEY);
    expect(second).toMatchObject({ ok: false, status: 401 });
    expect(f).toHaveBeenCalledOnce();
  });

  it("caches a verified key so silent re-connects do not hammer GMI", async () => {
    const f = fetcher(200);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await auth.verify(KEY);
    await auth.verify(KEY);
    expect(f).toHaveBeenCalledOnce();
  });

  it("reports GMI outages as 503 without caching them or blaming the key", async () => {
    const f = vi.fn(async () => { throw new Error("connection reset"); });
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(KEY)).resolves.toMatchObject({ ok: false, status: 503 });
    const f2 = fetcher(200);
    const auth2 = createGmiAuth({ config, fetcher: f2 as unknown as typeof fetch });
    await expect(auth2.verify(KEY)).resolves.toEqual({ ok: true });
  });

  it.each(["short", "has whitespace in it", "", "x".repeat(300)])("rejects malformed key %j without calling GMI", async (key) => {
    const f = fetcher(200);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(key)).resolves.toMatchObject({ ok: false, status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it("reads its config from the environment, with a kill switch", () => {
    expect(gmiAuthConfigFromEnv({})).toEqual({ apiBase: "https://api.gmi-serving.com/v1/agents", deployment: "dotbox" });
    expect(gmiAuthConfigFromEnv({ DOTBOX_GMI_AUTH_API: "http://127.0.0.1:9999/", DOTBOX_GMI_DEPLOYMENT: "other" }))
      .toEqual({ apiBase: "http://127.0.0.1:9999", deployment: "other" });
    expect(gmiAuthConfigFromEnv({ DOTBOX_GMI_AUTH: "0" })).toBeNull();
  });
});
