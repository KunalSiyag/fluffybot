import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { BOAT_ID, OPERATION_ID } from "./adapter-boat.ts";
import { HttpError, sendError, tokenMatches } from "./adapter-http.ts";

type Req = IncomingMessage;
type Res = ServerResponse;

/** What a cloud computer adapter answers for each route of the Boat v1 subset in docs/fluffybot/boat-contract.md. */
export interface BoatRoutes {
  list(url: URL, res: Res): Promise<void>;
  create(req: Req, res: Res): Promise<void>;
  operation(operationId: string, res: Res): Promise<void> | void;
  get(boxId: string, res: Res): Promise<void>;
  rename(boxId: string, req: Req, res: Res): Promise<void>;
  remove(boxId: string, req: Req, res: Res): Promise<void>;
  stop(boxId: string, res: Res): Promise<void>;
  resume(boxId: string, res: Res): Promise<void>;
  command(boxId: string, req: Req, res: Res): Promise<void>;
  desktop(boxId: string, res: Res): Promise<void>;
  artifact(boxId: string, url: URL, res: Res): Promise<void>;
  readFile(boxId: string, url: URL, res: Res): Promise<void>;
  writeFile(boxId: string, url: URL, req: Req, res: Res): Promise<void>;
}

const ACTIONS = ["stop", "resume", "commands", "desktop", "artifacts", "files"];

async function route(routes: BoatRoutes, req: Req, res: Res, url: URL): Promise<void> {
  const method = req.method ?? "GET";
  // The server's tests and Boat itself use a base ending in /api/v1; accept both.
  const path = url.pathname.replace(/^\/api\/v1(?=\/)/, "").replace(/\/+$/, "") || "/";

  if (path === "/sandboxes") {
    if (method === "GET") return routes.list(url, res);
    if (method === "POST") return routes.create(req, res);
    throw new HttpError(405, "method_not_allowed", "method not allowed");
  }
  const operation = /^\/deletion-operations\/([^/]+)$/.exec(path);
  if (operation) {
    if (method !== "GET") throw new HttpError(405, "method_not_allowed", "method not allowed");
    if (!OPERATION_ID.test(operation[1])) throw new HttpError(404, "not_found", "deletion operation not found");
    return routes.operation(operation[1], res);
  }
  const match = /^\/sandboxes\/([^/]+)(?:\/([a-z]+))?$/.exec(path);
  if (!match) throw new HttpError(404, "not_found", "not found");
  const [, boxId, action] = match;
  if (!BOAT_ID.test(boxId)) throw new HttpError(404, "not_found", "sandbox not found");
  switch (`${method} ${action ?? ""}`) {
    case "GET ":
      return routes.get(boxId, res);
    case "PATCH ":
      return routes.rename(boxId, req, res);
    case "DELETE ":
      return routes.remove(boxId, req, res);
    case "POST stop":
      return routes.stop(boxId, res);
    case "POST resume":
      return routes.resume(boxId, res);
    case "POST commands":
      return routes.command(boxId, req, res);
    case "POST desktop":
      return routes.desktop(boxId, res);
    case "GET artifacts":
      return routes.artifact(boxId, url, res);
    case "GET files":
      return routes.readFile(boxId, url, res);
    case "PUT files":
      return routes.writeFile(boxId, url, req, res);
    default:
      throw new HttpError(action && ACTIONS.includes(action) ? 405 : 404, "not_found", "not found");
  }
}

/** Checks the adapter token, routes the request and answers any failure in Boat's error shape. */
export function boatHandler({ token, routes, translate, log, now }: {
  token: string;
  routes: BoatRoutes;
  translate: (error: unknown) => HttpError;
  log: (line: string) => void;
  now: () => number;
}): (req: Req, res: Res) => Promise<void> {
  return async (req, res) => {
    const started = now();
    const url = new URL(req.url ?? "/", "http://adapter.local");
    res.on("finish", () => log(`${req.method} ${url.pathname} -> ${res.statusCode} ${now() - started}ms`));
    if (!tokenMatches(token, req.headers.authorization)) {
      req.resume();
      return sendError(res, 401, "unauthorized", "invalid or missing adapter token");
    }
    try {
      await route(routes, req, res, url);
    } catch (error) {
      const failure = translate(error);
      if (failure.status === 500) log(`internal error on ${req.method} ${url.pathname}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      req.resume();
      sendError(res, failure.status, failure.code, failure.message);
    }
  };
}

export async function listenBoat(
  handle: (req: Req, res: Res) => Promise<void>,
  { host = "127.0.0.1", port = 8790 }: { host?: string; port?: number },
): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  // Commands can outlive Node's default request timeout. Idle keep-alive sockets stay open longer than a client keeps
  // them, so the client always closes first and never writes to a socket the adapter is closing (ECONNRESET).
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolveListen();
    });
  });
  const address = server.address();
  const bound = typeof address === "object" && address ? address.port : port;
  return { server, url: `http://${host.includes(":") ? `[${host}]` : host}:${bound}` };
}
