import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentType, type Ref } from "react";
import { StyleSheet } from "react-native";
import WebViewImpl, { type WebViewMessageEvent, type WebViewProps } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import { ApiError } from "../api";
import { viewerPassword, viewerSocketUrl } from "../api-computer";
import { errorText } from "../store";
import type { Session } from "../types";
import { decodeBase64 } from "./base64";
import { PageFeed } from "./feed";
import { VIEWER_SCRIPT } from "./novnc.generated";
import { parsePageEvent, type PageEvent } from "./protocol";

// react-native-webview 14.0.1's root typings declare WebView<P = undefined>, so its props intersect with undefined.
const WebView = WebViewImpl as unknown as ComponentType<WebViewProps & { ref?: Ref<WebViewHandle | null> }>;
type WebViewHandle = { injectJavaScript(script: string): void };

// React Native 0.88's WebSocket takes a third argument whose headers go on the upgrade request.
type NativeSocketConstructor = new (url: string, protocols: undefined, options: { headers: Record<string, string> }) => WebSocket;
const NativeWebSocket = WebSocket as unknown as NativeSocketConstructor;

const CONNECT_TIMEOUT_MS = 75_000;
// react-native-webview 14.0.1 hands any URL outside originWhitelist to Linking.openURL; allowLoad refuses them instead.
const ALL_ORIGINS = ["*"];

const VIEWER_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover"><style>html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:#000;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;-webkit-tap-highlight-color:transparent}#screen{position:fixed;left:0;top:0;right:0;bottom:0}</style></head><body><div id="screen"></div><script type="module">${VIEWER_SCRIPT}</script></body></html>`;

export type LivePhase = "idle" | "connecting" | "live" | "lost" | "failed";

export interface LiveStatus {
  phase: LivePhase;
  message: string;
  httpStatus?: number;
}

export interface LiveViewHandle {
  sendKeys(keysyms: number[]): void;
  sendText(text: string): void;
  reconnect(): void;
}

interface LiveViewProps {
  session: Session;
  target: string;
  active: boolean;
  viewOnly: boolean;
  prepare?: () => Promise<unknown>;
  onStatus: (status: LiveStatus) => void;
  ref?: Ref<LiveViewHandle>;
}

interface Connection {
  socket: WebSocket | null;
  abort: AbortController | null;
  timer: ReturnType<typeof setTimeout> | null;
  phase: LivePhase;
  failure: string;
  failureStatus?: number;
}

const IDLE: Connection = { socket: null, abort: null, timer: null, phase: "idle", failure: "" };

function socketFailure(message: string): { text: string; status?: number } {
  const status = Number(/\b([45]\d\d)\b/.exec(message)?.[1]) || undefined;
  if (status === 401) return { text: "Viewer access expired. Try again.", status };
  if (status === 403) return { text: "This sign-in cannot open the computer.", status };
  if (status === 404) return { text: "Desktop not found.", status };
  if (status === 409 || status === 502 || status === 503) return { text: "The desktop is not available right now.", status };
  if (status) return { text: `The server refused the desktop connection (HTTP ${status}).`, status };
  return { text: "Could not reach the desktop." };
}

function isOwnPage(url: string, origin: string): boolean {
  if (url === "about:blank" || url.startsWith("data:")) return true;
  const base = origin.replace(/\/+$/, "");
  return url === base || url === `${base}/`;
}

export function LiveView({ session, target, active, viewOnly, prepare, onStatus, ref }: LiveViewProps) {
  const webView = useRef<WebViewHandle | null>(null);
  const [pageKey, setPageKey] = useState(0);
  const pageReady = useRef(false);
  const generation = useRef(0);
  const connection = useRef<Connection>({ ...IDLE });
  const latest = useRef({ session, target, active, viewOnly, prepare, onStatus });
  latest.current = { session, target, active, viewOnly, prepare, onStatus };

  const feed = useMemo(() => new PageFeed({ deliver: (script) => webView.current?.injectJavaScript(script) }), []);

  const report = useCallback((phase: LivePhase, message = "", httpStatus?: number) => {
    connection.current.phase = phase;
    latest.current.onStatus({ phase, message, ...(httpStatus ? { httpStatus } : {}) });
  }, []);

  const teardown = useCallback(() => {
    generation.current += 1;
    const { socket, abort, timer } = connection.current;
    connection.current = { ...IDLE };
    abort?.abort();
    if (timer) clearTimeout(timer);
    if (socket && socket.readyState !== WebSocket.CLOSED) socket.close();
    feed.command({ t: "stop" });
  }, [feed]);

  const fail = useCallback((mine: number, message: string, httpStatus?: number) => {
    if (generation.current !== mine) return;
    teardown();
    report("failed", message, httpStatus);
  }, [report, teardown]);

  const connect = useCallback(async () => {
    teardown();
    if (!latest.current.active) return;
    report("connecting");
    if (!pageReady.current) return;
    const mine = generation.current;
    const { session: current, target: desktop, prepare: before } = latest.current;
    const abort = new AbortController();
    connection.current.abort = abort;
    connection.current.timer = setTimeout(() => fail(mine, "The desktop did not answer. Try again."), CONNECT_TIMEOUT_MS);
    let password: string;
    try {
      if (before) await before();
      if (generation.current !== mine) return;
      password = await viewerPassword(current, desktop, abort.signal);
    } catch (cause) {
      fail(mine, errorText(cause), cause instanceof ApiError ? cause.status : undefined);
      return;
    }
    if (generation.current !== mine) return;
    const socket = new NativeWebSocket(viewerSocketUrl(current, desktop), undefined, {
      headers: { Authorization: `Bearer ${current.token}` },
    });
    socket.binaryType = "arraybuffer";
    connection.current.socket = socket;
    feed.command({ t: "start", session: mine, password, viewOnly: latest.current.viewOnly });
    socket.onopen = () => {
      if (generation.current === mine) feed.command({ t: "open", session: mine });
    };
    socket.onmessage = (event: MessageEvent) => {
      if (generation.current !== mine) return;
      const data: unknown = event.data;
      if (data instanceof ArrayBuffer) feed.data(mine, new Uint8Array(data));
    };
    socket.onerror = (event: Event) => {
      if (generation.current !== mine) return;
      const message = (event as Event & { message?: unknown }).message;
      const failure = socketFailure(typeof message === "string" ? message : "");
      connection.current.failure = failure.text;
      connection.current.failureStatus = failure.status;
      feed.command({ t: "error", session: mine });
    };
    socket.onclose = (event: CloseEvent) => {
      if (generation.current !== mine) return;
      connection.current.socket = null;
      feed.command({ t: "closed", session: mine, code: event.code || 1006, reason: event.reason || "" });
    };
  }, [fail, feed, report, teardown]);

  const receive = useCallback((event: PageEvent) => {
    if (event.t === "ready") {
      pageReady.current = true;
      feed.setReady(true);
      if (latest.current.active) void connect();
      return;
    }
    if (event.t === "problem") return;
    if (event.session !== generation.current) return;
    const { socket } = connection.current;
    switch (event.t) {
      case "send":
        if (socket?.readyState === WebSocket.OPEN) socket.send(decodeBase64(event.b));
        return;
      case "close":
        socket?.close();
        return;
      case "connected":
        if (connection.current.timer) clearTimeout(connection.current.timer);
        connection.current.timer = null;
        report("live");
        return;
      case "securityfailure":
        connection.current.failure = event.reason
          ? `The desktop refused the viewer: ${event.reason}`
          : "The desktop refused the viewer password.";
        return;
      case "disconnected": {
        const wasLive = connection.current.phase === "live";
        const { failure, failureStatus } = connection.current;
        teardown();
        if (wasLive) report("lost", "The connection to the desktop dropped.");
        else report("failed", failure || "Could not connect to the desktop.", failureStatus);
        return;
      }
    }
  }, [connect, feed, report, teardown]);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    const parsed = parsePageEvent(event.nativeEvent.data);
    if (parsed) receive(parsed);
  }, [receive]);

  const reloadPage = useCallback(() => {
    pageReady.current = false;
    feed.setReady(false);
    feed.clear();
    teardown();
    if (latest.current.active) report("connecting");
    setPageKey((key) => key + 1);
  }, [feed, report, teardown]);

  useEffect(() => {
    if (active) {
      void connect();
      return;
    }
    teardown();
    report("idle");
  }, [active, target, session.origin, session.token, connect, report, teardown]);

  useEffect(() => {
    feed.command({ t: "viewOnly", value: viewOnly });
  }, [feed, viewOnly]);

  useEffect(() => () => {
    teardown();
    feed.setReady(false);
    feed.clear();
  }, [feed, teardown]);

  useImperativeHandle(ref, () => ({
    sendKeys: (keysyms) => feed.command({ t: "keys", keysyms }),
    sendText: (text) => feed.command({ t: "text", text }),
    reconnect: () => void connect(),
  }), [connect, feed]);

  const allowLoad = useCallback(
    (request: ShouldStartLoadRequest) => isOwnPage(request.url, latest.current.session.origin),
    [],
  );

  return (
    <WebView
      key={pageKey}
      ref={webView}
      source={{ html: VIEWER_HTML, baseUrl: session.origin }}
      originWhitelist={ALL_ORIGINS}
      onShouldStartLoadWithRequest={allowLoad}
      onMessage={onMessage}
      onContentProcessDidTerminate={reloadPage}
      onRenderProcessGone={reloadPage}
      javaScriptEnabled
      domStorageEnabled={false}
      incognito
      cacheEnabled={false}
      setSupportMultipleWindows={false}
      javaScriptCanOpenWindowsAutomatically={false}
      allowsLinkPreview={false}
      textInteractionEnabled={false}
      hideKeyboardAccessoryView
      keyboardDisplayRequiresUserAction
      scrollEnabled={false}
      bounces={false}
      overScrollMode="never"
      automaticallyAdjustContentInsets={false}
      contentInsetAdjustmentBehavior="never"
      webviewDebuggingEnabled={__DEV__}
      style={liveStyles.webView}
      containerStyle={liveStyles.webView}
    />
  );
}

const liveStyles = StyleSheet.create({
  webView: { flex: 1, backgroundColor: "#000000" },
});
