import { useIsFocused } from "@react-navigation/native";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";

import { openBrowserLive, type BrowserControl, type BrowserFrame, type BrowserLive } from "../browser/live";
import { Button } from "../components/Buttons";
import { KeyboardAvoid } from "../components/KeyboardAvoid";
import { Screen } from "../components/Screen";
import type { ScreenProps } from "../navigation";
import { errorText, useBot, useSession } from "../store";
import { colors, styles } from "../theme";

const PAGE_WIDTH = 1024;
const SCROLL_STEP = 600;

/** The bot's built-in browser, live: watch it work, or take control to sign in to a site, then hand it back. */
export function BrowserScreen({ route, navigation }: ScreenProps<"Browser">) {
  const { botId, threadId } = route.params;
  const session = useSession();
  const bot = useBot(botId);
  const focused = useIsFocused();
  const { width: screenWidth } = useWindowDimensions();
  const live = useRef<BrowserLive | null>(null);
  const [frame, setFrame] = useState<BrowserFrame | null>(null);
  const [control, setControl] = useState<BrowserControl>({ held: false, owned: false });
  const [url, setUrl] = useState("");
  const [problem, setProblem] = useState("");
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    navigation.setOptions({ title: bot ? `${bot.name}'s browser` : "Browser" });
  }, [bot, navigation]);

  useEffect(() => {
    if (!session || !focused) return;
    setProblem("");
    const view = openBrowserLive(session, botId, threadId, { width: PAGE_WIDTH, height: Math.round(PAGE_WIDTH * 1.6) }, {
      frame: setFrame,
      control: setControl,
      url: setUrl,
      error: (message) => setProblem(message),
    });
    live.current = view;
    return () => {
      view.close();
      if (live.current === view) live.current = null;
    };
  }, [session, botId, threadId, focused]);

  const run = (action: (view: BrowserLive) => Promise<void>) => {
    const view = live.current;
    if (!view || busy) return;
    setBusy(true);
    action(view).catch((error: unknown) => setProblem(errorText(error))).finally(() => setBusy(false));
  };

  const shownWidth = screenWidth - 24;
  const shownHeight = frame ? (shownWidth * frame.height) / frame.width : shownWidth * 1.4;
  const toPage = (x: number, y: number) => (frame ? { x: (x * frame.width) / shownWidth, y: (y * frame.height) / shownHeight } : null);

  return (
    <Screen>
      <KeyboardAvoid>
        <View style={browserStyles.bar}>
          <Text style={[styles.muted, browserStyles.url]} numberOfLines={1}>{url || "Opening the bot's browser…"}</Text>
        </View>
        <Pressable
          accessibilityRole="image"
          accessibilityLabel={control.owned ? "Bot's browser page. Tap to click there." : "Bot's browser page"}
          disabled={!control.owned}
          onPress={(event) => {
            const at = toPage(event.nativeEvent.locationX, event.nativeEvent.locationY);
            if (at) run((view) => view.tap(at.x, at.y));
          }}
          style={[browserStyles.page, { width: shownWidth, height: shownHeight }, control.owned && browserStyles.controlling]}
        >
          {frame ? (
            <Image source={{ uri: `data:image/jpeg;base64,${frame.data}` }} style={{ width: shownWidth, height: shownHeight }} resizeMode="contain" />
          ) : (
            <View style={browserStyles.waiting}><ActivityIndicator color={colors.muted} /></View>
          )}
        </Pressable>
        {!!problem && <Text style={styles.error}>{problem}</Text>}
        <Text style={styles.muted}>
          {control.owned
            ? "You have the browser: tap the page to click, type below, then hand it back so the bot carries on."
            : control.held
              ? "You have this browser on another device."
              : "The bot works here. Take control to sign in to a site or help it past a step."}
        </Text>
        {control.owned && (
          <View style={browserStyles.typing}>
            <TextInput
              value={typed}
              onChangeText={setTyped}
              placeholder="Text to type into the page"
              placeholderTextColor={colors.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={browserStyles.input}
              onSubmitEditing={() => { const text = typed; setTyped(""); if (text) run((view) => view.type(text)); }}
            />
            <View style={browserStyles.row}>
              <Button label="Type" onPress={() => { const text = typed; setTyped(""); if (text) run((view) => view.type(text)); }} />
              <Button label="Enter" onPress={() => run((view) => view.key("Enter", 13))} />
              <Button label="⌫" accessibilityLabel="Backspace" onPress={() => run((view) => view.key("Backspace", 8))} />
              <Button label="Tab" onPress={() => run((view) => view.key("Tab", 9))} />
            </View>
            <View style={browserStyles.row}>
              <Button label="Scroll up" onPress={() => run((view) => view.scroll((frame?.width ?? PAGE_WIDTH) / 2, 200, -SCROLL_STEP))} />
              <Button label="Scroll down" onPress={() => run((view) => view.scroll((frame?.width ?? PAGE_WIDTH) / 2, 200, SCROLL_STEP))} />
              <Button label="Back" onPress={() => run((view) => view.back())} />
            </View>
          </View>
        )}
        <View style={browserStyles.row}>
          {control.owned
            ? <Button label="Hand back to the bot" primary loading={busy} onPress={() => run((view) => view.release())} />
            : <Button label="Take control" primary loading={busy} disabled={control.held} onPress={() => run((view) => view.take())} />}
          <Button label="Reload" onPress={() => run((view) => view.reload())} />
        </View>
      </KeyboardAvoid>
    </Screen>
  );
}

const browserStyles = StyleSheet.create({
  bar: { paddingVertical: 6 },
  url: { fontSize: 13 },
  page: { alignSelf: "center", borderRadius: 12, overflow: "hidden", backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border },
  controlling: { borderColor: colors.accent, borderWidth: 2 },
  waiting: { flex: 1, alignItems: "center", justifyContent: "center" },
  typing: { gap: 8, marginTop: 8 },
  input: { color: colors.text, backgroundColor: colors.raised, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: colors.border },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
});
