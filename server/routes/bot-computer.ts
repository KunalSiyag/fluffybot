import { CLOUD_COMPUTER_BUSY_ERROR } from "../../shared/computer-contention.ts";
import * as boat from "../boat.ts";
import { cloudJoinUrl } from "../cloud-relay.ts";
import type { createComputerPreviews } from "../computer-previews.ts";
import type { createCloudComputerPower } from "../host/cloud-computer-power.ts";
import { requestOrigin } from "../request-auth.ts";
import type { BotRecord, Store } from "../store.ts";
import { teamComputerOwner, type TeamComputerRecord } from "../team-computers.ts";
import * as vps from "../vps-computer.ts";
import { vpsConfigForBot } from "../vps-hosts.ts";
import type { ComputerRouteDeps } from "./computers.ts";
import type { RemoteComputerProvider } from "./config.ts";
import { desktopViewerUrl, type createDesktopViewer } from "./desktop-viewer.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BotComputerRouteDeps extends Pick<ComputerRouteDeps,
  | "cfg" | "computerControl" | "controlLeaseIdSchema" | "boatLifecycleBusyBots" | "computerProviderConfigTransitions" | "providerTransitionMessage"
  | "botHasActiveTurn" | "botComputerControlKey" | "botComputerControlSnapshot" | "computerPreviewBot" | "computerPreviewSurface"
  | "claimTeamComputerLifecycle" | "claimBotComputerLifecycle"> {
  store: Pick<Store, "bot">;
  inheritedTeamComputer(bot: BotRecord): TeamComputerRecord | undefined;
  cloudComputerPower: Pick<ReturnType<typeof createCloudComputerPower>, "renew" | "used">;
  desktopViewer: Pick<ReturnType<typeof createDesktopViewer>, "closeForOwner">;
  computerPreviews: Pick<ReturnType<typeof createComputerPreviews>, "capture">;
  vpsJoinRequests: Pick<Map<string, Promise<void>>, "get" | "set" | "delete">;
  activeVpsThreads: Pick<Map<string, Set<string>>, "has">;
}

/** A bot's cloud or VPS computer as the person sees it: status, take and release, the viewer, and its lifecycle actions. */
export function createBotComputerRoutes(deps: BotComputerRouteDeps): RouteHandler {
  const {
    cfg, store, computerControl, controlLeaseIdSchema, boatLifecycleBusyBots, computerProviderConfigTransitions, providerTransitionMessage,
    botHasActiveTurn, botComputerControlKey, botComputerControlSnapshot, computerPreviewBot, computerPreviewSurface, claimTeamComputerLifecycle,
    claimBotComputerLifecycle, inheritedTeamComputer, cloudComputerPower, desktopViewer, computerPreviews, vpsJoinRequests, activeVpsThreads,
  } = deps;
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    let m: RegExpMatchArray | null = null;
    m = path.match(/^\/api\/bots\/([\w-]+)\/computer$/);
    if (m && method === "GET") {
      const bot = computerPreviewBot(m[1], url);
      if (!bot) return json(res, 404, { error: "no such bot" });
      const surface = url.searchParams.has("threadId") ? await computerPreviewSurface(bot, bot.threadId) : "cloud";
      if (surface !== "cloud") return json(res, 200, { surface, configured: false, backend: bot.cloudBackend === "vps" ? "vps" : "box" });
      const teamComputer = inheritedTeamComputer(bot);
      if (teamComputer) return json(res, 200, { surface, backend: "box", teamComputer: { id: teamComputer.id, name: teamComputer.name }, ...(await boat.boatStatus(cfg, teamComputerOwner(teamComputer.id))) });
      return bot.cloudBackend === "vps"
        ? json(res, 200, { surface, backend: "vps", ...(await vps.vpsComputerStatus(vpsConfigForBot(cfg, bot), bot.id)) })
        : json(res, 200, { surface, backend: "box", ...(await boat.boatStatus(cfg, bot.id)) });
    }
    // The person's take and release; the bot has no verb here, only a sign-in request its card settles.
    m = path.match(/^\/api\/bots\/([\w-]+)\/computer\/control$/);
    if (m) {
      const bot = store.bot(m[1]);
      if (!bot) return json(res, 404, { error: "no such bot" });
      if (method === "GET") return json(res, 200, botComputerControlSnapshot(bot.id));
      if (method === "POST") {
        if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
          return json(res, 415, { error: "content-type must be application/json" });
        }
        const body = await readBody(req);
        const action = String(body.action ?? "");
        const currentBot = store.bot(bot.id);
        if (!currentBot) return json(res, 404, { error: "no such bot" });
        const controlKey = botComputerControlKey(currentBot);
        const leaseResult =
          body.controlLeaseId === undefined
            ? null
            : controlLeaseIdSchema.safeParse(body.controlLeaseId);
        if (leaseResult && !leaseResult.success) {
          return json(res, 400, { error: "controlLeaseId is invalid" });
        }
        const controlLeaseId = leaseResult?.data;
        if (action === "release") cloudComputerPower.renew(controlKey);
        if (action === "take" && (boatLifecycleBusyBots.has(bot.id) || boatLifecycleBusyBots.has(controlKey))) {
          return json(res, 409, { error: "this bot's cloud computer is being changed — wait before taking control" });
        }
        if (action === "take" && controlLeaseId) {
          const result = computerControl.acquireLease(controlKey, controlLeaseId);
          return json(res, 200, {
            ...result.snapshot,
            owned: result.owned,
            acquired: result.acquired,
          });
        }
        if (action === "release" && controlLeaseId) {
          const result = computerControl.releaseLease(controlKey, controlLeaseId);
          return json(res, 200, { ...result.snapshot, released: result.released });
        }
        if (action === "check" && controlLeaseId) {
          return json(res, 200, { ...computerControl.snapshot(controlKey), owned: computerControl.ownsLease(controlKey, controlLeaseId) });
        }
        if (action === "take") return json(res, 200, computerControl.take(controlKey));
        if (action === "release") return json(res, 200, computerControl.release(controlKey));
        return json(res, 400, { error: "action must be take, release, or check" });
      }
      return json(res, 405, { error: "method not allowed" });
    }
    m = path.match(/^\/api\/bots\/([\w-]+)\/computer\/viewer-close$/);
    if (m && method === "POST") {
      const bot = computerPreviewBot(m[1], url);
      if (!bot) return json(res, 404, { error: "no such bot" });
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const closedViewers = auth.kind === "session" ? desktopViewer.closeForOwner(auth.session.id, bot.id) : 0;
      if (bot.cloudBackend === "vps") return json(res, 200, vps.closeVpsDesktopTunnel(bot.id));
      return json(res, 200, { closed: closedViewers > 0 });
    }
    m = path.match(/^\/api\/bots\/([\w-]+)\/computer\/(provision|join|sleep|exec|screenshot|remove)$/);
    if (m && method === "POST") {
      const botId = m[1];
      const previewOnly = m[2] === "screenshot" || m[2] === "join";
      const bot = previewOnly ? computerPreviewBot(botId, url) : store.bot(botId);
      if (!bot) return json(res, 404, { error: "no such bot" });
      const threadPreview = previewOnly && url.searchParams.has("threadId");
      if (threadPreview && await computerPreviewSurface(bot, bot.threadId) !== "cloud") {
        return json(res, 409, { error: "This conversation is not using the cloud computer" });
      }
      // JSON only makes every computer mutation a non-simple request: a hostile page cannot submit it with a form.
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      if (m[2] === "join" && bot.cloudBackend === "vps") {
        for (let pending; (pending = vpsJoinRequests.get(botId));) await pending;
      }
      const remoteProvider: RemoteComputerProvider = bot.cloudBackend === "vps" ? "vps" : "box";
      if (computerProviderConfigTransitions.has(remoteProvider)) {
        return json(res, 409, { error: providerTransitionMessage(remoteProvider) });
      }
      if (boatLifecycleBusyBots.has(botId)) {
        return json(res, 409, { error: "this bot's cloud computer is being changed — wait for it to finish" });
      }
      const teamComputer = inheritedTeamComputer(bot);
      if (teamComputer) {
        const key = teamComputerOwner(teamComputer.id);
        if (boatLifecycleBusyBots.has(key)) return json(res, 409, { error: "This team computer is being changed; wait for it to finish" });
        if (m[2] === "provision" || m[2] === "remove") return json(res, 409, { error: "Manage this shared computer from the Team map" });
        if (m[2] === "exec") return json(res, 409, { error: "Use the bot's scoped computer tools for this shared desktop" });
        if (m[2] === "join" && !computerControl.snapshot(key).held) return json(res, 409, { error: "Take control before opening this shared desktop" });
        if (m[2] === "screenshot") {
          res.setHeader("cache-control", "private, no-store");
          try { return json(res, 200, await computerPreviews.capture(key, () => boat.screenshotBoat(cfg, key))); }
          finally { cloudComputerPower.used(key); }
        }
        const release = m[2] === "sleep" ? claimTeamComputerLifecycle(teamComputer) : claimBotComputerLifecycle(key, true);
        try {
          if (m[2] === "join") return json(res, 200, cloudJoinUrl(requestOrigin(req), key, await boat.joinReadyBoat(cfg, key)));
          return json(res, 200, await boat.sleepBoat(cfg, key));
        } finally { release(); if (m[2] !== "sleep") cloudComputerPower.used(key); }
      }
      if (bot.cloudBackend === "vps") {
        if (m[2] === "screenshot") {
          res.setHeader("cache-control", "private, no-store");
          return json(res, 200, await computerPreviews.capture(botId, () => vps.vpsComputerScreenshot(vpsConfigForBot(cfg, bot), botId)));
        }
        const releaseComputerLifecycle = claimBotComputerLifecycle(botId, m[2] === "join");
        // Settles only after the lane is released, so a waiter can claim it.
        let joinSettled: (() => void) | undefined;
        if (m[2] === "join") vpsJoinRequests.set(botId, new Promise(resolve => { joinSettled = resolve; }));
        try {
          if (m[2] === "exec") {
            return json(res, 409, { error: "the VPS console is available to the bot through its scoped computer tools" });
          }
          if (m[2] === "provision" && bot.computer !== "cloud" && !bot.autoStartVps) {
            return json(res, 409, { error: "Auto may start this VPS only after Start VPS automatically is enabled" });
          }
          if ((m[2] === "sleep" || m[2] === "remove") && (bot.busy || activeVpsThreads.has(botId))) {
            return json(res, 409, { error: "the VPS computer is being used by this bot — interrupt the turn first" });
          }
          if (m[2] === "join") {
            const remote = auth.kind !== "loopback";
            const result = await vps.vpsComputerJoin(vpsConfigForBot(cfg, bot), botId, undefined, remote);
            return json(res, 200, { ...result, joinUrl: remote
              ? desktopViewerUrl(`vps/${botId}`, bot.threadId) : result.joinUrl });
          }
          const action = m[2] === "provision" ? "provision" : m[2] === "remove" ? "remove" : "stop";
          return json(res, 200, await vps.vpsComputerAction(action, vpsConfigForBot(cfg, bot), botId));
        } finally {
          releaseComputerLifecycle();
          if (joinSettled) {
            vpsJoinRequests.delete(botId);
            joinSettled();
          }
        }
      }
      const activeBoatTurn = botHasActiveTurn(botId);
      if (["provision", "sleep"].includes(m[2]) && activeBoatTurn) {
        return json(res, 409, {
          error: CLOUD_COMPUTER_BUSY_ERROR,
        });
      }
      let boatCommand: string | undefined;
      if (m[2] === "exec") {
        const body = await readBody(req);
        boatCommand = String(body?.command ?? "");
        if (boatCommand.length > boat.MAX_REMOTE_COMMAND_LENGTH) {
          return json(res, 400, {
            error: `command is too long (maximum ${boat.MAX_REMOTE_COMMAND_LENGTH} characters)`,
          });
        }
      }
      if (bot.computer !== "cloud" && !threadPreview) {
        return json(res, 409, {
          error: "Choose Cloud computer before changing or opening this cloud computer. Auto only checks existing computer state.",
        });
      }
      if (m[2] === "remove") {
        return json(res, 409, { error: "a cloud computer has no container to remove — put it to sleep instead" });
      }
      if (m[2] === "screenshot") {
        res.setHeader("cache-control", "private, no-store");
        try { return json(res, 200, await computerPreviews.capture(botId, () => boat.screenshotBoat(cfg, botId))); }
        finally { cloudComputerPower.used(botId); }
      }
      const releaseComputerLifecycle = claimBotComputerLifecycle(botId, m[2] === "join");
      try {
        switch (m[2]) {
          case "provision":
            return json(res, 200, cloudJoinUrl(requestOrigin(req), botId, await boat.provisionBoat(cfg, botId, bot.name)));
          case "join":
            return json(res, 200, cloudJoinUrl(requestOrigin(req), botId,
              await (activeBoatTurn || (threadPreview && bot.computer !== "cloud") ? boat.joinReadyBoat(cfg, botId) : boat.joinBoat(cfg, botId))));
          case "sleep":
            return json(res, 200, await boat.sleepBoat(cfg, botId));
          case "exec":
            return json(res, 200, await boat.execOnBoat(cfg, botId, boatCommand ?? ""));
        }
      } finally {
        releaseComputerLifecycle();
        if (m[2] !== "sleep") cloudComputerPower.used(botId);
      }
    }
    return PASS;
  };
}
