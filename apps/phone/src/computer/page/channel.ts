const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

export interface ChannelCloseEvent {
  code: number;
  reason: string;
  wasClean: boolean;
}

function ownBytes(data: ArrayBuffer | ArrayBufferView | string): Uint8Array {
  if (typeof data === "string") {
    const bytes = new Uint8Array(data.length);
    for (let index = 0; index < data.length; index += 1) bytes[index] = data.charCodeAt(index) & 0xff;
    return bytes;
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice();
}

function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength && bytes.buffer instanceof ArrayBuffer) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

/** noVNC 1.7.0's RFB accepts a WebSocket-shaped channel in place of a URL; core/websock.js attach() requires these names. */
export class NativeChannel {
  binaryType = "arraybuffer";
  readyState = CONNECTING;
  protocol = "";
  onopen: ((event: { type: "open" }) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((event: { type: "error" }) => void) | null = null;
  onclose: ((event: ChannelCloseEvent) => void) | null = null;
  private readonly transmit: (bytes: Uint8Array) => void;
  private readonly requestClose: () => void;

  constructor(transmit: (bytes: Uint8Array) => void, requestClose: () => void) {
    this.transmit = transmit;
    this.requestClose = requestClose;
  }

  send(data: ArrayBuffer | ArrayBufferView | string): void {
    if (this.readyState === CONNECTING) throw new Error("InvalidStateError: the channel is still connecting");
    if (this.readyState !== OPEN) return;
    this.transmit(ownBytes(data));
  }

  close(): void {
    if (this.readyState === CLOSING || this.readyState === CLOSED) return;
    this.readyState = CLOSING;
    this.requestClose();
  }

  opened(): void {
    if (this.readyState !== CONNECTING) return;
    this.readyState = OPEN;
    this.onopen?.({ type: "open" });
  }

  received(bytes: Uint8Array): void {
    if (this.readyState !== OPEN && this.readyState !== CLOSING) return;
    this.onmessage?.({ data: exactBuffer(bytes) });
  }

  failed(): void {
    if (this.readyState === CLOSED) return;
    this.onerror?.({ type: "error" });
  }

  closed(code: number, reason: string): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    this.onclose?.({ code, reason, wasClean: code === 1000 });
  }
}
