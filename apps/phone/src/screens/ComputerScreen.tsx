import { useIsFocused } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ApiError, patchBot } from "../api";
import { closeComputerViewer, joinComputer, loadControl, provisionComputer, sleepComputer } from "../api-computer";
import { Button, CircleButton, tap } from "../components/Buttons";
import { Icon, type IconName } from "../components/Icon";
import { EmptyState, Group, Row } from "../components/List";
import { Screen } from "../components/Screen";
import { giveBackControl, releaseLease, releaseStaleLease, takeControl } from "../computer/control";
import type { ComputerDetail, ComputerState } from "../computer/describe";
import { useAppForeground, useElapsedSeconds } from "../computer/hooks";
import { LiveView, type LiveStatus, type LiveViewHandle } from "../computer/LiveView";
import { KEYSYM } from "../computer/protocol";
import { lastSnapshot, useSnapshots, type Snapshot } from "../computer/snapshots";
import { markComputerStarting, refreshComputerStatus, useComputerEntry, useComputerStatus } from "../computer/status";
import { TitleHeader } from "../computer/TitleHeader";
import type { ScreenProps } from "../navigation";
import { errorText, mergeBot, useBot, useSession } from "../store";
import { colors, styles } from "../theme";
import type { Bot, Session } from "../types";

type Control = { phase: "off" } | { phase: "taking" } | { phase: "on"; leaseId: string | null } | { phase: "releasing" };
type Pending = "setup" | "wake" | "sleep" | null;

const FORBIDDEN_TEXT = "Open the computer from a phone signed in with your GMI key.";
const PENDING_LABELS: Record<Exclude<Pending, null>, string> = { setup: "Setting up…", wake: "Waking…", sleep: "Going to sleep…" };

function stateDot(state: ComputerState, busy: boolean): string {
  switch (state) {
    case "ready":
      return busy ? colors.warning : colors.accent;
    case "starting":
      return colors.warning;
    case "error":
      return colors.danger;
    default:
      return colors.faint;
  }
}

export function ComputerScreen({ route }: ScreenProps<"Computer">) {
  const { botId } = route.params;
  const bot = useBot(botId);
  const session = useSession();
  if (!bot || !session) {
    return (
      <Screen wide>
        <TitleHeader title="Computer" />
        <EmptyState icon="alert-circle-outline" title="This bot is no longer here" />
      </Screen>
    );
  }
  return <ComputerView bot={bot} session={session} />;
}

function ComputerView({ bot, session }: { bot: Bot; session: Session }) {
  const botId = bot.id;
  const status = useComputerStatus(botId);
  const entry = useComputerEntry(botId);
  const detail = entry.detail;
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const visible = focused && foreground;
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<"live" | "snapshot">("live");
  const [live, setLive] = useState<LiveStatus>({ phase: "idle", message: "" });
  const [control, setControl] = useState<Control>({ phase: "off" });
  const [heldElsewhere, setHeldElsewhere] = useState(false);
  const [pending, setPending] = useState<Pending>(null);
  const [pendingSince, setPendingSince] = useState<number | null>(null);
  const [startingSince, setStartingSince] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const liveView = useRef<LiveViewHandle>(null);
  const retriedAfterDrop = useRef(false);
  const controlRef = useRef(control);
  controlRef.current = control;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const state = detail?.state;
  const ready = state === "ready";
  const liveTarget = ready && detail?.desktopAvailable ? detail.viewerTarget : null;
  const showLive = Boolean(liveTarget) && mode === "live";
  const inControl = control.phase === "on";
  const busy = Boolean(bot.busy);

  useEffect(() => {
    let alive = true;
    void releaseStaleLease(session, botId).then(() => loadControl(session, botId)).then(
      (snapshot) => alive && setHeldElsewhere(snapshot.held),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [botId, session]);

  useEffect(() => {
    if (state === "starting") setStartingSince((since) => since ?? Date.now());
    else setStartingSince(null);
  }, [state]);

  const leave = useCallback(() => {
    const current = controlRef.current;
    if (current.phase !== "on") return;
    setControl({ phase: "off" });
    setKeyboardOpen(false);
    if (current.leaseId) void releaseLease(sessionRef.current, botId, current.leaseId);
  }, [botId]);

  useEffect(() => {
    if (control.phase !== "on") return;
    if (visible && showLive && live.phase === "live") return;
    leave();
  }, [control.phase, visible, showLive, live.phase, leave]);

  useEffect(() => () => {
    const current = controlRef.current;
    if (current.phase === "on" && current.leaseId) void releaseLease(sessionRef.current, botId, current.leaseId);
    void closeComputerViewer(sessionRef.current, botId);
  }, [botId]);

  const onLiveStatus = useCallback((next: LiveStatus) => {
    setLive(next);
    if (next.phase === "live") {
      retriedAfterDrop.current = false;
      setNotice("");
      return;
    }
    if (next.phase === "lost" && !retriedAfterDrop.current) {
      retriedAfterDrop.current = true;
      setTimeout(() => liveView.current?.reconnect(), 1500);
      return;
    }
    if (next.phase === "failed") {
      if (next.httpStatus === 404) {
        setMode("snapshot");
        setNotice("Live view isn't available for this computer, so it shows snapshots instead.");
      } else if (next.httpStatus === 403) {
        setNotice(FORBIDDEN_TEXT);
      }
      void refreshComputerStatus(botId);
    }
  }, [botId]);

  const take = async () => {
    if (control.phase !== "off") return;
    setControl({ phase: "taking" });
    setNotice("");
    try {
      const held = await takeControl(session, botId);
      if (!visibleRef.current) {
        if (held.leaseId) void releaseLease(session, botId, held.leaseId);
        setControl({ phase: "off" });
        return;
      }
      setControl({ phase: "on", leaseId: held.leaseId });
      setHeldElsewhere(false);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    } catch (cause) {
      setControl({ phase: "off" });
      setNotice(errorText(cause));
    }
  };

  const giveBack = async () => {
    const leaseId = control.phase === "on" ? control.leaseId : null;
    setControl({ phase: "releasing" });
    setKeyboardOpen(false);
    try {
      await giveBackControl(session, botId, leaseId);
      setHeldElsewhere(false);
    } catch (cause) {
      setNotice(errorText(cause));
    } finally {
      setControl({ phase: "off" });
    }
  };

  const runLifecycle = async (kind: Exclude<Pending, null>, work: () => Promise<unknown>) => {
    setPending(kind);
    setPendingSince(Date.now());
    setNotice("");
    try {
      await work();
    } catch (cause) {
      setNotice(cause instanceof ApiError
        ? cause.message
        : "Lost touch with the server while it worked on the computer. Checking again…");
    } finally {
      setPending(null);
      setPendingSince(null);
      await refreshComputerStatus(botId);
    }
  };

  const wake = () => runLifecycle("wake", async () => {
    markComputerStarting(botId);
    await joinComputer(session, bot);
  });

  const setUp = () => {
    const run = () => runLifecycle("setup", async () => {
      if (bot.computer !== "cloud") mergeBot(await patchBot(session, botId, { computer: "cloud" }));
      await provisionComputer(session, botId);
    });
    if (bot.computer === "cloud") {
      void run();
      return;
    }
    Alert.alert(
      "Use a cloud computer?",
      `${bot.name} will do its computer work on its own cloud computer, which sleeps when it is idle.`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Set up", onPress: () => void run() },
      ],
    );
  };

  const putToSleep = () => {
    Alert.alert("Put the computer to sleep?", "Its desktop closes until it is woken again.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sleep",
        style: "destructive",
        onPress: () => {
          leave();
          void runLifecycle("sleep", () => sleepComputer(session, botId));
        },
      },
    ]);
  };

  const subtitle = inControl
    ? "You're in control"
    : pending ? PENDING_LABELS[pending] : entry.loading && !detail ? "Checking…" : status.label;
  const dot = inControl ? colors.lime : state ? stateDot(state, busy) : undefined;

  const menuItems: Array<{ title: string; icon: IconName; onPress: () => void; destructive?: boolean }> = [];
  if (liveTarget) {
    menuItems.push(mode === "live"
      ? { title: "Show snapshots", icon: "images-outline", onPress: () => setMode("snapshot") }
      : { title: "Show live view", icon: "videocam-outline", onPress: () => { setNotice(""); setMode("live"); } });
  }
  if (showLive) menuItems.push({ title: "Reconnect", icon: "refresh", onPress: () => liveView.current?.reconnect() });
  menuItems.push({ title: "Check status", icon: "pulse-outline", onPress: status.refresh });
  if (heldElsewhere && !inControl) menuItems.push({ title: "Release control held elsewhere", icon: "hand-left-outline", onPress: () => void giveBack() });
  if (ready && detail?.manageable && !busy) {
    menuItems.push({ title: "Put computer to sleep", icon: "moon-outline", onPress: putToSleep, destructive: true });
  }

  const elapsed = useElapsedSeconds(pendingSince ?? startingSince);

  let body: ReactNode;
  if (entry.forbidden) {
    body = <Centered><EmptyState icon="lock-closed-outline" title="Computer unavailable" body={FORBIDDEN_TEXT} /></Centered>;
  } else if (!detail) {
    body = entry.error
      ? <Centered><EmptyState icon="cloud-offline-outline" title="Couldn't check the computer" body={entry.error} /><Button label="Try again" onPress={status.refresh} /></Centered>
      : <Centered><ActivityIndicator color={colors.muted} /><Text style={styles.muted}>Checking the computer…</Text></Centered>;
  } else if (detail.state === "ready") {
    body = (
      <ReadyStage
        bot={bot}
        session={session}
        detail={detail}
        liveTarget={liveTarget}
        showLive={showLive}
        visible={visible}
        live={live}
        control={control}
        heldElsewhere={heldElsewhere}
        keyboardOpen={keyboardOpen}
        bottomInset={insets.bottom}
        liveView={liveView}
        onLiveStatus={onLiveStatus}
        onTake={() => void take()}
        onGiveBack={() => void giveBack()}
        onToggleKeyboard={() => setKeyboardOpen((open) => !open)}
        onUseLive={() => { setNotice(""); setMode("live"); }}
        onUseSnapshots={() => setMode("snapshot")}
      />
    );
  } else {
    body = (
      <IdleStage
        bot={bot}
        detail={detail}
        pending={pending}
        elapsed={elapsed}
        onWake={() => void wake()}
        onSetUp={setUp}
        onRefresh={status.refresh}
      />
    );
  }

  return (
    <Screen wide>
      <TitleHeader
        title={bot.name}
        subtitle={subtitle || undefined}
        dot={dot}
        right={menuItems.length > 0 && !entry.forbidden
          ? <CircleButton icon="ellipsis-horizontal" accessibilityLabel="Computer options" onPress={() => setMenuOpen(true)} />
          : undefined}
      />
      {!!notice && (
        <Pressable accessibilityRole="button" accessibilityLabel="Dismiss message" onPress={() => setNotice("")} style={computerStyles.notice}>
          <Icon name="information-circle-outline" size={18} color={colors.warning} />
          <Text style={computerStyles.noticeText}>{notice}</Text>
        </Pressable>
      )}
      <KeyboardAvoidingView style={computerStyles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        {body}
      </KeyboardAvoidingView>
      <OptionsMenu
        open={menuOpen}
        items={menuItems}
        bottomInset={insets.bottom}
        onClose={() => setMenuOpen(false)}
      />
    </Screen>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <View style={computerStyles.centered}>{children}</View>;
}

function IdleStage({
  bot,
  detail,
  pending,
  elapsed,
  onWake,
  onSetUp,
  onRefresh,
}: {
  bot: Bot;
  detail: ComputerDetail;
  pending: Pending;
  elapsed: number;
  onWake: () => void;
  onSetUp: () => void;
  onRefresh: () => void;
}) {
  const previous = lastSnapshot(bot.id);
  const waking = pending === "wake" || detail.state === "starting";

  if (detail.state === "none") {
    if (detail.setup === "unconfigured") {
      return (
        <Centered>
          <EmptyState icon="cloud-offline-outline" title="Cloud computers are off" body="This Dotbox server has no cloud computer provider set up." />
        </Centered>
      );
    }
    if (!detail.manageable) {
      return (
        <Centered>
          <EmptyState icon="desktop-outline" title="No computer yet" body={`${bot.name}'s computer has not been created.`} />
          <Button label="Check again" onPress={onRefresh} />
        </Centered>
      );
    }
    const settingUp = pending === "setup";
    return (
      <Centered>
        <EmptyState
          icon="desktop-outline"
          title="No computer yet"
          body={settingUp
            ? `Setting up… ${elapsed}s. This can take a couple of minutes.`
            : `${detail.setup === "not-cloud" ? `${bot.name} isn't using a cloud computer. ` : ""}Set one up to watch ${bot.name} work and step in when it needs you.`}
        />
        <Button label="Set up computer" primary loading={settingUp} onPress={onSetUp} style={computerStyles.wideButton} />
      </Centered>
    );
  }

  return (
    <View style={computerStyles.flex}>
      <View style={[computerStyles.stage, computerStyles.stageCard]}>
        {previous && <Image source={{ uri: previous.uri }} style={computerStyles.dimmedFrame} resizeMode="contain" blurRadius={2} />}
        <View style={computerStyles.overlay}>
          {waking ? (
            <>
              <ActivityIndicator size="large" color={colors.text} />
              <Text style={computerStyles.overlayTitle}>{pending === "wake" ? "Waking the computer…" : "Starting the computer…"}</Text>
              <Text style={computerStyles.overlayBody}>{elapsed > 0 ? `${elapsed}s · ` : ""}This can take up to a minute and a half.</Text>
            </>
          ) : detail.state === "asleep" ? (
            <>
              <Icon name="moon-outline" size={34} color={colors.secondary} />
              <Text style={computerStyles.overlayTitle}>Asleep</Text>
              <Text style={computerStyles.overlayBody}>
                {detail.manageable
                  ? `Wake it to watch ${bot.name} work or take control.`
                  : detail.teamComputer ? `${detail.teamComputer.name} wakes when a bot on the team needs it.` : "It wakes when the bot needs it."}
              </Text>
              {detail.manageable && <Button label="Wake computer" primary onPress={onWake} style={computerStyles.wideButton} />}
            </>
          ) : (
            <>
              <Icon name="warning-outline" size={34} color={colors.danger} />
              <Text style={computerStyles.overlayTitle}>The computer has a problem</Text>
              {!!detail.problem && <Text style={computerStyles.overlayBody}>{detail.problem}</Text>}
              <View style={computerStyles.buttonRow}>
                {detail.manageable && <Button label="Wake computer" primary onPress={onWake} />}
                <Button label="Check again" onPress={onRefresh} />
              </View>
            </>
          )}
        </View>
      </View>
    </View>
  );
}

interface ReadyStageProps {
  bot: Bot;
  session: Session;
  detail: ComputerDetail;
  liveTarget: string | null;
  showLive: boolean;
  visible: boolean;
  live: LiveStatus;
  control: Control;
  heldElsewhere: boolean;
  keyboardOpen: boolean;
  bottomInset: number;
  liveView: RefObject<LiveViewHandle | null>;
  onLiveStatus: (status: LiveStatus) => void;
  onTake: () => void;
  onGiveBack: () => void;
  onToggleKeyboard: () => void;
  onUseLive: () => void;
  onUseSnapshots: () => void;
}

function ReadyStage(props: ReadyStageProps) {
  const { bot, session, detail, liveTarget, showLive, visible, live, control, heldElsewhere, keyboardOpen, bottomInset, liveView } = props;
  const inControl = control.phase === "on";
  const snapshots = useSnapshots(bot.id, visible && !showLive);
  const prepare = useCallback(() => joinComputer(session, bot), [session, bot]);
  const bar = { paddingBottom: Math.max(bottomInset, 12) };

  useEffect(() => {
    if (snapshots.error) void refreshComputerStatus(bot.id);
  }, [snapshots.error, bot.id]);

  if (!showLive || !liveTarget) {
    return (
      <View style={computerStyles.flex}>
        <SnapshotView snapshot={snapshots.snapshot} error={snapshots.error} />
        {!liveTarget && (
          <Text style={computerStyles.caption}>
            {detail.desktopAvailable ? "Live view needs this bot set to a cloud computer." : "The desktop isn't available yet, so this shows snapshots."}
          </Text>
        )}
        <View style={[computerStyles.bar, bar]}>
          {liveTarget
            ? <Button label="Live view" primary onPress={props.onUseLive} style={computerStyles.flex} />
            : <View style={computerStyles.flex} />}
          <CircleButton icon="refresh" accessibilityLabel="Refresh snapshot" onPress={snapshots.refresh} />
        </View>
      </View>
    );
  }

  const failed = live.phase === "failed" || live.phase === "lost";
  return (
    <View style={computerStyles.flex}>
      <View style={computerStyles.stage}>
        <LiveView
          ref={liveView}
          session={session}
          target={liveTarget}
          active={visible}
          viewOnly={!inControl}
          prepare={detail.backend === "vps" ? prepare : undefined}
          onStatus={props.onLiveStatus}
        />
        {(live.phase === "connecting" || live.phase === "idle") && (
          <View style={computerStyles.overlay} pointerEvents="none">
            <ActivityIndicator size="large" color={colors.text} />
            <Text style={computerStyles.overlayBody}>Connecting to the desktop…</Text>
          </View>
        )}
        {failed && (
          <View style={computerStyles.overlay}>
            <Icon name={live.phase === "lost" ? "cloud-offline-outline" : "warning-outline"} size={30} color={colors.secondary} />
            <Text style={computerStyles.overlayTitle}>{live.phase === "lost" ? "Disconnected" : "Couldn't connect"}</Text>
            {!!live.message && <Text style={computerStyles.overlayBody}>{live.message}</Text>}
            <View style={computerStyles.buttonRow}>
              <Button label="Reconnect" primary onPress={() => liveView.current?.reconnect()} />
              <Button label="Snapshots" onPress={props.onUseSnapshots} />
            </View>
          </View>
        )}
        {inControl && (
          <View style={computerStyles.pill} pointerEvents="none">
            <View style={[computerStyles.pillDot, { backgroundColor: colors.lime }]} />
            <Text style={computerStyles.pillText}>You're in control — the bot is paused</Text>
          </View>
        )}
        {!inControl && heldElsewhere && (
          <View style={computerStyles.pill} pointerEvents="none">
            <View style={[computerStyles.pillDot, { backgroundColor: colors.warning }]} />
            <Text style={computerStyles.pillText}>Control is held on another device — the bot is paused</Text>
          </View>
        )}
      </View>
      {inControl && keyboardOpen && <KeyboardPanel liveView={liveView} />}
      <View style={[computerStyles.bar, keyboardOpen && inControl ? computerStyles.barTight : bar]}>
        {inControl || control.phase === "releasing" ? (
          <Button label="Give back" primary loading={control.phase === "releasing"} onPress={props.onGiveBack} style={computerStyles.flex} />
        ) : (
          <Button
            label="Take control"
            primary
            loading={control.phase === "taking"}
            disabled={live.phase !== "live"}
            onPress={props.onTake}
            style={computerStyles.flex}
          />
        )}
        <CircleButton
          icon={keyboardOpen && inControl ? "chevron-down" : "keypad-outline"}
          accessibilityLabel={keyboardOpen && inControl ? "Hide keyboard" : "Show keyboard"}
          disabled={!inControl}
          onPress={props.onToggleKeyboard}
        />
        <CircleButton icon="refresh" accessibilityLabel="Reconnect" onPress={() => liveView.current?.reconnect()} />
      </View>
    </View>
  );
}

function SnapshotView({ snapshot, error }: { snapshot: Snapshot | null; error: string }) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  const age = useElapsedSeconds(snapshot?.at ?? null);
  return (
    <View style={computerStyles.stage} onLayout={(event) => setSize(event.nativeEvent.layout)}>
      {snapshot ? (
        <ScrollView
          style={computerStyles.flex}
          contentContainerStyle={computerStyles.zoomContent}
          maximumZoomScale={4}
          minimumZoomScale={1}
          centerContent
          bouncesZoom
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
        >
          <Image source={{ uri: snapshot.uri }} style={{ width: size.width, height: size.height }} resizeMode="contain" />
        </ScrollView>
      ) : (
        <View style={computerStyles.overlay}>
          {error ? (
            <>
              <Icon name="image-outline" size={30} color={colors.secondary} />
              <Text style={computerStyles.overlayBody}>{error}</Text>
            </>
          ) : (
            <>
              <ActivityIndicator color={colors.text} />
              <Text style={computerStyles.overlayBody}>Taking a snapshot…</Text>
            </>
          )}
        </View>
      )}
      {snapshot && (
        <View style={computerStyles.pill} pointerEvents="none">
          <Text style={computerStyles.pillText}>{error ? `Snapshot from ${age}s ago · ${error}` : `Snapshot · ${age}s ago`}</Text>
        </View>
      )}
    </View>
  );
}

const KEYS: Array<{ label: string; keysyms: number[] }> = [
  { label: "esc", keysyms: [KEYSYM.Escape] },
  { label: "tab", keysyms: [KEYSYM.Tab] },
  { label: "enter", keysyms: [KEYSYM.Return] },
  { label: "⌫", keysyms: [KEYSYM.BackSpace] },
  { label: "←", keysyms: [KEYSYM.Left] },
  { label: "↑", keysyms: [KEYSYM.Up] },
  { label: "↓", keysyms: [KEYSYM.Down] },
  { label: "→", keysyms: [KEYSYM.Right] },
  { label: "ctrl C", keysyms: [KEYSYM.Control, 0x63] },
  { label: "ctrl V", keysyms: [KEYSYM.Control, 0x76] },
  { label: "ctrl A", keysyms: [KEYSYM.Control, 0x61] },
  { label: "ctrl L", keysyms: [KEYSYM.Control, 0x6c] },
  { label: "del", keysyms: [KEYSYM.Delete] },
];

function KeyboardPanel({ liveView }: { liveView: RefObject<LiveViewHandle | null> }) {
  const [text, setText] = useState("");
  const [secret, setSecret] = useState(false);

  const send = (withEnter: boolean) => {
    if (text) liveView.current?.sendText(text);
    if (withEnter) liveView.current?.sendKeys([KEYSYM.Return]);
    setText("");
  };

  return (
    <View style={computerStyles.keyboard}>
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={computerStyles.keys}>
        {KEYS.map((key) => (
          <Pressable
            key={key.label}
            accessibilityRole="button"
            accessibilityLabel={`Press ${key.label}`}
            onPress={() => {
              tap();
              liveView.current?.sendKeys(key.keysyms);
            }}
            style={({ pressed }) => [computerStyles.key, pressed && { backgroundColor: colors.pressed }]}
          >
            <Text style={computerStyles.keyText}>{key.label}</Text>
          </Pressable>
        ))}
      </ScrollView>
      <View style={computerStyles.inputRow}>
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder="Type, then send to the computer"
          placeholderTextColor={colors.faint}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          secureTextEntry={secret}
          returnKeyType="go"
          submitBehavior="submit"
          onSubmitEditing={() => send(true)}
          style={[styles.input, computerStyles.input]}
        />
        <CircleButton
          icon={secret ? "eye-off-outline" : "eye-outline"}
          accessibilityLabel={secret ? "Show typed text" : "Hide typed text"}
          size={42}
          iconSize={20}
          onPress={() => setSecret((value) => !value)}
        />
        <CircleButton icon="arrow-up" accessibilityLabel="Type this text" size={42} iconSize={20} disabled={!text} onPress={() => send(false)} />
      </View>
    </View>
  );
}

function OptionsMenu({
  open,
  items,
  bottomInset,
  onClose,
}: {
  open: boolean;
  items: Array<{ title: string; icon: IconName; onPress: () => void; destructive?: boolean }>;
  bottomInset: number;
  onClose: () => void;
}) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable accessibilityLabel="Close options" style={computerStyles.backdrop} onPress={onClose}>
        <View style={[computerStyles.sheet, { paddingBottom: Math.max(bottomInset, 16) }]}>
          <Group>
            {items.map((item) => (
              <Row
                key={item.title}
                title={item.title}
                icon={item.icon}
                destructive={item.destructive}
                chevron={false}
                onPress={() => {
                  onClose();
                  item.onPress();
                }}
              />
            ))}
          </Group>
          <Button label="Cancel" onPress={onClose} style={computerStyles.cancel} />
        </View>
      </Pressable>
    </Modal>
  );
}

const FILL = { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 } as const;

const computerStyles = StyleSheet.create({
  flex: { flex: 1 },
  centered: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 },
  wideButton: { minWidth: 200, marginTop: 4 },
  notice: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    backgroundColor: colors.surface,
  },
  noticeText: { flex: 1, color: colors.secondary, fontSize: 14, lineHeight: 19 },
  stage: { flex: 1, backgroundColor: "#000000", overflow: "hidden" },
  stageCard: { marginHorizontal: 12, marginBottom: 24, borderRadius: 22 },
  dimmedFrame: { ...FILL, opacity: 0.35 },
  overlay: {
    ...FILL,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    gap: 10,
    backgroundColor: "#000000b3",
  },
  overlayTitle: { color: colors.text, fontSize: 19, fontWeight: "700", textAlign: "center" },
  overlayBody: { color: colors.secondary, fontSize: 15, lineHeight: 21, textAlign: "center" },
  buttonRow: { flexDirection: "row", gap: 10, marginTop: 6 },
  caption: { color: colors.muted, fontSize: 13, textAlign: "center", paddingHorizontal: 24, paddingTop: 10 },
  zoomContent: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  pill: {
    position: "absolute",
    top: 12,
    alignSelf: "center",
    maxWidth: "92%",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: "#161616e6",
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ffffff22",
  },
  pillDot: { width: 8, height: 8, borderRadius: 4 },
  pillText: { color: colors.text, fontSize: 13, fontWeight: "600", flexShrink: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 12 },
  barTight: { paddingBottom: 10 },
  keyboard: { paddingTop: 10, gap: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.hairline },
  keys: { paddingHorizontal: 16, gap: 8 },
  key: {
    minWidth: 46,
    height: 38,
    paddingHorizontal: 12,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.raised,
  },
  keyText: { color: colors.text, fontSize: 14, fontWeight: "600" },
  inputRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16 },
  input: { flex: 1, paddingVertical: 11 },
  backdrop: { flex: 1, justifyContent: "flex-end", backgroundColor: "#00000080" },
  sheet: { paddingHorizontal: 12, gap: 10 },
  cancel: { borderRadius: 22 },
});
