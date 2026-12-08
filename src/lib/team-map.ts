import { t } from "./i18n";

export {
  EMPTY_TEAM_MAP_SNAPSHOT,
  buildTeamMapEdges,
  buildTeamMapSections,
  orderedTeamMapSections,
  teamMapRooms,
  teamMapStatus,
  type TeamMapBot,
  type TeamMapEdge,
  type TeamMapRoom,
  type TeamMapSection,
  type TeamMapSnapshot,
  type TeamMapStatus,
} from "../../shared/team-map";

export function teamMapBotCount(count: number): string {
  return count === 1 ? t("canvas.botCountOne") : t("canvas.botCount", { count });
}
