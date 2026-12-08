import {
  buildTeamMapEdges,
  orderedTeamMapSections,
  teamMapRooms,
  type TeamMapEdge,
  type TeamMapSection,
  type TeamMapSnapshot,
} from "../team-map.generated";
import type { Bot, Group } from "../types";

/** One entry of GET /api/team-computers (admin only): a cloud computer a team's Auto bots share. */
export interface TeamComputerInfo {
  id: string;
  name: string;
  section: string | null;
  state: string;
}

export interface Department {
  section: TeamMapSection<Bot>;
  rooms: Group[];
  computer: TeamComputerInfo | null;
}

export interface PhoneTeamMap {
  departments: Department[];
  edges: TeamMapEdge[];
  botCount: number;
  roomCount: number;
}

export const MIN_CARD_WIDTH = 148;
export const CARD_GAP = 10;
export const MAX_COLUMNS = 3;

export function buildPhoneTeamMap({
  bots,
  groups,
  sections = [],
  snapshot,
  computers = [],
}: {
  bots: Bot[];
  groups: Group[];
  sections?: readonly string[];
  snapshot: TeamMapSnapshot;
  computers?: readonly TeamComputerInfo[];
}): PhoneTeamMap {
  const rooms = teamMapRooms(groups, bots);
  const ordered = orderedTeamMapSections(bots, sections, groups.filter((group) => !group.dm));
  if (rooms.has("") && !ordered.some((section) => section.key === "")) ordered.unshift({ key: "", name: "General", chiefs: [], members: [] });
  const departments = ordered.map((section) => ({
    section,
    rooms: rooms.get(section.key) ?? [],
    computer: computers.find((computer) => computer.section === section.key) ?? null,
  }));
  return {
    departments,
    edges: buildTeamMapEdges(bots, snapshot),
    botCount: departments.reduce((sum, { section }) => sum + section.chiefs.length + section.members.length, 0),
    roomCount: departments.reduce((sum, { rooms: list }) => sum + list.length, 0),
  };
}

export interface DepartmentGrid {
  columns: number;
  cardWidth: number;
  rows: number;
  /** Centre of each column the first row uses, from the grid's left edge: where a reporting line drops in. */
  drops: number[];
}

/** Member cards in as many equal columns as fit `width`, never narrower than MIN_CARD_WIDTH and never more columns than
 * cards. Whole points, so a row never wraps from rounding. */
export function departmentGrid(memberCount: number, width: number): DepartmentGrid {
  const fit = Math.floor((width + CARD_GAP) / (MIN_CARD_WIDTH + CARD_GAP));
  const columns = Math.max(1, Math.min(MAX_COLUMNS, fit, Math.max(1, memberCount)));
  const cardWidth = Math.floor((width - CARD_GAP * (columns - 1)) / columns);
  const used = Math.min(columns, memberCount);
  return {
    columns,
    cardWidth,
    rows: Math.ceil(memberCount / columns),
    drops: Array.from({ length: used }, (_, column) => column * (cardWidth + CARD_GAP) + cardWidth / 2),
  };
}

/** The reporting lines from a Chief of Staff, centred above the grid, down to each column of members it leads. */
export function reportingLines(grid: DepartmentGrid, width: number, height: number): string {
  if (grid.drops.length === 0) return "";
  const middle = height / 2;
  const centre = width / 2;
  const left = Math.min(centre, grid.drops[0]!);
  const right = Math.max(centre, grid.drops[grid.drops.length - 1]!);
  const r = (value: number) => Math.round(value * 10) / 10;
  return [
    `M${r(centre)} 0V${r(middle)}`,
    left < right ? `M${r(left)} ${r(middle)}H${r(right)}` : "",
    ...grid.drops.map((x) => `M${r(x)} ${r(middle)}V${r(height)}`),
  ].join("");
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

export function teamMapSummary(map: PhoneTeamMap): string {
  return [
    count(map.botCount, "bot", "bots"),
    count(map.departments.length, "department", "departments"),
    map.roomCount ? count(map.roomCount, "group chat", "group chats") : "",
  ].filter(Boolean).join(" · ");
}

export function departmentSummary(department: Department): string {
  const { chiefs, members } = department.section;
  return [
    count(chiefs.length + members.length, "bot", "bots"),
    department.rooms.length ? count(department.rooms.length, "group chat", "group chats") : "",
  ].filter(Boolean).join(" · ");
}

export function roomLead(room: Group, bots: readonly Bot[]): Bot | undefined {
  const responder = room.defaultResponder;
  return responder.kind === "member" ? bots.find((bot) => bot.id === responder.botId && !bot.hidden) : undefined;
}
