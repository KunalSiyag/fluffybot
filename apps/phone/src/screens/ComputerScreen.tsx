import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import WebViewImpl from "react-native-webview";
import type { WebViewProps } from "react-native-webview";
import type { WebViewErrorEvent, WebViewHttpErrorEvent } from "react-native-webview/lib/WebViewTypes";
import { ApiError, createLiveViewCode } from "../api";
import { Button } from "../components/Buttons";
import { colors, styles } from "../theme";
import type { Bot, Session } from "../types";

// react-native-webview 14 types its default export as WebView<P = undefined>, which collapses its props to never.
const WebView = WebViewImpl as unknown as React.ComponentType<WebViewProps & { ref?: React.Ref<WebViewHandle | null> }>;
type WebViewHandle = { injectJavaScript(script: string): void };

type Phase = "preparing" | "bootstrap" | "desktop";

export function ComputerScreen({ session, bot, onBack }: { session: Session; bot: Bot; onBack: () => void }) {
  const [phase, setPhase] = useState<Phase>("preparing");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [viewerReady, setViewerReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const webView = useRef<WebViewHandle>(null);
  const viewerUrl = `${session.origin}/desktop-viewer#target=cloud/${encodeURIComponent(bot.id)}&threadId=${encodeURIComponent(bot.threadId)}`;

  useEffect(() => {
    let cancelled = false;
    setPhase("preparing");
    setViewerReady(false);
    setError("");
    void createLiveViewCode(session)
      .then((nextCode) => {
        if (cancelled) return;
        setCode(nextCode);
        setPhase("bootstrap");
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setError(cause instanceof ApiError && cause.status === 403
          ? "This sign-in cannot open the computer view."
          : cause instanceof Error ? cause.message : String(cause));
      });
    return () => { cancelled = true; };
  }, [session, attempt]);

  const bootstrap = useCallback(() => {
    if (!code) return;
    const script = `
      fetch("/api/auth/pair", {
        method: "POST",
        headers: {"content-type": "application/json"},
        body: JSON.stringify({code: ${JSON.stringify(code)}, cookie: true, label: "Phone live view"})
      }).then(async response => {
        const body = await response.text();
        window.ReactNativeWebView.postMessage(JSON.stringify({ok: response.ok, body}));
      }).catch(error => {
        window.ReactNativeWebView.postMessage(JSON.stringify({ok: false, body: String(error)}));
      });
      true;
    `;
    webView.current?.injectJavaScript(script);
  }, [code]);

  const failed = (event: WebViewErrorEvent | WebViewHttpErrorEvent) => {
    const status = "statusCode" in event.nativeEvent ? `HTTP ${event.nativeEvent.statusCode}` : "a network error";
    setError(event.nativeEvent.description || `The computer view returned ${status}.`);
  };

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>{bot.name}’s computer</Text>
          <Text style={styles.subtitle}>Live cloud desktop</Text>
        </View>
        <Button label="Back" accessibilityLabel="Back to bot details" onPress={onBack} style={computerStyles.back} />
      </View>
      <View style={computerStyles.viewer}>
        {phase !== "preparing" && (
          <WebView
            ref={webView}
            source={{ uri: phase === "bootstrap" ? `${session.origin}/pair` : viewerUrl }}
            javaScriptEnabled
            domStorageEnabled
            onLoadEnd={() => {
              if (phase === "bootstrap") bootstrap();
              else setViewerReady(true);
            }}
            onMessage={(event) => {
              try {
                const result = JSON.parse(event.nativeEvent.data) as { ok: boolean; body: string };
                if (result.ok) setPhase("desktop");
                else setError(result.body || "The computer view could not be authorized.");
              } catch {
                setError("The computer view returned an unreadable sign-in response.");
              }
            }}
            onError={failed}
            onHttpError={failed}
            style={computerStyles.webView}
          />
        )}
        {(phase !== "desktop" || !viewerReady) && !error && (
          <View style={[StyleSheet.absoluteFill, computerStyles.loading]}>
            <ActivityIndicator size="large" color={colors.accent} />
            <Text style={styles.muted}>Connecting to the cloud computer…</Text>
          </View>
        )}
        {!!error && (
          <View style={[StyleSheet.absoluteFill, computerStyles.loading]}>
            <Text style={[styles.error, computerStyles.error]}>{error}</Text>
            <Button label="Retry" primary onPress={() => setAttempt((value) => value + 1)} />
          </View>
        )}
      </View>
    </View>
  );
}

const computerStyles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: colors.background },
  webView: { flex: 1, backgroundColor: colors.background },
  loading: { alignItems: "center", justifyContent: "center", padding: 28, gap: 18, backgroundColor: colors.background },
  error: { textAlign: "center" },
  back: { paddingVertical: 9, paddingHorizontal: 12 },
});
