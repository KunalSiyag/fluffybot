import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createGmiAuth, gmiAuthConfigFromEnv, gmiKeyHash, readKnownGmiKeys, rememberGmiKey, rememberKnownGmiKey } from "./gmi-auth.ts";

const KEY = "gmi_test_key_abcd1234";
const HERE = "https://ct-mine-web.caas.test";
const config = { apiBase: "https://gmi.test/v1/agents" };

const account = (endpoints: string[], status = 200) =>
  vi.fn(async () => new Response(JSON.stringify({ items: endpoints.map((endpoint_url) => ({ id: "t", task_status: "running", endpoint_url })) }), { status }));

describe("GMI key sign-in", () => {
  it("accepts a key whose GMI account runs a task at this server's address", async () => {
    const f = account(["https://6080-box.sandbox.test/", `${HERE}/`]);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(KEY, HERE)).resolves.toEqual({ ok: true });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://gmi.test/v1/agents/tasks?page_size=100");
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
  });

  it("refuses a valid GMI key from an account that runs some other FluffyBot, or none", async () => {
    const elsewhere = createGmiAuth({ config, fetcher: account(["https://ct-theirs-web.caas.test/"]) as unknown as typeof fetch });
    await expect(elsewhere.verify(KEY, HERE)).resolves.toMatchObject({ ok: false, status: 401 });
    const empty = createGmiAuth({ config, fetcher: account([]) as unknown as typeof fetch });
    await expect(empty.verify(KEY, HERE)).resolves.toMatchObject({ ok: false, status: 401 });
  });

  it("accepts the key this container was started with without asking GMI, even with no public address", async () => {
    const f = account([]);
    const auth = createGmiAuth({ config: { ...config, ownKeyHash: gmiKeyHash(KEY) }, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(KEY, null)).resolves.toEqual({ ok: true });
    await expect(auth.verify(KEY, HERE)).resolves.toEqual({ ok: true });
    expect(f).not.toHaveBeenCalled();
    await expect(auth.verify("another_key_entirely_1", null)).resolves.toMatchObject({ ok: false, status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it("lets a new key from the same account in after the first one was replaced", async () => {
    const auth = createGmiAuth({ config: { ...config, ownKeyHash: gmiKeyHash("the_old_key_0123456789") }, fetcher: account([HERE]) as unknown as typeof fetch });
    await expect(auth.verify(KEY, HERE)).resolves.toEqual({ ok: true });
  });

  it.each([401, 403, 404])("refuses keys GMI answers %i, and caches the refusal briefly", async (status) => {
    const f = account([HERE], status);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    expect(await auth.verify(KEY, HERE)).toMatchObject({ ok: false, status: 401 });
    expect(await auth.verify(KEY, HERE)).toMatchObject({ ok: false, status: 401 });
    expect(f).toHaveBeenCalledOnce();
  });

  it("caches a verified key per address, so silent re-connects do not hammer GMI", async () => {
    const f = account([HERE]);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await auth.verify(KEY, HERE);
    await auth.verify(KEY, HERE);
    expect(f).toHaveBeenCalledOnce();
    await expect(auth.verify(KEY, "https://ct-theirs-web.caas.test")).resolves.toMatchObject({ ok: false });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("reports GMI outages as 503 without caching them or blaming the key", async () => {
    let down = true;
    const f = vi.fn(async () => {
      if (down) throw new Error("connection reset");
      return new Response(JSON.stringify({ items: [{ endpoint_url: HERE }] }), { status: 200 });
    });
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(KEY, HERE)).resolves.toMatchObject({ ok: false, status: 503 });
    down = false;
    await expect(auth.verify(KEY, HERE)).resolves.toEqual({ ok: true });
    const busy = createGmiAuth({ config, fetcher: account([HERE], 500) as unknown as typeof fetch });
    await expect(busy.verify(KEY, HERE)).resolves.toMatchObject({ ok: false, status: 503 });
  });

  it.each(["short", "has whitespace in it", "", "x".repeat(300)])("rejects malformed key %j without calling GMI", async (key) => {
    const f = account([HERE]);
    const auth = createGmiAuth({ config, fetcher: f as unknown as typeof fetch });
    await expect(auth.verify(key, HERE)).resolves.toMatchObject({ ok: false, status: 401 });
    expect(f).not.toHaveBeenCalled();
  });

  it("reads its config from the environment, with a kill switch", () => {
    expect(gmiAuthConfigFromEnv({})).toEqual({ apiBase: "https://api.gmi-serving.com/v1/agents" });
    expect(gmiAuthConfigFromEnv({ FLUFFYBOT_GMI_AUTH_API: "http://127.0.0.1:9999/", FLUFFYBOT_GMI_KEY_SHA256: gmiKeyHash(KEY).toUpperCase() }))
      .toEqual({ apiBase: "http://127.0.0.1:9999", ownKeyHash: gmiKeyHash(KEY) });
    expect(gmiAuthConfigFromEnv({ FLUFFYBOT_GMI_KEY_SHA256: "not-a-hash" })).toEqual({ apiBase: "https://api.gmi-serving.com/v1/agents" });
    expect(gmiAuthConfigFromEnv({ FLUFFYBOT_GMI_AUTH: "0" })).toBeNull();
  });
});

describe("rememberGmiKey", () => {
  it("saves the first key privately and never replaces it", () => {
    const file = join(mkdtempSync(join(tmpdir(), "gmi-key-")), "fluffybot", "gmi-key");
    expect(rememberGmiKey(file, "first-key-123")).toBe(true);
    expect(rememberGmiKey(file, "second-key-456")).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("first-key-123\n");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("does nothing off a FluffyBot container or for a key that could never be one", () => {
    const file = join(mkdtempSync(join(tmpdir(), "gmi-key-")), "gmi-key");
    expect(rememberGmiKey(undefined, "first-key-123")).toBe(false);
    expect(rememberGmiKey(file, "short")).toBe(false);
    expect(rememberGmiKey(file, "has a space in it")).toBe(false);
  });
});

describe("the GMI keys a FluffyBot has seen", () => {
  it("keeps the newest few, once each, readable by the FluffyBot's user alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "gmi-known-"));
    const file = join(dir, "fluffybot", "gmi-known-keys");
    for (const key of ["key-number-1", "key-number-2", "key-number-1", "key-number-3", "key-number-4", "key-number-5", "key-number-6"]) rememberKnownGmiKey(file, key);
    rememberKnownGmiKey(file, "bad key with spaces");
    expect(readKnownGmiKeys(file)).toEqual(["key-number-6", "key-number-5", "key-number-4", "key-number-3", "key-number-1"]);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(dir, { recursive: true, force: true });
  });
});
