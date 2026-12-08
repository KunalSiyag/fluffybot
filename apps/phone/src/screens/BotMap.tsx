import { useNavigation } from "@react-navigation/native";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, Path, Pattern, Rect } from "react-native-svg";
import { loadInstances } from "../api";
import { loadTeamComputers, loadTeamMap } from "../api-map";
import { BotAvatar } from "../components/Avatar";
import { tap } from "../components/Buttons";
import { Glass } from "../components/Glass";
import { GroupAvatar } from "../components/GroupAvatar";
import { Icon } from "../components/Icon";
import { EmptyState } from "../components/List";
import {
  buildPhoneTeamMap,
  departmentGrid,
  departmentSummary,
  reportingLines,
  roomLead,
  teamMapSummary,
  type Department,
  type TeamComputerInfo,
} from "../map/team-layout";
import { EMPTY_TEAM_MAP_SNAPSHOT, teamMapStatus, type TeamMapEdge, type TeamMapSnapshot, type TeamMapStatus } from "../team-map.generated";
import { modelLabel } from "../model-label";
import { isAdmin, useApp } from "../store";
import { colors } from "../theme";
import { formatInboxTime } from "../time";
import type { Bot, Group, InstanceInfo, Session } from "../types";

export const MAP_HEADER_HEIGHT = 64;
const PAGE_PADDING = 16;
const PANEL_PADDING = 14;
const REPORT_LINE_HEIGHT = 22;
const REFRESH_MS = 15_000;

const TONE: Record<TeamMapStatus["tone"], string> = { success: colors.lime, warning: colors.warning, danger: colors.danger, idle: colors.faint };

function statusOf(bot: Bot): TeamMapStatus {
  const status = teamMapStatus(bot);
  return status.tone === "warning" ? { ...status, label: "Needs you" } : status;
}

function useTeamMap(session: Session, admin: boolean, active: boolean) {
  const [snapshot, setSnapshot] = useState<TeamMapSnapshot>(EMPTY_TEAM_MAP_SNAPSHOT);
  const [computers, setComputers] = useState<TeamComputerInfo[]>([]);
  const [instances, setInstances] = useState<InstanceInfo[]>([]);
  const [round, setRound] = useState(0);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const load = () => void loadTeamMap(session, controller.signal).then(setSnapshot).catch(() => undefined);
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [session, round, active]);
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    void loadTeamComputers(session, controller.signal).then(setComputers).catch(() => undefined);
    return () => controller.abort();
  }, [session, admin, round]);
  useEffect(() => {
    let live = true;
    void loadInstances(session).then((list) => { if (live) setInstances(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [session, round]);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { snapshot, computers, instances, reload };
}

const Backdrop = memo(function Backdrop() {
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id="dots" width={22} height={22} patternUnits="userSpaceOnUse">
          <Circle cx={1.5} cy={1.5} r={1} fill="#ffffff" fillOpacity={0.06} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#dots)" />
    </Svg>
  );
});

function Status({ bot }: { bot: Bot }) {
  const status = statusOf(bot);
  if (status.tone === "idle") return null;
  return (
    <View style={styles.status}>
      <View style={[styles.statusDot, { backgroundColor: TONE[status.tone] }]} />
      <Text style={[styles.statusText, { color: TONE[status.tone] }]} numberOfLines={1}>{status.label}</Text>
    </View>
  );
}

function botLabel(bot: Bot): string {
  const status = statusOf(bot);
  return [bot.name, bot.chiefOfStaff ? "Chief of Staff" : "", bot.title, status.tone === "idle" ? "" : status.label].filter(Boolean).join(", ");
}

function BotCard({ bot, session, model, chief, width, onOpen, onDetails }: {
  bot: Bot;
  session: Session;
  model?: string;
  chief?: boolean;
  width?: number;
  onOpen: (bot: Bot) => void;
  onDetails: (bot: Bot) => void;
}) {
  const role = bot.title || (chief ? "Chief of Staff" : "Bot");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[botLabel(bot), model].filter(Boolean).join(", ")}
      accessibilityHint="Opens the chat. Touch and hold for the bot's page."
      onPress={() => onOpen(bot)}
      onLongPress={() => onDetails(bot)}
      style={({ pressed }) => [styles.card, chief && styles.chiefCard, width !== undefined && { width }, pressed && styles.pressed]}
    >
      <BotAvatar bot={bot} session={session} size={chief ? 44 : 34} />
      <View style={styles.cardText}>
        <View style={styles.nameRow}>
          <Text style={[styles.cardName, chief && styles.chiefName]} numberOfLines={1}>{bot.name}</Text>
          {chief && <Icon name="crown" size={15} color={colors.warning} />}
        </View>
        <Text style={styles.cardRole} numberOfLines={1}>{chief && bot.title ? `Chief of Staff · ${bot.title}` : role}</Text>
        {model ? <Text style={styles.cardModel} numberOfLines={1}>{model}</Text> : null}
        <Status bot={bot} />
      </View>
    </Pressable>
  );
}

function RoomRow({ room, bots, session, onOpen, onDetails }: { room: Group; bots: Bot[]; session: Session; onOpen: (room: Group) => void; onDetails: (room: Group) => void }) {
  const members = room.memberIds.filter((id) => bots.some((bot) => bot.id === id && !bot.hidden)).length;
  const lead = roomLead(room, bots);
  const detail = [`${members} ${members === 1 ? "bot" : "bots"}`, lead ? `led by ${lead.name}` : ""].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${room.name}, group chat, ${detail}`}
      accessibilityHint="Opens the group chat. Touch and hold for its settings."
      onPress={() => onOpen(room)}
      onLongPress={() => onDetails(room)}
      style={({ pressed }) => [styles.room, pressed && styles.pressed]}
    >
      <GroupAvatar group={room} bots={bots} session={session} size={32} />
      <View style={styles.cardText}>
        <Text style={styles.roomName} numberOfLines={1}>{room.name}</Text>
        <Text style={styles.cardRole} numberOfLines={1}>{detail}</Text>
      </View>
      {room.working && <View style={[styles.statusDot, { backgroundColor: colors.lime }]} />}
      <Icon name="chevron-forward" size={16} color={colors.faint} />
    </Pressable>
  );
}

function DepartmentPanel({ department, bots, models, session, estimatedWidth, onBot, onBotDetails, onRoom, onRoomDetails, onComputer }: {
  department: Department;
  bots: Bot[];
  models: ReadonlyMap<string, string>;
  session: Session;
  estimatedWidth: number;
  onBot: (bot: Bot) => void;
  onBotDetails: (bot: Bot) => void;
  onRoom: (room: Group) => void;
  onRoomDetails: (room: Group) => void;
  onComputer?: () => void;
}) {
  const { section, rooms, computer } = department;
  const [measured, setMeasured] = useState<number | null>(null);
  const width = measured ?? estimatedWidth;
  const grid = departmentGrid(section.members.length, width);
  const lines = section.chiefs.length > 0 && section.members.length > 0 ? reportingLines(grid, width, REPORT_LINE_HEIGHT) : "";
  const empty = section.chiefs.length + section.members.length === 0;
  return (
    <View style={styles.panel}>
      <View style={styles.panelHead} onLayout={(event) => setMeasured(Math.floor(event.nativeEvent.layout.width))}>
        <View style={styles.cardText}>
          <Text style={styles.panelName} numberOfLines={1} accessibilityRole="header">{section.name}</Text>
          <Text style={styles.panelSub} numberOfLines={1}>{departmentSummary(department)}</Text>
        </View>
        {computer && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Desktop for ${section.name}: ${computer.name}, ${computer.state}`}
            disabled={!onComputer}
            onPress={onComputer}
            hitSlop={6}
            style={({ pressed }) => [styles.computer, pressed && styles.pressed]}
          >
            <Icon name="desktop" size={14} color={colors.secondary} />
            <Text style={styles.computerText} numberOfLines={1}>{computer.name}</Text>
          </Pressable>
        )}
      </View>
      {section.chiefs.length > 0 && (
        <View style={styles.chiefs}>
          {section.chiefs.map((bot) => <BotCard key={bot.id} bot={bot} session={session} model={models.get(bot.id)} chief onOpen={onBot} onDetails={onBotDetails} />)}
        </View>
      )}
      {lines !== "" && (
        <Svg width={width} height={REPORT_LINE_HEIGHT} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Path d={lines} stroke={colors.border} strokeWidth={1.5} strokeLinecap="round" fill="none" />
        </Svg>
      )}
      {section.members.length > 0 && (
        <View style={styles.grid}>
          {section.members.map((bot) => <BotCard key={bot.id} bot={bot} session={session} model={models.get(bot.id)} width={grid.cardWidth} onOpen={onBot} onDetails={onBotDetails} />)}
        </View>
      )}
      {empty && <Text style={styles.empty}>No bots in this department yet.</Text>}
      {rooms.length > 0 && (
        <View style={styles.rooms}>
          <Text style={styles.label}>Group chats</Text>
          {rooms.map((room) => <RoomRow key={room.id} room={room} bots={bots} session={session} onOpen={onRoom} onDetails={onRoomDetails} />)}
        </View>
      )}
    </View>
  );
}

function EdgeRow({ edge, names, onOpen }: { edge: TeamMapEdge; names: ReadonlyMap<string, string>; onOpen: (edge: TeamMapEdge) => void }) {
  const source = names.get(edge.sourceBotId);
  const target = names.get(edge.targetBotId);
  if (!source || !target) return null;
  const live = edge.state !== "connected";
  const state = edge.state === "running" ? "Running" : edge.state === "queued" ? "Queued" : edge.lastAt ? formatInboxTime(edge.lastAt) : "Connected";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${source} to ${target}, ${state}${edge.reason ? `, ${edge.reason}` : ""}`}
      onPress={() => onOpen(edge)}
      style={({ pressed }) => [styles.edge, pressed && styles.pressed]}
    >
      <View style={styles.edgeNames}>
        <Text style={styles.edgeName} numberOfLines={1}>{source}</Text>
        <Icon name="chevron-forward" size={14} color={live ? colors.accent : colors.muted} />
        <Text style={styles.edgeName} numberOfLines={1}>{target}</Text>
      </View>
      {edge.reason ? <Text style={styles.edgeReason} numberOfLines={1}>{edge.reason}</Text> : null}
      <View style={[styles.pill, edge.state === "running" ? styles.pillRunning : edge.state === "queued" ? styles.pillQueued : null]}>
        <Text style={[styles.pillText, { color: edge.state === "running" ? colors.lime : edge.state === "queued" ? colors.warning : colors.muted }]}>{state}</Text>
      </View>
    </Pressable>
  );
}

export function BotMap({ session, active, onClose }: { session: Session; active: boolean; onClose: () => void }) {
  const navigation = useNavigation();
  const bots = useApp((state) => state.bots);
  const groups = useApp((state) => state.groups);
  const sections = useApp((state) => state.sections);
  const admin = useApp(isAdmin);
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const { snapshot, computers, instances, reload } = useTeamMap(session, admin, active);

  const map = useMemo(() => buildPhoneTeamMap({ bots, groups, sections, snapshot, computers }), [bots, groups, sections, snapshot, computers]);
  const names = useMemo(() => new Map(bots.map((bot) => [bot.id, bot.name])), [bots]);
  const models = useMemo(() => new Map(bots.map((bot) => [bot.id, modelLabel(bot.modelSelection, instances)])), [bots, instances]);
  const innerWidth = Math.min(window.width, 720) - PAGE_PADDING * 2 - PANEL_PADDING * 2;

  const openBot = useCallback((bot: Bot) => {
    tap();
    navigation.navigate("Chat", { botId: bot.id });
  }, [navigation]);
  const botDetails = useCallback((bot: Bot) => {
    tap();
    navigation.navigate("Bot", { botId: bot.id });
  }, [navigation]);
  const openRoom = useCallback((room: Group) => {
    tap();
    navigation.navigate("GroupChat", { groupId: room.id });
  }, [navigation]);
  const roomDetails = useCallback((room: Group) => {
    tap();
    navigation.navigate("Group", { groupId: room.id });
  }, [navigation]);
  const openEdge = useCallback((edge: TeamMapEdge) => {
    tap();
    if (edge.groupId && groups.some((group) => group.id === edge.groupId)) navigation.navigate("GroupChat", { groupId: edge.groupId, ...(edge.threadId ? { threadId: edge.threadId } : {}) });
    else navigation.navigate("Chat", { botId: edge.targetBotId, ...(edge.threadId ? { threadId: edge.threadId } : {}) });
  }, [navigation, groups]);
  const openComputers = useCallback(() => {
    tap();
    navigation.navigate("Computers");
  }, [navigation]);

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
      <Glass radius={25} interactive style={styles.headerButton}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close team map" hitSlop={6} onPress={() => { tap(); onClose(); }} style={styles.headerPress}>
          <Icon name="chevron-back" size={24} />
        </Pressable>
      </Glass>
      <View style={styles.titleBlock} pointerEvents="none">
        <Text style={styles.title} accessibilityRole="header">Team map</Text>
        <Text style={styles.subtitle} numberOfLines={1}>{teamMapSummary(map)}</Text>
      </View>
      <Glass radius={25} interactive style={styles.headerButton}>
        <Pressable accessibilityRole="button" accessibilityLabel="Refresh the team map" hitSlop={6} onPress={() => { tap(); reload(); }} style={styles.headerPress}>
          <Icon name="refresh" size={22} />
        </Pressable>
      </Glass>
    </View>
  );

  if (map.botCount === 0) {
    return (
      <View style={styles.root}>
        <Backdrop />
        <View style={[styles.emptyPage, { paddingTop: insets.top + MAP_HEADER_HEIGHT }]}>
          <EmptyState title="No bots yet" body="Your bots, their departments and how they work together show up here." icon="people-outline" />
        </View>
        {header}
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <Backdrop />
      <ScrollView
        contentContainerStyle={[styles.page, { paddingTop: insets.top + MAP_HEADER_HEIGHT + 10, paddingBottom: insets.bottom + 32 }]}
        maximumZoomScale={Platform.OS === "ios" ? 2 : 1}
        scrollIndicatorInsets={{ top: MAP_HEADER_HEIGHT }}
      >
        {map.departments.map((department) => (
          <DepartmentPanel
            key={department.section.key}
            department={department}
            bots={bots}
            models={models}
            session={session}
            estimatedWidth={innerWidth}
            onBot={openBot}
            onBotDetails={botDetails}
            onRoom={openRoom}
            onRoomDetails={roomDetails}
            {...(admin ? { onComputer: openComputers } : {})}
          />
        ))}
        {map.edges.length > 0 && (
          <View style={styles.panel}>
            <Text style={styles.panelName} accessibilityRole="header">Hand-offs</Text>
            <Text style={styles.panelSub}>Bots passing work to each other right now, and bots that talk directly.</Text>
            <View style={styles.edges}>
              {map.edges.slice(0, 12).map((edge) => <EdgeRow key={`${edge.sourceBotId}:${edge.targetBotId}`} edge={edge} names={names} onOpen={openEdge} />)}
            </View>
          </View>
        )}
      </ScrollView>
      {header}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, overflow: "hidden" },
  header: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, minHeight: MAP_HEADER_HEIGHT, paddingBottom: 8, backgroundColor: "#0D0E15EB", borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.hairline },
  headerButton: { width: 50, height: 50 },
  headerPress: { flex: 1, alignItems: "center", justifyContent: "center" },
  titleBlock: { flex: 1, alignItems: "center", minWidth: 0 },
  title: { color: colors.text, fontSize: 18, fontWeight: "700", letterSpacing: -0.2 },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 2 },
  emptyPage: { flex: 1, justifyContent: "center" },
  page: { paddingHorizontal: PAGE_PADDING, gap: 14, width: "100%", maxWidth: 720, alignSelf: "center" },
  panel: { backgroundColor: colors.surface, borderRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, padding: PANEL_PADDING, gap: 0 },
  panelHead: { flexDirection: "row", alignItems: "center", gap: 10, marginBottom: 12 },
  panelName: { color: colors.text, fontSize: 17, fontWeight: "700", letterSpacing: -0.2 },
  panelSub: { color: colors.muted, fontSize: 13, marginTop: 2 },
  computer: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 140, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 12, backgroundColor: colors.raised },
  computerText: { color: colors.secondary, fontSize: 12.5, flexShrink: 1 },
  card: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 16, backgroundColor: colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.edge },
  chiefCard: { padding: 12, gap: 12, borderColor: "#FFC24A40", backgroundColor: "#262531" },
  pressed: { backgroundColor: colors.pressed },
  cardText: { flex: 1, minWidth: 0 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  cardName: { color: colors.text, fontSize: 15, fontWeight: "600", flexShrink: 1 },
  chiefName: { fontSize: 17 },
  cardRole: { color: colors.muted, fontSize: 12.5, marginTop: 1 },
  cardModel: { color: colors.faint, fontSize: 11.5, marginTop: 1 },
  status: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 3 },
  statusDot: { width: 7, height: 7, borderRadius: 3.5 },
  statusText: { fontSize: 12, fontWeight: "600" },
  chiefs: { gap: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  empty: { color: colors.muted, fontSize: 14, paddingVertical: 6 },
  rooms: { marginTop: 14, gap: 6 },
  label: { color: colors.faint, fontSize: 11.5, fontWeight: "700", letterSpacing: 0.8, textTransform: "uppercase", marginBottom: 2 },
  room: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 14, backgroundColor: colors.background },
  roomName: { color: colors.text, fontSize: 15, fontWeight: "600" },
  edges: { marginTop: 12, gap: 8 },
  edge: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 14, backgroundColor: colors.raised },
  edgeNames: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 },
  edgeName: { color: colors.text, fontSize: 14.5, fontWeight: "600", flexShrink: 1 },
  edgeReason: { color: colors.muted, fontSize: 12.5, maxWidth: 110 },
  pill: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3, backgroundColor: colors.edge },
  pillRunning: { backgroundColor: "#6FE3A526" },
  pillQueued: { backgroundColor: colors.warningSoft },
  pillText: { fontSize: 11.5, fontWeight: "700" },
});
