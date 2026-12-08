import { BROWSER_UPLOAD_TOOL } from "../browser-runtime.ts";
import { stepContext } from "../browser-steps.ts";
import { BrowserUploadRefusal, uploadableFiles } from "../browser-upload.ts";
import { builtInBrowserEnabled, type AppConfig } from "../config.ts";
import type { readBody } from "../harness/http.ts";
import type { createBrowserHost } from "../host/browser.ts";
import type { CloudTeamHost } from "../host/cloud-team-host.ts";
import type { Store } from "../store.ts";
import { PASS, type RouteHandler } from "./table.ts";

type BrowserHost = ReturnType<typeof createBrowserHost>;

export interface InternalBrowserDeps<C> {
  cfg: AppConfig;
  store: Pick<Store, "bot">;
  teamHost: Pick<CloudTeamHost, "browserAudience">;
  browserRuntime: Pick<BrowserHost["browserRuntime"], "agentRpc">;
  browserIntegration: BrowserHost["browserIntegration"];
  currentBrowserSession: BrowserHost["currentBrowserSession"];
  uploadPaths: BrowserHost["uploadPaths"];
  messageFileRootsForThread(senderId: string, threadId: string): string[];
  attachmentNameInThread(threadId: string, path: string): string | null;
  claimTurnResource(owner: C, resource: string): boolean;
  liveTurnByThread: Pick<Map<string, string>, "get">;
}

export interface InternalBrowserCaller<C> {
  internalCapability: C;
  readInternalBody(): ReturnType<typeof readBody>;
  requireActiveInternalCapability(): void;
}

/** The built-in browser's tools for this turn; the browser session stays here. */
export function createInternalBrowserRoutes<C extends { botId: string; threadId: string; generation: string; browserSession?: string }>(deps: InternalBrowserDeps<C>) {
  const {
    cfg, store, teamHost, browserRuntime, browserIntegration, currentBrowserSession, uploadPaths, messageFileRootsForThread, attachmentNameInThread,
    claimTurnResource, liveTurnByThread,
  } = deps;
  return ({ internalCapability, readInternalBody, requireActiveInternalCapability }: InternalBrowserCaller<C>): RouteHandler =>
    async ({ res, path, method, json }) => {
      if (method === "POST" && path === "/api/internal/browser/mcp") {
        const body = await readInternalBody();
        const bot = store.bot(internalCapability.botId);
        if (!bot || bot.browser === false || bot.computer === "off" || !builtInBrowserEnabled(cfg)) {
          return json(res, 403, { error: "browser tools are not enabled for this bot" });
        }
        const browser = await browserIntegration(bot.id, bot.browserProfile, undefined, teamHost.browserAudience(internalCapability.threadId));
        if (!browser || browser.session !== internalCapability.browserSession) {
          return json(res, 409, { error: "this browser profile changed; start a new turn" });
        }
        if (body?.method !== "tools/list" && body?.method !== "tools/call") {
          return json(res, 400, { error: "unsupported browser method" });
        }
        let params = body.params;
        if (body.method === "tools/call" && params?.name === BROWSER_UPLOAD_TOOL) {
          const upload = uploadableFiles(params.arguments?.files, messageFileRootsForThread(bot.id, internalCapability.threadId));
          if ("error" in upload) return json(res, 200, { result: { isError: true, content: [{ type: "text", text: upload.error }] } });
          try {
            params = { ...params, arguments: { ...params.arguments, files: await uploadPaths(upload.files.map((file, i) => ({ file, name: attachmentNameInThread(internalCapability.threadId, params.arguments.files[i]) })), browser.session, browser.spec) } };
          } catch (error) { requireActiveInternalCapability(); if (!(error instanceof BrowserUploadRefusal)) throw error; return json(res, 200, { result: { isError: true, content: [{ type: "text", text: error.message }] } }); }
        }
        const result = await browserRuntime.agentRpc(browser.session, browser.spec, body.method, params, () => {
          requireActiveInternalCapability();
          const current = store.bot(bot.id);
          if (!current || current.browser === false || current.computer === "off" || !builtInBrowserEnabled(cfg) ||
              currentBrowserSession(current.id, current.browserProfile, teamHost.browserAudience(internalCapability.threadId)) !== browser.session) {
            throw Object.assign(new Error("Browser access changed while connecting."), { status: 409 });
          }
          if (body.method === "tools/call" && !claimTurnResource(internalCapability, `browser:${browser.session}`)) {
            throw Object.assign(new Error("another thread is using this browser — pause browser work until that thread finishes"), { status: 409 });
          }
        }, stepContext(bot, internalCapability, () => liveTurnByThread.get(internalCapability.threadId) ?? null));
        requireActiveInternalCapability();
        return json(res, 200, { result });
      }
      return PASS;
    };
}
