import type { Bot, Group } from "../types";

/** GET /api/team-map: ids, relationships and timestamps only, never prompts or replies. */
export interface TeamMapSnapshot {
  collaborations: Array<{ groupId: string; botIds: [string, string]; lastAt: number }>;
  queued: Array<{ sourceBotId: string; targetBotId: string; reason?: string; threadId?: string; groupId?: string }>;
  running: Array<{ sourceBotId: string; targetBotId: string; threadId: string; groupId?: string }>;
}

/** One entry of GET /api/team-computers (admin only): a cloud computer a team's Auto bots share. */
export interface TeamComputerInfo {
  id: string;
  name: string;
  section: string | null;
  state: string;
}

export const EMPTY_TEAM_MAP: TeamMapSnapshot = { collaborations: [], queued: [], running: [] };

export type MapNode =
  | { id: string; kind: "bot"; bot: Bot }
  | { id: string; kind: "group"; group: Group; members: Bot[] }
  | { id: string; kind: "computer"; computer: TeamComputerInfo };

export type MapEdgeKind = "lead" | "member" | "handoff" | "queued" | "mention" | "direct" | "together" | "computer";

export interface MapEdge {
  key: string;
  kind: MapEdgeKind;
  source: string;
  target: string;
  directed: boolean;
  groupId?: string;
  threadId?: string;
}

export interface BotMapGraph {
  nodes: MapNode[];
  edges: MapEdge[];
  layoutEdges: MapEdge[];
}

export const botNodeId = (botId: string) => `bot:${botId}`;
export const groupNodeId = (groupId: string) => `group:${groupId}`;
export const computerNodeId = (computerId: string) => `computer:${computerId}`;

const BOT_PAIR_RANK: Record<MapEdgeKind, number> = { handoff: 0, queued: 1, mention: 2, direct: 3, together: 4, lead: 9, member: 9, computer: 9 };

const OPENING_MENTION_BOUNDARY = /[\s(*_~[{<'"‘“〈《「『【（]/u;
const NAME_CONTINUATION = /^[\p{L}\p{N}\p{M}_]/u;

export function mentionedNames(text: string, names: readonly string[]): string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  const taken = new Set<number>();
  for (const name of [...names].sort((a, b) => b.length - a.length)) {
    const needle = `@${name.toLowerCase()}`;
    if (needle.length < 2) continue;
    for (let at = lower.indexOf(needle); at >= 0; at = lower.indexOf(needle, at + 1)) {
      const before = at === 0 ? undefined : text[at - 1];
      const after = text[at + needle.length];
      if (taken.has(at) || (before !== undefined && !OPENING_MENTION_BOUNDARY.test(before)) || (after !== undefined && NAME_CONTINUATION.test(after))) continue;
      taken.add(at);
      if (!found.includes(name)) found.push(name);
    }
  }
  return found;
}

export function sharesTeamComputer(bot: Bot & { cloudBackend?: string }, computer: TeamComputerInfo): boolean {
  if (bot.computer !== undefined || bot.cloudBackend === "vps" || computer.section === null) return false;
  return computer.section === (bot.section?.trim() || "");
}

export function buildBotMap({
  bots,
  groups,
  snapshot = EMPTY_TEAM_MAP,
  computers = [],
}: {
  bots: Bot[];
  groups: Group[];
  snapshot?: TeamMapSnapshot;
  computers?: TeamComputerInfo[];
}): BotMapGraph {
  const visible = bots.filter((bot) => !bot.hidden);
  const byId = new Map(visible.map((bot) => [bot.id, bot]));
  const nodes: MapNode[] = visible.map((bot) => ({ id: botNodeId(bot.id), kind: "bot", bot }));
  const edges = new Map<string, MapEdge>();
  const pairs = new Map<string, MapEdge>();
  const standing = new Map<string, MapEdge>();

  const linkBots = (kind: MapEdgeKind, from: string, to: string, extra: Partial<MapEdge> = {}) => {
    if (from === to || !byId.has(from) || !byId.has(to)) return;
    const key = [from, to].sort().join("~");
    const directed = kind === "handoff" || kind === "queued" || kind === "mention";
    const edge: MapEdge = { key: `pair:${key}`, kind, source: botNodeId(from), target: botNodeId(to), directed, ...extra };
    const existing = pairs.get(key);
    if (!existing || BOT_PAIR_RANK[existing.kind] > BOT_PAIR_RANK[kind]) pairs.set(key, edge);
    const kept = standing.get(key);
    if (!directed && (!kept || BOT_PAIR_RANK[kept.kind] > BOT_PAIR_RANK[kind])) standing.set(key, edge);
  };

  for (const group of groups) {
    const members = group.memberIds.map((id) => byId.get(id)).filter((bot): bot is Bot => Boolean(bot));
    if (members.length === 0) continue;
    if (group.dm) {
      if (members.length === 2) linkBots("direct", members[0]!.id, members[1]!.id, { groupId: group.id });
    } else {
      const lead = group.defaultResponder.kind === "member" ? group.defaultResponder.botId : null;
      nodes.push({ id: groupNodeId(group.id), kind: "group", group, members });
      for (const bot of members) {
        const kind: MapEdgeKind = bot.id === lead ? "lead" : "member";
        const key = `member:${group.id}:${bot.id}`;
        edges.set(key, { key, kind, source: botNodeId(bot.id), target: groupNodeId(group.id), directed: false, groupId: group.id });
      }
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) linkBots("together", members[i]!.id, members[j]!.id, { groupId: group.id });
      }
    }
    const names = members.map((bot) => bot.name);
    for (const message of group.messages ?? []) {
      const speaker = message.role === "bot" ? message.from?.botId : undefined;
      if (!speaker || !message.text) continue;
      for (const name of mentionedNames(message.text, names)) {
        const target = members.find((bot) => bot.name === name);
        if (target) linkBots("mention", speaker, target.id, { groupId: group.id });
      }
    }
  }

  for (const collaboration of snapshot.collaborations) {
    linkBots("direct", collaboration.botIds[0], collaboration.botIds[1], { groupId: collaboration.groupId });
  }
  for (const handoff of snapshot.queued) {
    linkBots("queued", handoff.sourceBotId, handoff.targetBotId, { ...(handoff.groupId ? { groupId: handoff.groupId } : {}), ...(handoff.threadId ? { threadId: handoff.threadId } : {}) });
  }
  for (const handoff of snapshot.running) {
    linkBots("handoff", handoff.sourceBotId, handoff.targetBotId, { threadId: handoff.threadId, ...(handoff.groupId ? { groupId: handoff.groupId } : {}) });
  }

  for (const computer of computers) {
    const users = visible.filter((bot) => sharesTeamComputer(bot, computer));
    if (users.length === 0) continue;
    nodes.push({ id: computerNodeId(computer.id), kind: "computer", computer });
    for (const bot of users) {
      const key = `computer:${computer.id}:${bot.id}`;
      edges.set(key, { key, kind: "computer", source: botNodeId(bot.id), target: computerNodeId(computer.id), directed: false });
    }
  }

  return { nodes, edges: [...edges.values(), ...pairs.values()], layoutEdges: [...edges.values(), ...standing.values()] };
}

export function layoutKey(graph: BotMapGraph): string {
  return `${graph.nodes.map((node) => node.id).join(",")}|${graph.layoutEdges.map((edge) => `${edge.key}:${edge.kind}`).join(",")}`;
}

export function linkCounts(graph: BotMapGraph): Map<string, number> {
  const counts = new Map<string, number>();
  for (const edge of graph.edges) {
    if (edge.kind === "together") continue;
    counts.set(edge.source, (counts.get(edge.source) ?? 0) + 1);
    counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1);
  }
  return counts;
}

export function nodeRadius(links: number): number {
  return Math.min(13, 4.5 + 1.7 * Math.sqrt(links));
}

export function neighbourhood(graph: BotMapGraph, id: string): Set<string> {
  const near = new Set([id]);
  for (const edge of graph.edges) {
    if (edge.source === id) near.add(edge.target);
    else if (edge.target === id) near.add(edge.source);
  }
  return near;
}

const LINK_WEIGHT: Partial<Record<MapEdgeKind, number>> = { lead: 1.1, member: 1, direct: 0.8, computer: 0.6, together: 0.15 };

export function simulationInput(graph: BotMapGraph, links: ReadonlyMap<string, number>) {
  return {
    nodes: graph.nodes.map((node) => ({ id: node.id, radius: nodeRadius(links.get(node.id) ?? 0) })),
    links: graph.layoutEdges.map((edge) => ({ source: edge.source, target: edge.target, weight: LINK_WEIGHT[edge.kind] ?? 0.5 })),
  };
}
