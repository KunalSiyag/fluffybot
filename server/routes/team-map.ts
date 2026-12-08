import type { VisibleSet } from "../bot-visibility.ts";
import type { Coordinator } from "../coordinator.ts";
import { lastRowAt } from "../message-db.ts";
import type { Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface TeamMapRouteDeps {
  store: Pick<Store, "bots" | "groups">;
  coordinator: Pick<Coordinator, "liveEdges">;
}

/** The Team map: who talks with whom, and the handoffs queued or running between bots this caller can see. */
export function createTeamMapRoutes(deps: TeamMapRouteDeps) {
  const { store, coordinator } = deps;
  return ({ visible }: { visible: VisibleSet }): RouteHandler => async ({ res, path, method, json }) => {
    // Prompts and replies never leave their transcripts: this projection carries only ids, relationships, labels and timestamps.
    if (method === "GET" && path === "/api/team-map") {
      const mapped = new Set(store.bots.filter((bot) => !bot.hidden && visible.bot(bot.id)).map((bot) => bot.id));
      const collaborations = store.groups
        .filter(
          (group) =>
            group.dm === true &&
            group.memberIds.length === 2 &&
            group.memberIds.every((botId) => mapped.has(botId)),
        )
        .map((group) => ({
          groupId: group.id,
          botIds: [group.memberIds[0], group.memberIds[1]] as [string, string],
          lastAt: lastRowAt(group.threadId) ?? group.createdAt,
        }))
        .sort((a, b) => b.lastAt - a.lastAt);
      const handoffs = coordinator.liveEdges()
        .filter((edge) =>
          mapped.has(edge.sourceBotId)
          && mapped.has(edge.targetBotId)
          && (!edge.groupId || visible.group(edge.groupId)));
      const links = (state: "queued" | "running") =>
        handoffs.flatMap(({ state: edgeState, ...link }) => edgeState === state ? [link] : []);
      return json(res, 200, {
        collaborations,
        queued: links("queued"),
        running: links("running"),
      });
    }
    return PASS;
  };
}
