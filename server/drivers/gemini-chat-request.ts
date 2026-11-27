// A Chat Completions request reshaped into what Gemini accepts, for Google's OpenAI-compatible endpoint and for relays
// (GMI, OpenRouter) that serve Gemini models through the same contract.
// Function parameters: https://ai.google.dev/api/generate-content#Resource:Schema (a subset of OpenAPI 3.0).
// Schema complexity limits: https://ai.google.dev/gemini-api/docs/function-calling#simplifying-complex-schemas
import { object } from "./openai-chat-protocol.ts";

type Json = Record<string, unknown>;

const GOOGLE_HOST = /(?:^|\.|-)(?:generativelanguage|aiplatform)\.googleapis\.com$/;

export function isGeminiTarget(apiUrl: string, model: string): boolean {
  let host = "";
  try { host = new URL(apiUrl).hostname.toLowerCase(); } catch {}
  return GOOGLE_HOST.test(host) || /^gemini-/i.test(model.split("/").at(-1) ?? "");
}

const TYPES = new Set(["string", "number", "integer", "boolean", "array", "object"]);
/** Gemini compiles a schema into a decoding grammar; anything deeper is left to the tool's description. */
const MAX_DEPTH = 12;
const STRING_FORMATS = new Set(["enum", "date-time"]);
const NUMBER_FORMATS = new Set(["float", "double"]);
const INTEGER_FORMATS = new Set(["int32", "int64"]);

interface Walk {
  root: Json;
  refs: Set<string>;
}

function pointer(root: Json, ref: string): Json | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let current: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    const node = object(current);
    if (!node || !Object.hasOwn(node, part)) return undefined;
    current = node[part];
  }
  return object(current);
}

function valueType(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function declaredTypes(node: Json): string[] {
  if (typeof node.type === "string") return [node.type];
  if (Array.isArray(node.type)) return node.type.filter((type): type is string => typeof type === "string");
  return [];
}

function inferredType(node: Json): string {
  const declared = declaredTypes(node).filter((type) => TYPES.has(type));
  if (declared.length) return declared[0]!;
  if (object(node.properties) || "additionalProperties" in node || Array.isArray(node.required)) return "object";
  if ("items" in node || "prefixItems" in node) return "array";
  const choices = Array.isArray(node.enum) ? node.enum : "const" in node ? [node.const] : [];
  const kinds = [...new Set(choices.filter((value) => value !== null).map(valueType))];
  return kinds.length === 1 && TYPES.has(kinds[0]!) ? kinds[0]! : "string";
}

function described(description: unknown, extra: string): string | undefined {
  const base = typeof description === "string" ? description.trim() : "";
  if (!extra) return base || undefined;
  return base ? `${base} ${extra}` : extra;
}

function folded(node: Json, walk: Walk): Json {
  if (!Array.isArray(node.allOf)) return node;
  const merged: Json = { ...node };
  delete merged.allOf;
  for (const raw of node.allOf) {
    const ref = object(raw)?.$ref;
    const branch = resolved(raw, walk);
    if (!branch) continue;
    if (typeof ref === "string") walk.refs.add(ref);
    let flat: Json;
    try { flat = folded(branch, walk); } finally { if (typeof ref === "string") walk.refs.delete(ref); }
    for (const [key, value] of Object.entries(flat)) {
      const fields = key === "properties" ? object(value) : undefined;
      if (fields) merged.properties = { ...object(merged.properties), ...fields };
      else if (key === "required" && Array.isArray(value)) merged.required = [...new Set([...(Array.isArray(merged.required) ? merged.required : []), ...value])];
      else if (!(key in merged)) merged[key] = value;
    }
  }
  return merged;
}

function resolved(value: unknown, walk: Walk): Json | undefined {
  const node = object(value);
  if (!node) return undefined;
  if (typeof node.$ref !== "string") return node;
  if (walk.refs.has(node.$ref)) return undefined;
  const target = pointer(walk.root, node.$ref);
  if (!target) return undefined;
  const { $ref: _ref, ...siblings } = node;
  return { ...target, ...siblings };
}

function alternatives(node: Json): unknown[] {
  return [...(Array.isArray(node.anyOf) ? node.anyOf : []), ...(Array.isArray(node.oneOf) ? node.oneOf : [])];
}

function isNullOnly(node: Json): boolean {
  const types = declaredTypes(node);
  return (types.length > 0 && types.every((type) => type === "null")) || ("const" in node && node.const === null)
    || (Array.isArray(node.enum) && node.enum.length > 0 && node.enum.every((value) => value === null));
}

function unresolved(value: unknown, walk: Walk): Json {
  const node = object(value) ?? {};
  const target = typeof node.$ref === "string" ? pointer(walk.root, node.$ref) : undefined;
  const type = target ? inferredType(target) : "string";
  const description = described(node.description, "") ?? described(target?.description, "");
  return { type, ...(type === "array" ? { items: { type: "string" } } : {}), ...(description ? { description } : {}) };
}

function convert(value: unknown, walk: Walk, depth: number): Json {
  const ref = object(value)?.$ref;
  const node = resolved(value, walk);
  if (!node) return unresolved(value, walk);
  if (typeof ref === "string") walk.refs.add(ref);
  try {
    return convertNode(folded(node, walk), walk, depth);
  } finally {
    if (typeof ref === "string") walk.refs.delete(ref);
  }
}

function convertNode(node: Json, walk: Walk, depth: number): Json {
  const branches = alternatives(node).filter((branch) => {
    const target = resolved(branch, walk);
    return object(branch) && !(target && isNullOnly(target));
  });
  const declared = declaredTypes(node).filter((type) => TYPES.has(type));
  if (branches.length || declared.length > 1) {
    const { anyOf: _anyOf, oneOf: _oneOf, type: _type, ...rest } = node;
    const options = branches.length
      ? branches.map((branch) => ({ ...rest, ...object(branch) }))
      : declared.map((type) => ({ ...rest, type }));
    if (options.length === 1) return convert(options[0], walk, depth);
    if (depth >= MAX_DEPTH) return { type: "string", ...(described(node.description, "") ? { description: described(node.description, "") } : {}) };
    // Vertex refuses anyOf beside any other field of the same schema.
    return { anyOf: options.map((option) => convert(option, walk, depth + 1)) };
  }

  const type = inferredType(node);
  const out: Json = { type };
  const notes: string[] = [];
  const choices = Array.isArray(node.enum) ? node.enum.filter((value) => value !== null) : "const" in node && node.const !== null ? [node.const] : undefined;
  if (choices?.length) {
    if (type === "string" && choices.every((choice) => typeof choice === "string")) out.enum = choices;
    else notes.push(`One of: ${choices.map((choice) => JSON.stringify(choice)).join(", ")}.`);
  }
  const format = typeof node.format === "string" ? node.format : "";
  const formats = type === "string" ? STRING_FORMATS : type === "number" ? NUMBER_FORMATS : type === "integer" ? INTEGER_FORMATS : undefined;
  if (format && formats?.has(format)) out.format = format;
  if (type === "number" || type === "integer") {
    for (const key of ["minimum", "maximum"] as const) if (typeof node[key] === "number") out[key] = node[key];
  }
  if (type === "string") {
    for (const key of ["minLength", "maxLength"] as const) if (Number.isSafeInteger(node[key])) out[key] = node[key];
  }
  if (type === "array") {
    const items = Array.isArray(node.prefixItems) ? node.prefixItems[0] : Array.isArray(node.items) ? node.items[0] : node.items;
    out.items = object(items) && depth < MAX_DEPTH ? convert(items, walk, depth + 1) : { type: "string" };
  }
  if (type === "object" && depth < MAX_DEPTH) {
    const properties: Json = {};
    for (const [name, child] of Object.entries(object(node.properties) ?? {})) {
      if (object(child)) properties[name] = convert(child, walk, depth + 1);
    }
    if (Object.keys(properties).length) {
      out.properties = properties;
      const required = Array.isArray(node.required) ? node.required.filter((name): name is string => typeof name === "string" && Object.hasOwn(properties, name)) : [];
      if (required.length) out.required = [...new Set(required)];
    }
  }
  const description = described(node.description, notes.join(" "));
  if (description) out.description = description;
  if ("default" in node && node.default !== null && node.default !== undefined) out.default = node.default;
  return out;
}

function withAlternativeFieldsOptional(root: Json, walk: Walk): Json {
  const { anyOf: _anyOf, oneOf: _oneOf, ...rest } = folded(root, walk);
  const offered = alternatives(root).map((branch) => folded(resolved(branch, walk) ?? {}, walk));
  const properties = Object.assign({}, ...offered.map((branch) => object(branch.properties) ?? {}), object(rest.properties) ?? {});
  return { ...rest, type: "object", properties };
}

/** A tool's parameters in Gemini's schema subset; undefined for a tool that takes none, which Gemini wants omitted. */
export function geminiParameters(schema: unknown): Json | undefined {
  const root = object(schema);
  if (!root || (root.type !== undefined && root.type !== "object")) return undefined;
  const walk: Walk = { root, refs: new Set() };
  const converted = convert(withAlternativeFieldsOptional(root, walk), walk, 0);
  return converted.properties ? converted : undefined;
}

function geminiTool(tool: unknown): unknown {
  const fn = object(object(tool)?.function);
  if (!fn) return tool;
  const { parameters, ...rest } = fn;
  const fitted = geminiParameters(parameters);
  return { ...object(tool), function: { ...rest, ...(fitted ? { parameters: fitted } : {}) } };
}

/** Tool schemas in the plain subset every Chat Completions provider reads, Gemini included. */
export function fittedTools(tools: readonly unknown[]): unknown[] {
  return tools.map(geminiTool);
}

/** Gemini keeps its reasoning in thought signatures, so reasoning text echoed for other providers is never sent. */
export function geminiChatRequest(body: Json): Json {
  const messages = Array.isArray(body.messages) ? body.messages.map((message) => {
    const entry = object(message);
    if (!entry || !("reasoning_content" in entry || "reasoning" in entry)) return message;
    const { reasoning_content: _content, reasoning: _reasoning, ...rest } = entry;
    return rest;
  }) : body.messages;
  return {
    ...body,
    messages,
    ...(Array.isArray(body.tools) ? { tools: fittedTools(body.tools) } : {}),
  };
}
