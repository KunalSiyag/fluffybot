// Runs, as the server's user, in place of a bot's engine when bots run as their own user: hands the order to the root
// helper (user-helper.ts) and relays stdio, signals and the exit, so the server's pipes, process groups and kills work as
// for any spawn. The order is a file only the server's user can read, named by BOX_ORDER_ENV and removed once read.
import { readFileSync, rmSync } from "node:fs";
import { connect } from "node:net";

import { FRAME, FrameReader, frame, type SpawnOrder } from "./user-helper.ts";

export const BOX_ORDER_ENV = "FLUFFYBOT_BOX_ORDER";

export interface ClientOrder extends SpawnOrder { socket: string }

export interface ClientIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  /** Calls `forward` with each signal this process should pass on; returns a function that stops listening. */
  onSignal(forward: (signal: NodeJS.Signals) => void): () => void;
}

export interface ClientExit { code: number | null; signal: NodeJS.Signals | null }

export function readOrder(path: string): ClientOrder {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as ClientOrder;
  } finally {
    rmSync(path, { force: true });
  }
}

export function runClient(order: ClientOrder, io: ClientIo): Promise<ClientExit> {
  return new Promise((resolve) => {
    const socket = connect(order.socket);
    let settled = false;
    const stopSignals = io.onSignal((signal) => { if (!socket.destroyed) socket.write(frame(FRAME.signal, signal)); });
    const finish = (exit: ClientExit) => {
      if (settled) return;
      settled = true;
      stopSignals();
      io.stdin.removeListener("data", onStdin);
      io.stdin.removeListener("end", onStdinEnd);
      socket.destroy();
      resolve(exit);
    };
    const onStdin = (chunk: Buffer | string) => { if (!socket.destroyed) socket.write(frame(FRAME.stdin, typeof chunk === "string" ? Buffer.from(chunk) : chunk)); };
    const onStdinEnd = () => { if (!socket.destroyed) socket.write(frame(FRAME.stdinEnd)); };
    const write = (stream: NodeJS.WritableStream, payload: Buffer) => {
      if (!stream.write(payload)) {
        socket.pause();
        stream.once("drain", () => socket.resume());
      }
    };
    const reader = new FrameReader((type, payload) => {
      if (type === FRAME.stdout) write(io.stdout, payload);
      else if (type === FRAME.stderr) write(io.stderr, payload);
      else if (type === FRAME.exit) {
        let exit: ClientExit = { code: 1, signal: null };
        try { exit = JSON.parse(payload.toString("utf8")) as ClientExit; } catch {}
        finish(exit);
      } else if (type === FRAME.refused) {
        io.stderr.write(`fluffybot box: the helper refused to start this engine (${payload.toString("utf8")})\n`);
        finish({ code: 126, signal: null });
      }
    });
    socket.once("connect", () => {
      const { socket: _socket, ...spawnOrder } = order;
      socket.write(frame(FRAME.order, JSON.stringify(spawnOrder)));
      io.stdin.on("data", onStdin);
      io.stdin.on("end", onStdinEnd);
    });
    socket.on("data", (chunk: Buffer) => {
      try { reader.push(chunk); } catch { finish({ code: 1, signal: null }); }
    });
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (!settled) io.stderr.write(`fluffybot box: cannot reach the helper that starts engines as the bots' user (${error.code ?? error.message})\n`);
      finish({ code: 126, signal: null });
    });
    socket.on("close", () => finish({ code: 1, signal: null }));
  });
}

const processIo = (): ClientIo => ({
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
  onSignal(forward) {
    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const;
    const handlers = signals.map((signal) => [signal, () => forward(signal)] as const);
    for (const [signal, handler] of handlers) process.on(signal, handler);
    return () => { for (const [signal, handler] of handlers) process.off(signal, handler); };
  },
});

if (process.argv[1] && /user-client\.[jt]s$/.test(process.argv[1])) {
  const path = process.env[BOX_ORDER_ENV];
  delete process.env[BOX_ORDER_ENV];
  if (!path) {
    process.stderr.write(`fluffybot box: ${BOX_ORDER_ENV} is not set\n`);
    process.exit(126);
  }
  let order: ClientOrder;
  try {
    order = readOrder(path);
  } catch {
    process.stderr.write("fluffybot box: this engine's order could not be read\n");
    process.exit(126);
  }
  runClient(order, processIo()).then((exit) => {
    const flushed = () => {
      if (exit.signal) process.kill(process.pid, exit.signal);
      else process.exit(exit.code ?? 1);
    };
    process.stdout.write("", () => process.stderr.write("", flushed));
  }, () => process.exit(1));
}
