import { containerExec, containerRuntimeStatus, type LocalVmTarget } from "../container-computer.ts";
import type { readBody } from "../harness/http.ts";
import { lentScreenResult } from "../lent-screen-guidance.ts";
import type { ManagedDesktopPolicy } from "../managed-policy.ts";
import { sharedComputerOperation, type SharedComputers } from "../shared-computers.ts";
import type { BotRecord, GroupRecord, Store } from "../store.ts";
import { yourComputerCallFrom } from "../your-computer-consent.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface InternalComputerDeps<C extends { threadId: string; botId: string }> {
  /** The Cloud home's configuration when set; null elsewhere. */
  cloudHome: unknown;
  /** Cloud team when set; null elsewhere. */
  cloudTeam: unknown;
  cloudHomeLender: string;
  store: Pick<Store, "bot">;
  sharedComputers: Pick<SharedComputers, "status" | "list" | "away" | "screenNotLent" | "request">;
  managedPolicy: Pick<ManagedDesktopPolicy, "computerRefusal">;
  lendingEnabled(): boolean;
  sharedComputerPrincipal(capability: C): string | null;
  cloudLendingRefusalNotice(capability: C): string | null;
  claimTurnResource(owner: C, resource: string): boolean;
  internalCapabilityIsActive(capability: C): boolean;
  connectorThread(botId: string, threadId: string): { bot: BotRecord; group: GroupRecord | undefined } | null;
  attachmentVmForTurn(capability: C): Promise<LocalVmTarget | undefined>;
  botComputerControlSnapshot(botId: string): { held: boolean };
  localVmIdleFor(target: LocalVmTarget): { touch(): void };
  fillLoginForTurn(bot: BotRecord, capability: C, rawUsername: unknown, rawSubmit: unknown): Promise<unknown>;
  savedSteps: { gateChecked(capability: C): void };
  computerCallGate(capability: C, signal?: AbortSignal, call?: ReturnType<typeof yourComputerCallFrom>): Promise<unknown>;
}

export interface InternalComputerCaller<C> {
  internalCapability: C;
  internalSender: BotRecord;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** The phone claim, computers lent to this turn, a command in the turn's Local VM, a saved login filled in its browser, and the computer-control gate a computer call waits on. */
export function createInternalComputerRoutes<C extends { threadId: string; botId: string }>(deps: InternalComputerDeps<C>) {
  const {
    cloudHome: CLOUD_HOME, cloudTeam: CLOUD_TEAM, cloudHomeLender: CLOUD_HOME_LENDER, store, sharedComputers, managedPolicy, lendingEnabled,
    sharedComputerPrincipal, cloudLendingRefusalNotice, claimTurnResource, internalCapabilityIsActive, connectorThread, attachmentVmForTurn,
    botComputerControlSnapshot, localVmIdleFor, fillLoginForTurn, savedSteps, computerCallGate,
  } = deps;
  const devices = ({ internalCapability, readInternalBody, requireActiveInternalCapability }: Omit<InternalComputerCaller<C>, "internalSender">): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/phone/claim") {
        requireActiveInternalCapability();
        if (!claimTurnResource(internalCapability, "computer:phone")) {
          return json(res, 409, { error: "another thread is using the phone" });
        }
        return json(res, 200, { claimed: true });
      }
      // Off: a 404 like a route that never existed. On: a turn sees only the computers of the person it provably acts for.
      if (method === "GET" && path === "/api/internal/shared-computers" && lendingEnabled()) {
        const principal = sharedComputerPrincipal(internalCapability);
        // `say` too: the bot says why instead of asking the person to open FluffyBot, which can't help while the computer is lent already.
        const why = CLOUD_HOME && !principal && sharedComputers.status(CLOUD_HOME_LENDER).length > 0 ? cloudLendingRefusalNotice(internalCapability) : null;
        return json(res, 200, { computers: sharedComputers.list(principal), ...sharedComputers.away(principal), ...sharedComputers.screenNotLent(principal), ...(why ? { unavailable: why, say: why } : {}) });
      }
      if (method === "POST" && path === "/api/internal/shared-computers" && lendingEnabled()) {
        const parsed = sharedComputerOperation.safeParse(await readInternalBody());
        if (!lendingEnabled()) return json(res, 404, { error: "unknown internal endpoint" });
        if (!parsed.success) return json(res, 400, { error: "Invalid shared computer operation" });
        // The bot's own "no computer" setting holds on a lent screen too.
        if (["computer_tools", "computer_call"].includes(parsed.data.action) && store.bot(internalCapability.botId)?.computer === "off") {
          return json(res, 403, { error: "This bot has no computer. Change its Computer setting to use a shared computer's apps and screen." });
        }
        const principal = sharedComputerPrincipal(internalCapability);
        const why = (CLOUD_TEAM ? managedPolicy.computerRefusal("thisComputer") : null) ?? (CLOUD_HOME && !principal ? cloudLendingRefusalNotice(internalCapability) : null);
        if (why) return json(res, 403, { error: why });
        return json(res, 200, { result: lentScreenResult(parsed.data, await sharedComputers.request(parsed.data, principal, () => lendingEnabled() && internalCapabilityIsActive(internalCapability))) });
      }
      return PASS;
    };
  const vmExec = ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability }: InternalComputerCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/vm-exec") {
        const threadId = internalCapability.threadId;
        if (!connectorThread(internalSender.id, threadId)) {
          return json(res, 403, { error: "source conversation does not belong to sender" });
        }
        const body = await readInternalBody();
        try {
          const vm = await attachmentVmForTurn(internalCapability);
          if (!vm) return json(res, 409, { error: "You have no Local VM desktop in this turn, so there is nowhere to run a command." });
          const runtime = (await containerRuntimeStatus()).runtime;
          requireActiveInternalCapability();
          if (!runtime || !internalCapabilityIsActive({ ...internalCapability, localVmTarget: vm }) ||
              botComputerControlSnapshot(internalSender.id).held) {
            return json(res, 409, { error: "The Local VM is no longer available to this turn." });
          }
          const result = await containerExec(vm, typeof body.command === "string" ? body.command : "", {
            runtime,
            timeoutSeconds: typeof body.timeout_seconds === "number" ? body.timeout_seconds : undefined,
          });
          localVmIdleFor(vm).touch();
          return json(res, 200, result);
        } catch (error) {
          const status = typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 500;
          return json(res, status, { error: error instanceof Error ? error.message : "could not run the command" });
        }
      }
      return PASS;
    };
  const fillLogin = ({ internalCapability, internalSender, readInternalBody, requireActiveInternalCapability }: InternalComputerCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/fill-login") {
        const body = await readInternalBody();
        const outcome = await fillLoginForTurn(internalSender, internalCapability, body.username, body.submit);
        // A turn stopped while the page was filled receives no answer.
        requireActiveInternalCapability();
        return json(res, 200, outcome);
      }
      return PASS;
    };
  const control = ({ internalCapability }: Pick<InternalComputerCaller<C>, "internalCapability">): RouteHandler =>
    async ({ res, url, path, method, json }) => {
      if (path === "/api/internal/computer-control") {
        const botId = url.searchParams.get("botId") ?? "";
        const bot = store.bot(botId);
        if (!bot) return json(res, 404, { error: "no such bot" });
        if (method === "GET") { savedSteps.gateChecked(internalCapability);
          const abort = new AbortController();
          res.once("close", () => { if (!res.writableEnded) abort.abort(); });
          return json(res, 200, await computerCallGate(internalCapability, abort.signal, yourComputerCallFrom(url.searchParams)));
        }
        return json(res, 405, { error: "method not allowed" });
      }
      return PASS;
    };
  return { devices, vmExec, fillLogin, control };
}
