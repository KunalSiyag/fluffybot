import { useEffect, useRef, useState } from "react";
import EventSource, { type EventSourceListener } from "react-native-sse";
import type { RealtimeFrame, Session } from "./types";

export function useRealtime(
  session: Session | null,
  onFrame: (frame: RealtimeFrame) => void,
  onSnapshotNeeded: () => void,
): boolean {
  const frameHandler = useRef(onFrame);
  const snapshotHandler = useRef(onSnapshotNeeded);
  const [connected, setConnected] = useState(false);
  frameHandler.current = onFrame;
  snapshotHandler.current = onSnapshotNeeded;

  useEffect(() => {
    if (!session) {
      setConnected(false);
      return;
    }
    let events: EventSource | null = null;
    let stopped = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDelay = 1_000;
    let lastEventId = "";

    const scheduleReconnect = () => {
      if (stopped || retryTimer) return;
      setConnected(false);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 30_000);
    };

    const connect = () => {
      if (stopped) return;
      const headers: Record<string, string> = { authorization: `Bearer ${session.token}` };
      if (lastEventId) headers["Last-Event-ID"] = lastEventId;
      events = new EventSource(`${session.origin}/api/events?screens=off`, {
        headers,
        pollingInterval: 0,
      });
      const opened: EventSourceListener = () => {
        retryDelay = 1_000;
        setConnected(true);
      };
      const message: EventSourceListener = (event) => {
        if (event.type !== "message") return;
        if (event.lastEventId) lastEventId = event.lastEventId;
        if (!event.data) return;
        try {
          const frame = JSON.parse(event.data) as RealtimeFrame;
          if (!frame || typeof frame.kind !== "string") return;
          frameHandler.current(frame);
          if (frame.kind === "hello" && !frame.resumed) snapshotHandler.current();
        } catch {
          return;
        }
      };
      const closed: EventSourceListener = () => {
        scheduleReconnect();
      };
      events.addEventListener("open", opened);
      events.addEventListener("message", message);
      events.addEventListener("error", closed);
      events.addEventListener("close", closed);
      events.open();
    };

    connect();
    return () => {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      events?.close();
      setConnected(false);
    };
  }, [session?.origin, session?.token]);

  return connected;
}
