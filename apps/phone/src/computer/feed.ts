import { encodeBase64 } from "./base64";
import { pageScript, type PageCommand } from "./protocol";

type Pending =
  | { kind: "bytes"; session: number; chunks: Uint8Array[] }
  | { kind: "command"; command: PageCommand };

export interface PageFeedOptions {
  deliver: (script: string) => void;
  intervalMs?: number;
  maxBatchBytes?: number;
}

function concat(chunks: Uint8Array[], size: number): Uint8Array {
  if (chunks.length === 1) return chunks[0]!;
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
  }
  return joined;
}

export class PageFeed {
  private queue: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDelay = 0;
  private ready = false;
  private readonly deliver: (script: string) => void;
  private readonly intervalMs: number;
  private readonly maxBatchBytes: number;

  constructor(options: PageFeedOptions) {
    this.deliver = options.deliver;
    this.intervalMs = options.intervalMs ?? 24;
    this.maxBatchBytes = options.maxBatchBytes ?? 256 * 1024;
  }

  setReady(ready: boolean): void {
    this.ready = ready;
    if (ready) this.schedule(0);
    else this.cancel();
  }

  command(command: PageCommand): void {
    this.queue.push({ kind: "command", command });
    this.schedule(0);
  }

  data(session: number, bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    const last = this.queue[this.queue.length - 1];
    if (last?.kind === "bytes" && last.session === session) last.chunks.push(bytes);
    else this.queue.push({ kind: "bytes", session, chunks: [bytes] });
    this.schedule(this.intervalMs);
  }

  clear(): void {
    this.queue = [];
    this.cancel();
  }

  flush(): void {
    this.timer = null;
    if (!this.ready) return;
    const commands: PageCommand[] = [];
    let budget = this.maxBatchBytes;
    while (this.queue.length > 0 && budget > 0) {
      const item = this.queue[0]!;
      if (item.kind === "command") {
        commands.push(item.command);
        this.queue.shift();
        continue;
      }
      const taken: Uint8Array[] = [];
      let size = 0;
      while (item.chunks.length > 0 && size < budget) {
        const chunk = item.chunks[0]!;
        const room = budget - size;
        if (chunk.length <= room) {
          taken.push(chunk);
          size += chunk.length;
          item.chunks.shift();
        } else {
          taken.push(chunk.subarray(0, room));
          item.chunks[0] = chunk.subarray(room);
          size += room;
        }
      }
      if (size > 0) commands.push({ t: "data", session: item.session, b: encodeBase64(concat(taken, size)) });
      budget -= size;
      if (item.chunks.length === 0) this.queue.shift();
    }
    if (commands.length > 0) this.deliver(pageScript(commands));
    if (this.queue.length > 0) this.schedule(0);
  }

  private schedule(delay: number): void {
    if (!this.ready) return;
    if (this.timer !== null) {
      if (delay >= this.timerDelay) return;
      clearTimeout(this.timer);
    }
    this.timerDelay = delay;
    this.timer = setTimeout(() => this.flush(), delay);
  }

  private cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
