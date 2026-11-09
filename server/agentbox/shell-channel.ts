// One persistent command channel per running sandbox: the adapter starts AGENTD_SOURCE inside the sandbox's GMI /shell
// PTY and multiplexes commands and file reads over that single WebSocket, which saves the per-command HTTP round trip
// and execution setup of the data-plane API.
import { createReplyReader, encodeRequest } from "./agentd.ts";

export interface ShellHandlers {
  onData(chunk: string): void;
  onClose(): void;
}

export interface ShellSocket {
  send(data: string): void;
  close(): void;
}

export type ShellConnect = (handlers: ShellHandlers) => Promise<ShellSocket>;

/** The channel dropped. `sent` says whether the request had already reached the sandbox, so it may have run. */
export class ChannelLost extends Error {
  readonly sent: boolean;

  constructor(sent: boolean) {
    super(sent ? "the command channel dropped while a request was in flight" : "the command channel is closed");
    this.sent = sent;
  }
}

export interface ChannelExecResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  timedOut: boolean;
}

export type ChannelReadResult = { ok: true; data: Buffer } | { ok: false; code: string; message: string };

export interface AgentChannel {
  readonly alive: boolean;
  exec(command: string, options: { maxMs: number; signal?: AbortSignal }): Promise<ChannelExecResult>;
  read(path: string, options: { maxBytes: number; signal?: AbortSignal; timeoutMs?: number }): Promise<ChannelReadResult>;
  close(): void;
}

type Reply = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? Buffer.from(value, "base64").toString("utf8") : "");

/** WebSocket transport for GMI's /shell/connect: binary frames carry raw PTY bytes both ways. */
export function webSocketShell(url: string, token: string, connectTimeoutMs = 15_000): ShellConnect {
  return (handlers) => new Promise((resolve, reject) => {
    // Node's WebSocket (undici) takes request headers in its second argument; GMI authenticates the upgrade with one.
    const ws = new WebSocket(url, { headers: { "x-access-token": token } } as unknown as string[]);
    ws.binaryType = "arraybuffer";
    let opened = false;
    const timer = setTimeout(() => {
      if (opened) return;
      ws.close();
      reject(new Error("the shell connection timed out"));
    }, connectTimeoutMs);
    ws.onopen = () => {
      opened = true;
      clearTimeout(timer);
      resolve({ send: (data) => ws.send(Buffer.from(data, "latin1")), close: () => ws.close() });
    };
    ws.onmessage = (event) => {
      handlers.onData(typeof event.data === "string" ? event.data : Buffer.from(event.data as ArrayBuffer).toString("latin1"));
    };
    ws.onclose = () => {
      clearTimeout(timer);
      if (opened) handlers.onClose();
      else reject(new Error("the shell connection was refused"));
    };
    ws.onerror = () => {};
  });
}

export async function openAgentChannel(options: {
  connect: ShellConnect;
  /** Typed into the shell to replace it with the helper. */
  launchCommand: string;
  helloTimeoutMs?: number;
  pingIntervalMs?: number;
  pingTimeoutMs?: number;
  onLost?: () => void;
}): Promise<AgentChannel> {
  const pending = new Map<number, { resolve(reply: Reply): void; reject(error: Error): void }>();
  let nextId = 1;
  let alive = false;
  let closed = false;
  let greeted: (() => void) | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let socket: ShellSocket | null = null;

  const lose = () => {
    if (closed) return;
    closed = true;
    alive = false;
    if (pingTimer) clearInterval(pingTimer);
    for (const entry of pending.values()) entry.reject(new ChannelLost(true));
    pending.clear();
    socket?.close();
    options.onLost?.();
  };

  const read = createReplyReader((reply) => {
    if (reply.hello === true) {
      greeted?.();
      return;
    }
    const id = typeof reply.id === "number" ? reply.id : -1;
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    entry.resolve(reply);
  });

  socket = await options.connect({ onData: read, onClose: lose });
  const hello = new Promise<void>((resolve) => {
    greeted = resolve;
  });
  socket.send(`${options.launchCommand}\n`);
  let helloTimer: ReturnType<typeof setTimeout> | undefined;
  const helloTimeout = new Promise<never>((_, reject) => {
    helloTimer = setTimeout(() => reject(new Error("the command helper did not start")), options.helloTimeoutMs ?? 15_000);
  });
  try {
    await Promise.race([hello, helloTimeout]);
  } catch (error) {
    lose();
    throw error;
  } finally {
    clearTimeout(helloTimer);
  }
  if (closed) throw new ChannelLost(false);
  alive = true;

  /** Resolves with the reply, or with null when `timeoutMs` passes first (the request is then forgotten). */
  function request(message: Reply, timeoutMs: number, signal?: AbortSignal): Promise<Reply | null> {
    if (!alive || !socket) return Promise.reject(new ChannelLost(false));
    signal?.throwIfAborted();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        pending.delete(id);
      };
      const timer = setTimeout(() => {
        finish();
        resolve(null);
      }, timeoutMs);
      const onAbort = () => {
        finish();
        cancel(id);
        reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        resolve: (reply) => {
          finish();
          resolve(reply);
        },
        reject: (error) => {
          finish();
          reject(error);
        },
      });
      socket!.send(encodeRequest({ id, ...message }));
    });
  }

  function cancel(target: number) {
    if (alive) socket?.send(encodeRequest({ id: nextId++, op: "cancel", target }));
  }

  const pingIntervalMs = options.pingIntervalMs ?? 20_000;
  const pingTimeoutMs = options.pingTimeoutMs ?? 10_000;
  pingTimer = setInterval(() => {
    request({ op: "ping" }, pingTimeoutMs).then((reply) => {
      if (!reply) lose();
    }, () => {});
  }, pingIntervalMs);
  pingTimer.unref?.();

  return {
    get alive() {
      return alive;
    },
    async exec(command, { maxMs, signal }) {
      const id = nextId;
      const reply = await request({ op: "exec", command }, maxMs, signal);
      if (!reply) {
        cancel(id);
        return { exitCode: 124, stdout: "", stderr: "", stdoutTruncated: false, stderrTruncated: false, timedOut: true };
      }
      if (typeof reply.error === "string") throw new Error(`the command helper could not run the command: ${reply.error}`);
      return {
        exitCode: typeof reply.exitCode === "number" ? reply.exitCode : null,
        stdout: text(reply.stdout),
        stderr: text(reply.stderr),
        stdoutTruncated: reply.stdoutTruncated === true,
        stderrTruncated: reply.stderrTruncated === true,
        timedOut: false,
      };
    },
    async read(path, { maxBytes, signal, timeoutMs = 30_000 }) {
      const reply = await request({ op: "read", path, maxBytes }, timeoutMs, signal);
      if (!reply) return { ok: false, code: "timed_out", message: "reading the file timed out" };
      if (typeof reply.data === "string") return { ok: true, data: Buffer.from(reply.data, "base64") };
      return { ok: false, code: typeof reply.code === "string" ? reply.code : "read_failed", message: typeof reply.error === "string" ? reply.error : "read failed" };
    },
    close: lose,
  };
}
