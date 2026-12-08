import { describe, expect, it } from "vitest";

import { InstaboxClient, InstaboxError } from "./client.ts";

function recording(answer: (url: URL, init: RequestInit) => Response) {
  const seen: Array<{ url: URL; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ url, init });
    return answer(url, init);
  }) as typeof fetch;
  return { seen, client: new InstaboxClient({ apiKey: "ibk_test-key", baseUrl: "http://instabox.test/", fetch: fetchImpl }) };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("instabox client", () => {
  it("sends the key as a bearer token and filters a list by repeated metadata terms", async () => {
    const { seen, client } = recording(() => json(200, { machines: [{ id: "m_1", name: "a", state: "running" }], nextCursor: "" }));
    const listed = await client.listMachines({ metadata: { fluffybot: "1", boat_id: "bx_x" }, limit: 5 });
    expect(listed).toEqual({ machines: [{ id: "m_1", name: "a", state: "running" }], nextCursor: null });
    const [{ url, init }] = seen;
    expect(url.pathname).toBe("/v1/machines");
    expect(url.searchParams.getAll("metadata")).toEqual(["fluffybot:1", "boat_id:bx_x"]);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer ibk_test-key");
  });

  it("gives every mutation an idempotency key and a delete its confirmation", async () => {
    const { seen, client } = recording(() => json(202, { id: "op_1", machineId: "m_1", type: "delete", state: "queued" }));
    await client.lifecycle("m_1", "suspend");
    await client.deleteMachine("m_1");
    const [suspend, remove] = seen.map(({ init }) => new Headers(init.headers));
    expect(suspend.get("idempotency-key")).toMatch(/^fluffybot-/);
    expect(remove.get("idempotency-key")).toMatch(/^fluffybot-/);
    expect(remove.get("x-confirm-delete")).toBe("m_1");
  });

  it("caps an exec at instabox's 600 s", async () => {
    const { seen, client } = recording(() => json(200, { exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }));
    await client.exec("m_1", { cmd: "true", timeoutSeconds: 3600 });
    expect(JSON.parse(String(seen[0].init.body))).toEqual({ cmd: "true", timeoutSeconds: 600 });
  });

  it("reads instabox's error envelope, and calls an unreachable API retryable", async () => {
    const { client } = recording(() => json(409, { error: { code: "machine_cooldown", message: "wait", retryable: true, requestId: "r" } }));
    await expect(client.lifecycle("m_1", "resume")).rejects.toMatchObject({ status: 409, code: "machine_cooldown", message: "wait", retryable: true });
    const down = new InstaboxClient({ apiKey: "k", fetch: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    const failure = await down.getMachine("m_1").catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InstaboxError);
    expect(failure).toMatchObject({ status: 0, retryable: true });
  });

  it("refuses a file larger than asked for before reading it", async () => {
    const { client } = recording(() => new Response(new Uint8Array(10), { status: 200, headers: { "content-length": "10" } }));
    await expect(client.readFile("m_1", "/tmp/x", { maxBytes: 4 })).rejects.toMatchObject({ status: 413 });
  });
});
