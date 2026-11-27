import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "../atomic.ts";
import { DATA_DIR } from "../config.ts";
import type { ModelCatalog } from "../contracts.ts";
import { toolCountLimitFromError } from "../tool-count-limit.ts";
import type { ChatToolDefinition } from "./chat-mcp-tools.ts";
import { engineFailureKind, refusedSchemaTool } from "./engine-errors.ts";
import { fittedTools } from "./gemini-chat-request.ts";
import { object } from "./openai-chat-protocol.ts";

type Json = Record<string, unknown>;

/** OpenAI's "The model `x` does not exist or you do not have access to it", OpenRouter's "x is not a valid model ID",
 * Google's "models/x is not found for API version v1beta", Groq's "The model `x` has been decommissioned", and
 * "deprecated", "retired" or "no longer available/supported" in any provider's words. */
const RETIRED_MODEL = /\bmodels?\b[^\n]{0,80}?\b(?:not found|does not exist|decommissioned|deprecated|retired|no longer (?:available|supported|served)|is not (?:a )?valid|not supported|unknown|unavailable)\b|\b(?:unknown|invalid|unsupported) model\b|\bnot a valid model id\b|\bmodel_not_found\b/i;

export function retiredModel(status: number, body: string): boolean {
  return (status === 400 || status === 404 || status === 410 || status === 422) && RETIRED_MODEL.test(body);
}

const vendorOf = (id: string) => (id.includes("/") ? id.split("/")[0]!.toLowerCase() : "");
const wordsOf = (id: string) => (id.split("/").at(-1) ?? id).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

export function closestModel(failed: string, catalog: ModelCatalog): string | undefined {
  const words = wordsOf(failed);
  const family = words[0];
  const options = catalog.options.filter((option) => option.id !== failed && !option.orgBlocked);
  let best: { id: string; score: number; sameFamily: boolean } | undefined;
  for (const [index, option] of options.entries()) {
    const theirs = wordsOf(option.id);
    const sameFamily = family !== undefined && theirs[0] === family;
    const shared = theirs.filter((word) => words.includes(word)).length;
    const score = (sameFamily ? 1_000 : 0) + (vendorOf(option.id) === vendorOf(failed) ? 100 : 0) + shared * 10
      + (option.id === catalog.default ? 5 : 0) - index / 10_000;
    if (!best || score > best.score) best = { id: option.id, score, sameFamily };
  }
  if (best?.sameFamily) return best.id;
  return options.some((option) => option.id === catalog.default) ? catalog.default : best?.id;
}

export interface ToolCut {
  left: ChatToolDefinition[];
  dropped: string[];
  limit?: number;
}

export function refusedTools(body: string, tools: readonly ChatToolDefinition[], keep: (name: string) => boolean = () => false): ToolCut | null {
  const kind = engineFailureKind(body);
  if (kind === "tool_count") {
    const limit = toolCountLimitFromError(body);
    if (limit === undefined || tools.length <= limit) return null;
    const kept = tools.filter((tool) => keep(tool.function.name)).slice(0, limit);
    const rest = tools.filter((tool) => !kept.includes(tool)).slice(0, limit - kept.length);
    const left = tools.filter((tool) => kept.includes(tool) || rest.includes(tool));
    return { left, dropped: tools.filter((tool) => !left.includes(tool)).map((tool) => tool.function.name), limit };
  }
  if (kind !== "tool_schema") return null;
  const named = refusedSchemaTool(body);
  if (!named) return null;
  const target = "name" in named ? tools.find((tool) => tool.function.name === named.name) : tools[named.index];
  if (!target) return null;
  return { left: tools.filter((tool) => tool !== target), dropped: [target.function.name] };
}

const OPTIONAL_FIELDS = ["stream_options", "reasoning_effort", "reasoning", "temperature", "top_p", "top_k", "frequency_penalty",
  "presence_penalty", "parallel_tool_calls", "tool_choice", "provider", "seed", "logit_bias", "service_tier", "store", "metadata"];

/** The request with only what a Chat Completions endpoint must accept: no optional knobs, tool schemas in the plain subset
 * every provider reads, and no provider data echoed on messages. `keepSignatures` keeps the tool-call data Gemini 3 and
 * later refuse the next step without. */
export function safeChatRequest(body: Json, keepSignatures: boolean): Json {
  const safe: Json = { ...body };
  for (const field of OPTIONAL_FIELDS) delete safe[field];
  if (Array.isArray(body.tools)) safe.tools = fittedTools(body.tools);
  if (Array.isArray(body.messages)) {
    safe.messages = body.messages.map((message) => {
      const entry = object(message);
      if (!entry) return message;
      const { reasoning_content: _content, reasoning: _reasoning, reasoning_details: _details, ...rest } = entry;
      if (!keepSignatures && Array.isArray(rest.tool_calls)) {
        rest.tool_calls = rest.tool_calls.map((call) => {
          const { extra_content: _extra, ...plain } = object(call) ?? {};
          return plain;
        });
      }
      return rest;
    });
  }
  return safe;
}

const QUIRK_MS = 14 * 24 * 60 * 60_000;
const MAX_QUIRKS = 200;

/** Provider and model pairs that refused a full request and took the safe one, until each expires. Keys are hashes, so the
 * file holds no endpoint address. */
export function createRequestQuirks(file: string, now: () => number = Date.now) {
  let quirks: Map<string, number> | undefined;
  const keyOf = (apiUrl: string, model: string) => {
    let endpoint = apiUrl;
    try { const url = new URL(apiUrl); endpoint = `${url.origin}${url.pathname.replace(/\/+$/, "")}`; } catch {}
    return createHash("sha256").update(`${endpoint}\u0000${model}`).digest("base64url").slice(0, 22);
  };
  const loaded = (): Map<string, number> => {
    if (quirks) return quirks;
    quirks = new Map();
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
      for (const [key, until] of Object.entries(saved)) if (typeof until === "number" && until > now()) quirks.set(key, until);
    } catch {}
    return quirks;
  };
  const save = () => {
    try { writeFileAtomic(file, JSON.stringify(Object.fromEntries(loaded())), { mode: 0o600 }); }
    catch (error) { console.warn(`request quirks: could not save: ${error instanceof Error ? error.message : String(error)}`); }
  };
  return {
    has(apiUrl: string, model: string): boolean {
      const key = keyOf(apiUrl, model);
      const until = loaded().get(key);
      if (until === undefined) return false;
      if (until > now()) return true;
      loaded().delete(key);
      save();
      return false;
    },
    remember(apiUrl: string, model: string): void {
      const map = loaded();
      const key = keyOf(apiUrl, model);
      map.delete(key);
      map.set(key, now() + QUIRK_MS);
      while (map.size > MAX_QUIRKS) map.delete(map.keys().next().value!);
      save();
    },
  };
}

export type RequestQuirks = ReturnType<typeof createRequestQuirks>;

let shared: RequestQuirks | undefined;
export function requestQuirks(): RequestQuirks {
  shared ??= createRequestQuirks(join(DATA_DIR, "request-quirks.json"));
  return shared;
}
