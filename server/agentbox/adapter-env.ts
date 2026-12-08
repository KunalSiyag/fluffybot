export const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export function optionalInt(env: NodeJS.ProcessEnv, name: string, min: number, max: number): number | undefined {
  const raw = env[name]?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

export function optionalBool(env: NodeJS.ProcessEnv, name: string): boolean | undefined {
  const raw = env[name]?.trim().toLowerCase();
  if (!raw) return undefined;
  if (["1", "true", "yes", "on"].includes(raw)) return true;
  if (["0", "false", "no", "off"].includes(raw)) return false;
  throw new Error(`${name} must be true or false`);
}

/** The shared secret the server sends as its Boat API key; problems are appended, the value is never echoed. */
export function adapterToken(env: NodeJS.ProcessEnv, problems: string[]): string {
  const token = env.FLUFFYBOT_ADAPTER_TOKEN?.trim() ?? "";
  if (!token) problems.push("FLUFFYBOT_ADAPTER_TOKEN is not set (the shared secret the server uses as its Boat API key)");
  else if (token.length < 16) problems.push("FLUFFYBOT_ADAPTER_TOKEN must be at least 16 characters");
  return token;
}
