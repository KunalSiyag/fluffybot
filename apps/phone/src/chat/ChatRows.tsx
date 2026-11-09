import { memo, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Animated, Easing, Image, Pressable, StyleSheet, Text, View } from "react-native";
import { attachmentUrl, authHeaders } from "../api";
import { Mascot } from "../components/Avatar";
import { tap } from "../components/Buttons";
import { Icon } from "../components/Icon";
import { phrase, type LiveStatus, type Thought } from "../live";
import { Markdown } from "../markdown/Markdown";
import type { AttachedRef } from "../markdown/parse";
import { colors, fonts } from "../theme";
import { useBot } from "../store";
import type { Bot, Message, Session } from "../types";
import { formatDuration, stepIcon, stepTitle, type Speaker } from "./transcript";

function AuthImage({ session, path, size }: { session: Session; path: string; size: number }) {
  const [ratio, setRatio] = useState(1);
  const [failed, setFailed] = useState(false);
  const uri = attachmentUrl(session, path);
  if (failed) {
    return (
      <View style={[rowStyles.imageFallback, { width: size, height: size * 0.6 }]}>
        <Icon name="image-outline" size={26} color={colors.muted} />
      </View>
    );
  }
  return (
    <Image
      source={{ uri, headers: authHeaders(session) }}
      onLoad={(event) => {
        const { width, height } = event.nativeEvent.source;
        if (width && height) setRatio(width / height);
      }}
      onError={() => setFailed(true)}
      style={{ width: size, height: size / Math.max(0.5, Math.min(ratio, 2.2)), borderRadius: 18, backgroundColor: colors.surface }}
      resizeMode="cover"
    />
  );
}

function FileChip({ name }: { name: string }) {
  return (
    <View style={rowStyles.fileChip}>
      <Icon name="document-outline" size={18} color={colors.secondary} />
      <Text style={rowStyles.fileName} numberOfLines={1}>{name}</Text>
    </View>
  );
}

export function SpeakerLabel({ speaker }: { speaker: Speaker }) {
  const bot = useBot(speaker.botId);
  return (
    <View style={rowStyles.speaker}>
      <Mascot color={bot?.color ?? speaker.color} body={bot?.mascotBody} faceColor={bot?.mascotFaceColor} size={20} />
      <Text style={rowStyles.speakerName} numberOfLines={1}>{bot?.name ?? speaker.name}</Text>
    </View>
  );
}

const GOAL_STATUS: Record<string, string> = {
  working: "Working",
  completed: "Done",
  "needs-input": "Needs you",
  blocked: "Blocked",
  "limit-reached": "Turn limit reached",
  paused: "Paused",
  stopped: "Stopped",
  failed: "Failed",
};

export function GoalCard({ message }: { message: Message }) {
  const run = message.goalRun;
  if (!run) return null;
  const active = run.status === "working";
  return (
    <View style={rowStyles.goal}>
      <View style={rowStyles.goalHead}>
        {active ? <ActivityIndicator size="small" color={colors.accent} /> : <Icon name={run.status === "completed" ? "checkmark-circle" : "flag-outline"} size={18} color={run.status === "completed" ? colors.accent : colors.muted} />}
        <Text style={rowStyles.goalTitle}>Team goal · {GOAL_STATUS[run.status] ?? run.status}</Text>
        <Text style={rowStyles.goalTurns}>Turn {run.turnCount} of {run.maxTurns}</Text>
      </View>
      <Text style={rowStyles.goalText}>{run.goal}</Text>
      <Text style={rowStyles.goalMeta}>Led by {run.coordinatorName}{run.detail ? ` · ${run.detail}` : ""}</Text>
    </View>
  );
}

export const UserBubble = memo(function UserBubble({ session, text, attached, pending, senderName }: { session: Session; text: string; attached: AttachedRef[]; pending?: boolean; senderName?: string }) {
  return (
    <View style={rowStyles.userRow}>
      {!!senderName && <Text style={rowStyles.senderName}>{senderName}</Text>}
      {attached.map((file) => (file.kind === "image"
        ? <AuthImage key={file.path} session={session} path={file.path} size={220} />
        : <FileChip key={file.path} name={file.name} />))}
      {!!text && (
        <View style={[rowStyles.userBubble, pending && { opacity: 0.6 }]}>
          <Text selectable style={rowStyles.userText}>{text}</Text>
        </View>
      )}
    </View>
  );
});

export const BotBubble = memo(function BotBubble({ session, message }: { session: Session; message: Message }) {
  const images = (message.attachments ?? []).filter((attachment) => attachment.kind === "image");
  const files = (message.attachments ?? []).filter((attachment) => attachment.kind !== "image");
  return (
    <View style={rowStyles.botRow}>
      {images.map((image) => <AuthImage key={image.path} session={session} path={image.path} size={260} />)}
      {!!message.text?.trim() && (
        <View style={rowStyles.botBubble}>
          <Markdown text={message.text} />
        </View>
      )}
      {files.map((file) => (
        <FileChip key={file.path} name={("name" in file && file.name) || file.path.split("/").pop() || "file"} />
      ))}
    </View>
  );
});

function Cursor() {
  const opacity = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(opacity, { toValue: 0.15, duration: 520, useNativeDriver: true, easing: Easing.inOut(Easing.quad) }),
      Animated.timing(opacity, { toValue: 1, duration: 520, useNativeDriver: true, easing: Easing.inOut(Easing.quad) }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [opacity]);
  return <Animated.View style={[rowStyles.cursor, { opacity }]} />;
}

export function StreamingBubble({ text }: { text: string }) {
  return (
    <View style={rowStyles.botRow}>
      <View style={rowStyles.botBubble}>
        <Markdown text={text} />
        <Cursor />
      </View>
    </View>
  );
}

export function ThoughtRow({ thought, thinking }: { thought: Thought; thinking: boolean }) {
  const [open, setOpen] = useState(false);
  const seconds = thought.endedAt ? formatDuration(thought.endedAt - thought.startedAt) : null;
  const snippet = thought.text.trim().split("\n").filter(Boolean).slice(-1)[0] ?? "";
  return (
    <Pressable accessibilityRole="button" onPress={() => { tap(); setOpen(!open); }} style={rowStyles.thought}>
      <View style={rowStyles.thoughtHead}>
        {thinking ? <ActivityIndicator size="small" color={colors.muted} /> : <Icon name="sparkles-outline" size={16} color={colors.muted} />}
        <Text style={rowStyles.thoughtTitle}>{thinking ? "Thinking…" : seconds ? `Thought for ${seconds}` : "Thought"}</Text>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={15} color={colors.muted} />
      </View>
      {open ? (
        <Text selectable style={rowStyles.thoughtBody}>{thought.text.trim()}</Text>
      ) : thinking && snippet ? (
        <Text style={rowStyles.thoughtSnippet} numberOfLines={2}>{snippet}</Text>
      ) : null}
    </Pressable>
  );
}

function StepRow({ message, running }: { message: Message; running: boolean }) {
  const [open, setOpen] = useState(false);
  const tool = message.tool;
  const ok = tool?.ok;
  const detail = [tool?.input, tool?.output].filter(Boolean).join("\n\n");
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        disabled={!detail}
        onPress={() => { tap(); setOpen(!open); }}
        style={rowStyles.step}
      >
        <Icon name={stepIcon(message)} size={16} color={colors.muted} />
        <Text style={rowStyles.stepTitle} numberOfLines={open ? 4 : 1}>{stepTitle(message)}</Text>
        {ok === undefined ? (
          running ? <ActivityIndicator size="small" color={colors.muted} /> : null
        ) : ok ? (
          <Icon name="checkmark" size={16} color={colors.accent} />
        ) : (
          <Icon name="close" size={16} color={colors.danger} />
        )}
      </Pressable>
      {open && !!detail && (
        <Text selectable style={rowStyles.stepDetail} numberOfLines={30}>{detail}</Text>
      )}
    </View>
  );
}

export function WorkGroup({ steps, running, durationMs }: { steps: Message[]; running: boolean; durationMs: number | null }) {
  const [open, setOpen] = useState(false);
  const expanded = open || running;
  const failed = steps.filter((step) => step.tool?.ok === false).length;
  const title = running
    ? stepTitle(steps[steps.length - 1]!)
    : `Worked${durationMs ? ` for ${formatDuration(durationMs)}` : ""} · ${steps.length} ${steps.length === 1 ? "step" : "steps"}${failed ? ` · ${failed} failed` : ""}`;
  return (
    <View style={rowStyles.work}>
      <Pressable accessibilityRole="button" onPress={() => { tap(); setOpen(!open); }} style={rowStyles.workHead}>
        {running ? <ActivityIndicator size="small" color={colors.muted} /> : <Icon name="layers-outline" size={16} color={colors.muted} />}
        <Text style={rowStyles.workTitle} numberOfLines={1}>{title}</Text>
        {!running && <Icon name={open ? "chevron-up" : "chevron-down"} size={15} color={colors.muted} />}
      </Pressable>
      {expanded && (
        <View style={rowStyles.steps}>
          {steps.map((step) => <StepRow key={step.id} message={step} running={running} />)}
        </View>
      )}
    </View>
  );
}

export function NoticeRow({ tone, text }: { tone: "error" | "muted"; text: string }) {
  return (
    <View style={[rowStyles.notice, tone === "error" && rowStyles.noticeError]}>
      <Icon name={tone === "error" ? "alert-circle-outline" : "information-circle-outline"} size={16} color={tone === "error" ? colors.danger : colors.muted} />
      <Text style={[rowStyles.noticeText, tone === "error" && { color: colors.text }]}>{text}</Text>
    </View>
  );
}

export function DividerRow({ text }: { text: string }) {
  return (
    <View style={rowStyles.divider}>
      <View style={rowStyles.dividerLine} />
      <Text style={rowStyles.dividerText}>{text}</Text>
      <View style={rowStyles.dividerLine} />
    </View>
  );
}

function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

export function WorkingLine({ bot, status, startedAt, waking }: { bot: Bot; status: LiveStatus | null; startedAt: number | undefined; waking: string | null }) {
  const [now, setNow] = useState(Date.now());
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 0, duration: 700, useNativeDriver: true }),
    ]));
    loop.start();
    return () => { clearInterval(timer); loop.stop(); };
  }, [pulse]);
  const scale = pulse.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1.06] });
  const words = waking ?? phrase(status);
  return (
    <View style={rowStyles.working}>
      <Animated.View style={{ transform: [{ scale }] }}>
        <Mascot color={bot.color} body={bot.mascotBody} faceColor={bot.mascotFaceColor} size={26} />
      </Animated.View>
      <Text style={rowStyles.workingText} numberOfLines={1}>
        <Text style={rowStyles.workingLead}>Working</Text>
        {startedAt ? <Text style={rowStyles.workingClock}>{`  ${clock(now - startedAt)}`}</Text> : null}
        {words && words !== "Working" ? `  ·  ${words}` : ""}
      </Text>
    </View>
  );
}

const rowStyles = StyleSheet.create({
  speaker: { flexDirection: "row", alignItems: "center", gap: 7, marginBottom: -4, marginLeft: 4 },
  speakerName: { color: colors.secondary, fontSize: 13.5, fontWeight: "600" },
  senderName: { color: colors.muted, fontSize: 12.5, marginRight: 6 },
  goal: { backgroundColor: colors.surface, borderRadius: 20, padding: 14, gap: 6, marginRight: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff1a" },
  goalHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  goalTitle: { flex: 1, color: colors.text, fontSize: 15.5, fontWeight: "600" },
  goalTurns: { color: colors.muted, fontSize: 13 },
  goalText: { color: colors.secondary, fontSize: 15, lineHeight: 21 },
  goalMeta: { color: colors.muted, fontSize: 13 },
  userRow: { alignItems: "flex-end", gap: 6, paddingLeft: 48 },
  userBubble: { backgroundColor: colors.bubbleUser, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 11 },
  userText: { color: colors.text, fontSize: 17, lineHeight: 24 },
  botRow: { alignItems: "flex-start", gap: 8, paddingRight: 18 },
  botBubble: { backgroundColor: colors.bubbleBot, borderRadius: 24, paddingHorizontal: 18, paddingVertical: 14, maxWidth: "100%" },
  cursor: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.secondary, marginTop: 6 },
  imageFallback: { borderRadius: 18, backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  fileChip: { flexDirection: "row", alignItems: "center", gap: 8, backgroundColor: colors.surface, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, maxWidth: 260 },
  fileName: { color: colors.text, fontSize: 15, flexShrink: 1 },
  thought: { paddingHorizontal: 6, paddingVertical: 4, gap: 6 },
  thoughtHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  thoughtTitle: { color: colors.muted, fontSize: 15, fontWeight: "500" },
  thoughtSnippet: { color: colors.faint, fontSize: 14, lineHeight: 20, marginLeft: 26 },
  thoughtBody: { color: colors.muted, fontSize: 14.5, lineHeight: 21, marginLeft: 26, borderLeftWidth: 2, borderLeftColor: colors.border, paddingLeft: 10 },
  work: { backgroundColor: "#1d1d1d", borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: "#ffffff12", overflow: "hidden", marginRight: 18 },
  workHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
  workTitle: { flex: 1, color: colors.secondary, fontSize: 15 },
  steps: { paddingHorizontal: 14, paddingBottom: 10, gap: 2 },
  step: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7 },
  stepTitle: { flex: 1, color: colors.muted, fontSize: 14.5, fontFamily: undefined },
  stepDetail: { color: colors.muted, fontFamily: fonts.mono, fontSize: 12.5, lineHeight: 18, backgroundColor: colors.code, borderRadius: 10, padding: 10, marginBottom: 6 },
  notice: { flexDirection: "row", gap: 8, alignItems: "flex-start", paddingHorizontal: 6, paddingVertical: 4 },
  noticeError: { backgroundColor: "#3a1f22", borderRadius: 14, padding: 12 },
  noticeText: { flex: 1, color: colors.muted, fontSize: 14.5, lineHeight: 20 },
  divider: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: colors.border },
  dividerText: { color: colors.muted, fontSize: 12.5 },
  working: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 4, paddingVertical: 6 },
  workingText: { flex: 1, color: colors.muted, fontSize: 15 },
  workingLead: { color: colors.secondary, fontWeight: "600" },
  workingClock: { color: colors.muted, fontVariant: ["tabular-nums"] },
});
