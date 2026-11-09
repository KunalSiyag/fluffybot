import { decodeBase64, encodeBase64 } from "../base64";
import { PAGE_GLOBAL, textKeysyms, type PageCommand, type PageEvent } from "../protocol";
import { NativeChannel } from "./channel";

interface Rfb extends EventTarget {
  viewOnly: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  clipViewport: boolean;
  focusOnClick: boolean;
  showDotCursor: boolean;
  background: string;
  qualityLevel: number;
  compressionLevel: number;
  disconnect(): void;
  sendKey(keysym: number, code: string | null, down?: boolean): void;
}

export type RfbConstructor = new (
  target: HTMLElement,
  channel: NativeChannel,
  options: { credentials: { username: string; password: string; target: string }; shared: boolean },
) => Rfb;

interface Bridge {
  postMessage(message: string): void;
}

interface Active {
  session: number;
  rfb: Rfb;
  channel: NativeChannel;
}

function detail<T>(event: Event): Partial<T> {
  return ((event as CustomEvent<T>).detail ?? {}) as Partial<T>;
}

export function startViewer(RFB: RfbConstructor): void {
  const host = window as unknown as { ReactNativeWebView?: Bridge } & Record<string, unknown>;
  const post = (event: PageEvent) => host.ReactNativeWebView?.postMessage(JSON.stringify(event));
  const screen = document.getElementById("screen") ?? document.body;
  let active: Active | null = null;
  let viewOnly = true;
  let outgoing: Uint8Array[] = [];
  let outgoingSize = 0;
  let outgoingSession = 0;
  let sendTimer: ReturnType<typeof setTimeout> | null = null;

  const flushSends = () => {
    sendTimer = null;
    if (outgoingSize === 0) return;
    const joined = new Uint8Array(outgoingSize);
    let offset = 0;
    for (const chunk of outgoing) {
      joined.set(chunk, offset);
      offset += chunk.length;
    }
    outgoing = [];
    outgoingSize = 0;
    post({ t: "send", session: outgoingSession, b: encodeBase64(joined) });
  };

  const queueSend = (session: number, bytes: Uint8Array) => {
    if (session !== outgoingSession) flushSends();
    outgoingSession = session;
    outgoing.push(bytes);
    outgoingSize += bytes.length;
    sendTimer ??= setTimeout(flushSends, 0);
  };

  const stop = () => {
    const previous = active;
    active = null;
    if (!previous) return;
    try {
      previous.rfb.disconnect();
    } finally {
      previous.channel.closed(1000, "");
    }
  };

  const start = (session: number, password: string, startViewOnly: boolean) => {
    stop();
    viewOnly = startViewOnly;
    const channel = new NativeChannel(
      (bytes) => queueSend(session, bytes),
      () => post({ t: "close", session }),
    );
    let rfb: Rfb;
    try {
      rfb = new RFB(screen, channel, { credentials: { username: "", password, target: "" }, shared: true });
    } catch (cause) {
      post({ t: "problem", message: cause instanceof Error ? cause.message : String(cause) });
      post({ t: "disconnected", session, clean: false });
      return;
    }
    rfb.viewOnly = viewOnly;
    rfb.scaleViewport = true;
    rfb.resizeSession = false;
    rfb.clipViewport = false;
    rfb.focusOnClick = false;
    rfb.showDotCursor = false;
    rfb.background = "#000";
    rfb.addEventListener("connect", () => post({ t: "connected", session }));
    rfb.addEventListener("disconnect", (event) => {
      if (active?.session === session) active = null;
      post({ t: "disconnected", session, clean: detail<{ clean: boolean }>(event).clean === true });
    });
    rfb.addEventListener("securityfailure", (event) => {
      post({ t: "securityfailure", session, reason: detail<{ reason: string }>(event).reason ?? "" });
    });
    rfb.addEventListener("credentialsrequired", () => {
      post({ t: "securityfailure", session, reason: "The desktop asked for credentials the app does not have." });
    });
    active = { session, rfb, channel };
  };

  const pressTogether = (rfb: Rfb, keysyms: number[]) => {
    for (const keysym of keysyms) rfb.sendKey(keysym, null, true);
    for (const keysym of [...keysyms].reverse()) rfb.sendKey(keysym, null, false);
  };

  const apply = (command: PageCommand) => {
    switch (command.t) {
      case "start":
        start(command.session, command.password, command.viewOnly);
        return;
      case "stop":
        stop();
        return;
      case "viewOnly":
        viewOnly = command.value;
        if (active) active.rfb.viewOnly = viewOnly;
        return;
      case "keys":
        if (active && !viewOnly) pressTogether(active.rfb, command.keysyms);
        return;
      case "text":
        if (active && !viewOnly) for (const keysym of textKeysyms(command.text)) active.rfb.sendKey(keysym, null);
        return;
      default:
        break;
    }
    if (!active || active.session !== command.session) return;
    switch (command.t) {
      case "open":
        active.channel.opened();
        return;
      case "data":
        active.channel.received(decodeBase64(command.b));
        return;
      case "error":
        active.channel.failed();
        return;
      case "closed":
        active.channel.closed(command.code, command.reason);
        return;
    }
  };

  host[PAGE_GLOBAL] = {
    receive(commands: PageCommand[]) {
      for (const command of commands) {
        try {
          apply(command);
        } catch (cause) {
          post({ t: "problem", message: cause instanceof Error ? cause.message : String(cause) });
        }
      }
    },
  };
  window.addEventListener("error", (event) => post({ t: "problem", message: event.message || "Viewer error" }));
  window.addEventListener("unhandledrejection", (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    post({ t: "problem", message: reason instanceof Error ? reason.message : String(reason) });
  });
  post({ t: "ready" });
}
