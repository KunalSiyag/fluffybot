import EventSource from "react-native-sse";

import { authHeaders } from "../api";
import type { Session } from "../types";

/** One picture of the bot's browser page, and the page size its pixels stand for. */
export interface BrowserFrame {
  data: string;
  width: number;
  height: number;
}

export interface BrowserControl {
  /** Someone holds the browser now: the bot's work waits. */
  held: boolean;
  /** This person holds it, on this phone or another of their devices. */
  owned: boolean;
}

export interface BrowserLiveHandlers {
  frame(frame: BrowserFrame): void;
  control(control: BrowserControl): void;
  url(url: string): void;
  error(message: string, retryable: boolean): void;
}

type Event = { data: string | null };

/** The server's v1 live view of a bot's built-in browser (GET …/browser/live, POST …/browser/action). */
export function openBrowserLive(session: Session, botId: string, threadId: string | undefined, size: { width: number; height: number }, on: BrowserLiveHandlers) {
  const query = new URLSearchParams({ width: String(Math.round(size.width)), height: String(Math.round(size.height)), ...(threadId ? { threadId } : {}) });
  const base = `${session.origin}/api/bots/${encodeURIComponent(botId)}/browser`;
  const source = new EventSource<"ready" | "frame" | "control" | "url" | "error" | "status" | "tabs">(`${base}/live?${query}`, {
    headers: authHeaders(session),
    pollingInterval: 0,
  });
  let viewerId: string | null = null;
  let closed = false;
  const read = (event: Event): Record<string, unknown> | null => {
    try {
      return event.data ? (JSON.parse(event.data) as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };

  const act = async (body: Record<string, unknown>): Promise<void> => {
    if (!viewerId || closed) return;
    const response = await fetch(`${base}/action${threadId ? `?threadId=${encodeURIComponent(threadId)}` : ""}`, {
      method: "POST",
      headers: { ...authHeaders(session), "content-type": "application/json" },
      body: JSON.stringify({ viewerId, ...body }),
    });
    if (!response.ok) {
      const said = (await response.json().catch(() => null)) as { error?: unknown } | null;
      throw new Error(typeof said?.error === "string" ? said.error : `The browser refused that (${response.status}).`);
    }
  };

  source.addEventListener("ready", (event) => {
    viewerId = (read(event as Event)?.viewerId as string | undefined) ?? null;
  });
  source.addEventListener("frame", (event) => {
    const frame = read(event as Event);
    if (!frame || typeof frame.data !== "string") return;
    const metadata = (frame.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
    on.frame({ data: frame.data, width: metadata.deviceWidth || size.width, height: metadata.deviceHeight || size.height });
    // The server sends the next picture once this one is taken.
    if (typeof frame.seq === "number") void act({ type: "ack", seq: frame.seq }).catch(() => {});
  });
  source.addEventListener("control", (event) => {
    const control = read(event as Event);
    if (control) on.control({ held: control.held === true, owned: control.owned === true });
  });
  source.addEventListener("url", (event) => {
    const url = read(event as Event)?.url;
    if (typeof url === "string") on.url(url);
  });
  // The server's own "error" event carries JSON; the library's connection error under the same name carries none.
  source.addEventListener("error", (event) => {
    const said = "data" in event && typeof event.data === "string" ? read(event as Event) : null;
    const message = typeof said?.message === "string" ? said.message : "The browser view disconnected.";
    on.error(message, said?.retryable !== false);
  });

  const point = (eventType: string, x: number, y: number, extra: Record<string, unknown> = {}) =>
    ({ type: "input_mouse", eventType, x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)), ...extra });

  return {
    take: () => act({ type: "take" }),
    release: () => act({ type: "release" }),
    /** A tap at a point of the page, in the page's own pixels. */
    tap: (x: number, y: number) => act({ type: "input_batch", events: [
      point("mouseMoved", x, y),
      point("mousePressed", x, y, { button: "left", clickCount: 1 }),
      point("mouseReleased", x, y, { button: "left", clickCount: 1 }),
    ] }),
    scroll: (x: number, y: number, deltaY: number) => act(point("mouseWheel", x, y, { deltaY })),
    type: (text: string) => act({ type: "input_keyboard", eventType: "char", text }),
    key: async (key: "Enter" | "Backspace" | "Tab", windowsVirtualKeyCode: number) => {
      await act({ type: "input_keyboard", eventType: "keyDown", key, windowsVirtualKeyCode });
      await act({ type: "input_keyboard", eventType: "keyUp", key, windowsVirtualKeyCode });
    },
    back: () => act({ type: "back" }),
    reload: () => act({ type: "reload" }),
    close: () => {
      closed = true;
      source.removeAllEventListeners();
      source.close();
    },
  };
}

export type BrowserLive = ReturnType<typeof openBrowserLive>;
