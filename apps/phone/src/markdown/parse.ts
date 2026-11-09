export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong"; children: Inline[] }
  | { type: "em"; children: Inline[] }
  | { type: "del"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] };

export interface ListItem { children: Block[]; checked?: boolean }

export type Block =
  | { type: "paragraph"; inline: Inline[] }
  | { type: "heading"; level: number; inline: Inline[] }
  | { type: "code"; lang: string; text: string; open: boolean }
  | { type: "quote"; children: Block[] }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "table"; header: Inline[][]; rows: Inline[][][] }
  | { type: "rule" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const BULLET = /^( *)([-*+])\s+(.*)$/;
const ORDERED = /^( *)(\d{1,9})[.)]\s+(.*)$/;
const TABLE_DIVIDER = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function isBlank(line: string): boolean {
  return line.trim() === "";
}

function listMarker(line: string): { indent: number; ordered: boolean; start: number; rest: string } | null {
  const bullet = line.match(BULLET);
  if (bullet && !RULE.test(line)) return { indent: bullet[1]!.length, ordered: false, start: 1, rest: bullet[3]! };
  const ordered = line.match(ORDERED);
  if (ordered) return { indent: ordered[1]!.length, ordered: true, start: Number(ordered[2]), rest: ordered[3]! };
  return null;
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function startsBlock(line: string, next: string | undefined): boolean {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || listMarker(line) !== null
    || (line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next));
}

export function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (isBlank(line)) {
      index += 1;
      continue;
    }
    const fence = line.match(FENCE);
    if (fence) {
      const marker = fence[1]!;
      const body: string[] = [];
      index += 1;
      let open = true;
      while (index < lines.length) {
        const current = lines[index]!;
        if (current.trim().startsWith(marker[0]!.repeat(marker.length)) && current.trim().replace(/[`~]/g, "") === "") {
          open = false;
          index += 1;
          break;
        }
        body.push(current);
        index += 1;
      }
      blocks.push({ type: "code", lang: fence[2] ?? "", text: body.join("\n"), open });
      continue;
    }
    const heading = line.match(HEADING);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1]!.length, inline: parseInline(heading[2] ?? "") });
      index += 1;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: "rule" });
      index += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (index < lines.length && !isBlank(lines[index]!) && QUOTE.test(lines[index]!)) {
        body.push(lines[index]!.match(QUOTE)![1]!);
        index += 1;
      }
      blocks.push({ type: "quote", children: parseBlocks(body.join("\n")) });
      continue;
    }
    const marker = listMarker(line);
    if (marker) {
      const items: ListItem[] = [];
      const baseIndent = marker.indent;
      while (index < lines.length) {
        const current = lines[index]!;
        const item = listMarker(current);
        if (!item || item.indent !== baseIndent || item.ordered !== marker.ordered) break;
        const body = [item.rest];
        index += 1;
        while (index < lines.length) {
          const next = lines[index]!;
          if (isBlank(next)) {
            const following = lines[index + 1];
            if (following !== undefined && (following.match(/^ */)![0].length > baseIndent) && !isBlank(following)) {
              body.push("");
              index += 1;
              continue;
            }
            break;
          }
          const nested = listMarker(next);
          if (nested && nested.indent <= baseIndent) break;
          if (!nested && next.match(/^ */)![0].length <= baseIndent && startsBlock(next, lines[index + 1])) break;
          body.push(next.slice(Math.min(next.match(/^ */)![0].length, baseIndent + 2)));
          index += 1;
        }
        let text = body.join("\n");
        let checked: boolean | undefined;
        const task = text.match(/^\[([ xX])\]\s+/);
        if (task) {
          checked = task[1] !== " ";
          text = text.slice(task[0].length);
        }
        items.push({ children: parseBlocks(text), ...(checked === undefined ? {} : { checked }) });
        while (index < lines.length && isBlank(lines[index]!) && listMarker(lines[index + 1] ?? "")?.indent === baseIndent) index += 1;
      }
      blocks.push({ type: "list", ordered: marker.ordered, start: marker.start, items });
      continue;
    }
    const next = lines[index + 1];
    if (line.includes("|") && next !== undefined && TABLE_DIVIDER.test(next)) {
      const header = splitRow(line).map(parseInline);
      const rows: Inline[][][] = [];
      index += 2;
      while (index < lines.length && !isBlank(lines[index]!) && lines[index]!.includes("|")) {
        rows.push(splitRow(lines[index]!).map(parseInline));
        index += 1;
      }
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const body = [line];
    index += 1;
    while (index < lines.length && !isBlank(lines[index]!) && !startsBlock(lines[index]!, lines[index + 1])) {
      body.push(lines[index]!);
      index += 1;
    }
    blocks.push({ type: "paragraph", inline: parseInline(body.join("\n")) });
  }
  return blocks;
}

interface Rule {
  pattern: RegExp;
  build: (match: RegExpExecArray) => { node: Inline; prefix?: string };
}

const RULES: Rule[] = [
  { pattern: /`([^`\n]+)`/, build: (m) => ({ node: { type: "code", text: m[1]! } }) },
  {
    pattern: /\[([^\]\n]+)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/,
    build: (m) => ({ node: { type: "link", href: m[2]!, children: parseInline(m[1]!) } }),
  },
  { pattern: /\*\*([^\n]+?)\*\*/, build: (m) => ({ node: { type: "strong", children: parseInline(m[1]!) } }) },
  { pattern: /__([^\n]+?)__/, build: (m) => ({ node: { type: "strong", children: parseInline(m[1]!) } }) },
  { pattern: /~~([^\n]+?)~~/, build: (m) => ({ node: { type: "del", children: parseInline(m[1]!) } }) },
  { pattern: /\*([^*\s](?:[^*\n]*[^*\s])?)\*/, build: (m) => ({ node: { type: "em", children: parseInline(m[1]!) } }) },
  {
    pattern: /(^|[^A-Za-z0-9_])_([^_\s](?:[^_\n]*[^_\s])?)_(?![A-Za-z0-9_])/,
    build: (m) => ({ prefix: m[1], node: { type: "em", children: parseInline(m[2]!) } }),
  },
  {
    pattern: /https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"]/,
    build: (m) => ({ node: { type: "link", href: m[0], children: [{ type: "text", text: m[0] }] } }),
  },
];

export function parseInline(source: string): Inline[] {
  const out: Inline[] = [];
  let rest = source;
  while (rest.length > 0) {
    let best: { index: number; match: RegExpExecArray; rule: Rule } | null = null;
    for (const rule of RULES) {
      const match = rule.pattern.exec(rest);
      if (match && (best === null || match.index < best.index)) best = { index: match.index, match, rule };
    }
    if (!best) {
      out.push({ type: "text", text: rest });
      break;
    }
    const built = best.rule.build(best.match);
    const before = rest.slice(0, best.index) + (built.prefix ?? "");
    if (before) out.push({ type: "text", text: before });
    out.push(built.node);
    rest = rest.slice(best.index + best.match[0].length);
  }
  return out;
}

export interface AttachedRef { kind: "image" | "file"; path: string; name: string }

const ATTACHED = /^<attached-(image|file) path="([^"]*)"(?: name="([^"]*)")?\s*\/>$/;

function unescapeAttribute(value: string): string {
  return value.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function splitAttachedTags(text: string): { text: string; attached: AttachedRef[] } {
  const attached: AttachedRef[] = [];
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const match = line.trim().match(ATTACHED);
    if (match) {
      const path = unescapeAttribute(match[2]!);
      attached.push({ kind: match[1] as "image" | "file", path, name: unescapeAttribute(match[3] ?? path.split("/").pop() ?? "file") });
    } else {
      kept.push(line);
    }
  }
  return { text: kept.join("\n").trim(), attached };
}
