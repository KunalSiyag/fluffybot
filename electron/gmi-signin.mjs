// Dotbox on GMI: the GMI API key is both the locator (the agents API always knows the deployment's current
// endpoint, which rotates on every redeploy) and the credential (the server redeems it for a pairing code).

export const GMI_API_BASE = "https://api.gmi-serving.com/v1/agents";
export const GMI_DEPLOYMENT = "dotbox";

export const GMI_KEY_PATTERN = /^[\x21-\x7e]{8,256}$/;

const timedOut = (timeoutMs) => AbortSignal.timeout(timeoutMs);

/** The current public origin of the deployment's running task, or a thrown reason the person can act on. */
export async function discoverDotboxEndpoint(key, { apiBase = GMI_API_BASE, deployment = GMI_DEPLOYMENT, fetcher = globalThis.fetch, timeoutMs = 8_000 } = {}) {
  let response;
  try {
    response = await fetcher(`${apiBase}/deployments/${encodeURIComponent(deployment)}/tasks`, {
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
      signal: timedOut(timeoutMs),
    });
  } catch {
    throw new Error("GMI could not be reached; check your connection and try again");
  }
  if (response.status === 401 || response.status === 403) throw new Error("GMI refused that key; copy it again from the GMI console");
  if (!response.ok) throw new Error(`GMI could not list the deployment's tasks (${response.status}); try again in a moment`);
  const body = await response.json().catch(() => null);
  const tasks = Array.isArray(body?.items) ? body.items : [];
  const running = tasks.find((task) => task && task.task_status === "running" && typeof task.endpoint_url === "string" && task.endpoint_url.startsWith("https://"));
  if (!running) throw new Error("the Dotbox server is not running right now; try again in a minute");
  return new URL(running.endpoint_url).origin;
}

/** A one-time pairing link at the deployment's current endpoint, ready for the app's existing connect flow. */
export async function gmiPairingLink(key, deps = {}) {
  const fetcher = deps.fetcher ?? globalThis.fetch;
  const origin = await discoverDotboxEndpoint(key, deps);
  let response;
  try {
    response = await fetcher(`${origin}/api/auth/gmi`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key }),
      signal: timedOut(deps.timeoutMs ?? 8_000),
    });
  } catch {
    throw new Error("the Dotbox server could not be reached; try again in a moment");
  }
  if (!response.ok) {
    let message = `sign-in failed (${response.status})`;
    try { message = (await response.json())?.error ?? message; } catch {}
    throw new Error(message);
  }
  const body = await response.json().catch(() => null);
  if (typeof body?.code !== "string" || !body.code) throw new Error("the Dotbox server did not issue a sign-in code");
  return `${origin}/pair#code=${encodeURIComponent(body.code)}`;
}
