import { useNavigation } from "@react-navigation/native";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AccessibilityInfo, AppState, PanResponder, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View, type GestureResponderEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, G, Path, Pattern, RadialGradient, Rect, Stop, Text as SvgText } from "react-native-svg";
import { loadTeamComputers, loadTeamMap } from "../api-map";
import { tap } from "../components/Buttons";
import { Glass } from "../components/Glass";
import { Icon } from "../components/Icon";
import { EmptyState } from "../components/List";
import { useReduceMotion } from "../components/useReduceMotion";
import {
  arrowHead,
  arrowsShown,
  centroid,
  edgeEnd,
  fitBounds,
  labelOpacity,
  pinchTo,
  spread,
  toWorld,
  tween,
  type ViewTransform,
} from "../map/gestures";
import {
  buildBotMap,
  EMPTY_TEAM_MAP,
  layoutKey,
  linkCounts,
  neighbourhood,
  nodeRadius,
  simulationInput,
  type BotMapGraph,
  type MapEdgeKind,
  type MapNode,
  type TeamComputerInfo,
  type TeamMapSnapshot,
} from "../map/graph";
import { ForceSimulation, type Point } from "../map/simulation";
import { fluffyColor } from "../mascot/fluffy.generated";
import { isAdmin, useApp } from "../store";
import { colors } from "../theme";
import type { Session } from "../types";

export const MAP_HEADER_HEIGHT = 64;
const CANVAS = "#0d0d10";
const GROUP_COLOR = "#B9AEF5";
const COMPUTER_COLOR = "#8d8d96";
const HOT_LINK = "#A3ADFF";
const BOTTOM_SPACE = 150;
const REFRESH_MS = 15_000;
const WARM_UP_TICKS = 120;
const TOUCH_SLOP = 6;
const HIT_SLOP_PX = 16;
const HOLD_MS = 380;
const FIT_MS = 420;

interface LinkLook {
  label: string;
  width: number;
  opacity: number;
  dash?: [number, number];
}

const LINK_LOOK: Record<MapEdgeKind, LinkLook> = {
  handoff: { label: "Handing off now", width: 1.8, opacity: 0.95 },
  queued: { label: "Hand-off queued", width: 1.3, opacity: 0.7, dash: [6, 4] },
  lead: { label: "Leads the group", width: 1.5, opacity: 0.5 },
  member: { label: "In a group", width: 1, opacity: 0.28 },
  mention: { label: "Mentioned", width: 0.9, opacity: 0.45, dash: [1.5, 3] },
  direct: { label: "Talk directly", width: 1, opacity: 0.38, dash: [4, 3] },
  together: { label: "Share a group", width: 0.6, opacity: 0.08 },
  computer: { label: "Share a computer", width: 0.9, opacity: 0.32, dash: [2, 4] },
};

const LEGEND_ORDER: MapEdgeKind[] = ["handoff", "queued", "lead", "member", "mention", "direct", "computer"];

function nodeColor(node: MapNode): string {
  if (node.kind === "bot") return fluffyColor(node.bot.color);
  return node.kind === "group" ? GROUP_COLOR : COMPUTER_COLOR;
}

function nodeName(node: MapNode): string {
  return node.kind === "bot" ? node.bot.name : node.kind === "group" ? node.group.name : node.computer.name;
}

function nodeSummary(node: MapNode, links: number): string {
  const linked = `${links} ${links === 1 ? "link" : "links"}`;
  if (node.kind === "bot") return [node.bot.title, node.bot.busy ? "Working" : node.bot.activity === "waiting-on-you" ? "Waiting for you" : "", linked].filter(Boolean).join(" · ");
  if (node.kind === "group") return `Group chat · ${node.members.length} ${node.members.length === 1 ? "bot" : "bots"}`;
  return `Shared computer · ${linked}`;
}

function openLabel(node: MapNode): string {
  return node.kind === "bot" ? "Open chat" : node.kind === "group" ? "Open group chat" : "Open computers";
}

function useTeamMap(session: Session, admin: boolean) {
  const [snapshot, setSnapshot] = useState<TeamMapSnapshot>(EMPTY_TEAM_MAP);
  const [computers, setComputers] = useState<TeamComputerInfo[]>([]);
  const [round, setRound] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => void loadTeamMap(session, controller.signal).then(setSnapshot).catch(() => undefined);
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [session, round]);
  useEffect(() => {
    if (!admin) return;
    const controller = new AbortController();
    void loadTeamComputers(session, controller.signal).then(setComputers).catch(() => undefined);
    return () => controller.abort();
  }, [session, admin, round]);
  const reload = useCallback(() => setRound((value) => value + 1), []);
  return { snapshot, computers, reload };
}

function useScreenReader(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((value) => { if (alive) setOn(value); }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener("screenReaderChanged", setOn);
    return () => {
      alive = false;
      subscription.remove();
    };
  }, []);
  return on;
}

function useSimulation(graph: BotMapGraph, links: ReadonlyMap<string, number>): ForceSimulation {
  const cache = useRef<{ key: string; sim: ForceSimulation } | null>(null);
  const key = layoutKey(graph);
  if (cache.current?.key !== key) {
    const previous = cache.current?.sim.positions();
    const input = simulationInput(graph, links);
    const sim = new ForceSimulation(input.nodes, input.links, previous);
    if (!previous) for (let step = 0; step < WARM_UP_TICKS; step += 1) sim.tick();
    cache.current = { key, sim };
  }
  return cache.current.sim;
}

const Backdrop = memo(function Backdrop() {
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id="dots" width={22} height={22} patternUnits="userSpaceOnUse">
          <Circle cx={1.5} cy={1.5} r={1} fill="#ffffff" fillOpacity={0.07} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#dots)" />
    </Svg>
  );
});

function Legend({ kinds }: { kinds: MapEdgeKind[] }) {
  if (kinds.length === 0) return null;
  return (
    <Glass radius={18} style={mapStyles.legend} pointerEvents="none">
      {kinds.map((kind) => {
        const look = LINK_LOOK[kind];
        return (
          <View key={kind} style={mapStyles.legendItem}>
            <Svg width={20} height={6}>
              <Path
                d="M1 3 L19 3"
                stroke={kind === "handoff" ? HOT_LINK : "#ffffff"}
                strokeOpacity={Math.max(0.45, look.opacity)}
                strokeWidth={Math.max(1.2, look.width)}
                strokeDasharray={look.dash}
                strokeLinecap="round"
              />
            </Svg>
            <Text style={mapStyles.legendText}>{look.label}</Text>
          </View>
        );
      })}
    </Glass>
  );
}

function CardButton({ label, primary, onPress, onLongPress }: { label: string; primary?: boolean; onPress: () => void; onLongPress?: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [mapStyles.cardButton, primary && mapStyles.cardPrimary, pressed && { opacity: 0.7 }]}
    >
      <Text style={[mapStyles.cardButtonText, primary && mapStyles.cardPrimaryText]}>{label}</Text>
    </Pressable>
  );
}

function NodeList({ graph, links, onOpen, onDetails, header }: { graph: BotMapGraph; links: ReadonlyMap<string, number>; onOpen: (node: MapNode) => void; onDetails: (node: MapNode) => void; header: ReactNode }) {
  const names = new Map(graph.nodes.map((node) => [node.id, nodeName(node)]));
  return (
    <ScrollView contentContainerStyle={mapStyles.list}>
      {header}
      {graph.nodes.map((node) => {
        const near = [...neighbourhood(graph, node.id)].filter((id) => id !== node.id).map((id) => names.get(id)).filter(Boolean);
        return (
          <Pressable
            key={node.id}
            accessibilityRole="button"
            accessibilityLabel={`${nodeName(node)}, ${nodeSummary(node, links.get(node.id) ?? 0)}${near.length ? `, linked to ${near.join(", ")}` : ""}`}
            accessibilityHint="Opens it. Touch and hold for details."
            onPress={() => onOpen(node)}
            onLongPress={() => onDetails(node)}
            style={mapStyles.listRow}
          >
            <View style={[mapStyles.listDot, { backgroundColor: nodeColor(node) }]} />
            <Text style={mapStyles.listName}>{nodeName(node)}</Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

type Gesture =
  | { mode: "pending"; hit: string | null; start: Point; held: boolean; timer: ReturnType<typeof setTimeout> | null }
  | { mode: "drag"; id: string }
  | { mode: "view"; start: ViewTransform; focal: Point; distance: number; touches: number };

export function BotMap({ session, active, onClose }: { session: Session; active: boolean; onClose: () => void }) {
  const navigation = useNavigation();
  const bots = useApp((state) => state.bots);
  const groups = useApp((state) => state.groups);
  const admin = useApp(isAdmin);
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const screenReader = useScreenReader();
  const { snapshot, computers, reload } = useTeamMap(session, admin);
  const [, setFrame] = useState(0);
  const [focusId, setFocusId] = useState<string | null>(null);

  const graph = useMemo(() => buildBotMap({ bots, groups, snapshot, computers }), [bots, groups, snapshot, computers]);
  const links = useMemo(() => linkCounts(graph), [graph]);
  const nodes = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const legend = useMemo(() => LEGEND_ORDER.filter((kind) => graph.edges.some((edge) => edge.kind === kind)), [graph]);
  const sim = useSimulation(graph, links);
  const simRef = useRef(sim);
  simRef.current = sim;

  const viewport = useMemo(
    () => ({ width: window.width, top: insets.top + MAP_HEADER_HEIGHT, bottom: window.height - insets.bottom - BOTTOM_SPACE }),
    [window.width, window.height, insets.top, insets.bottom],
  );
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const view = useRef<ViewTransform | null>(null);
  view.current ??= fitBounds(sim.bounds(24), viewport);
  const touched = useRef(false);

  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const [appActive, setAppActive] = useState(AppState.currentState === "active");
  const running = active && appActive;
  const runningRef = useRef(running);
  runningRef.current = running;
  const loop = useRef({ scheduled: false, raf: 0, frame: 0, dirty: false, settled: false, fit: null as null | { from: ViewTransform; to: ViewTransform; start: number } });

  const kick = useCallback(() => {
    const state = loop.current;
    if (state.scheduled || !runningRef.current) return;
    state.scheduled = true;
    const step = () => {
      const now = performance.now();
      const current = simRef.current;
      state.frame += 1;
      let changed = state.dirty;
      state.dirty = false;
      const drifting = !reduceRef.current && !current.asleep;
      if (drifting && state.frame % 2 === 0) {
        current.tick();
        changed = true;
      }
      if (!drifting && !state.settled) {
        state.settled = true;
        if (!touched.current && !reduceRef.current) state.fit = { from: view.current!, to: fitBounds(current.bounds(24), viewportRef.current), start: now };
      }
      if (state.fit) {
        const progress = (now - state.fit.start) / FIT_MS;
        view.current = tween(state.fit.from, state.fit.to, progress);
        if (progress >= 1) state.fit = null;
        changed = true;
      }
      if (changed) setFrame((value) => value + 1);
      if (runningRef.current && (drifting || state.fit || state.dirty)) {
        state.raf = requestAnimationFrame(step);
      } else {
        state.scheduled = false;
      }
    };
    state.raf = requestAnimationFrame(step);
  }, []);

  const invalidate = useCallback(() => {
    loop.current.dirty = true;
    kick();
  }, [kick]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => setAppActive(status === "active"));
    return () => subscription.remove();
  }, []);

  useEffect(() => {
    if (running) {
      kick();
      return;
    }
    cancelAnimationFrame(loop.current.raf);
    loop.current.scheduled = false;
  }, [running, kick, sim]);

  useEffect(() => {
    if (!reduceMotion) return;
    sim.settle();
    view.current = fitBounds(sim.bounds(24), viewport);
    invalidate();
  }, [reduceMotion, sim, viewport, invalidate]);

  useEffect(() => () => cancelAnimationFrame(loop.current.raf), []);

  const focusRef = useRef(focusId);
  focusRef.current = focusId;
  const focus = useCallback((id: string | null) => {
    if (id && id !== focusRef.current) tap();
    setFocusId(id);
  }, []);

  const gesture = useRef<Gesture | null>(null);
  const canvas = useMemo(() => {
    const clearHold = () => {
      const current = gesture.current;
      if (current?.mode === "pending" && current.timer) clearTimeout(current.timer);
    };
    const finishDrag = () => {
      const current = gesture.current;
      if (current?.mode === "drag") {
        simRef.current.release(current.id);
        invalidate();
      }
    };
    const anchorView = (event: GestureResponderEvent) => {
      const touches = event.nativeEvent.touches;
      gesture.current = { mode: "view", start: view.current!, focal: centroid(touches), distance: spread(touches), touches: touches.length };
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (event) => {
        touched.current = true;
        loop.current.fit = null;
        const touch = centroid(event.nativeEvent.touches);
        const current = view.current!;
        const hit = simRef.current.nearest(toWorld(current, touch), HIT_SLOP_PX / current.scale);
        const pending: Gesture = { mode: "pending", hit, start: touch, held: false, timer: null };
        if (hit) {
          pending.timer = setTimeout(() => {
            pending.held = true;
            focus(hit);
          }, HOLD_MS);
        }
        gesture.current = pending;
      },
      onPanResponderMove: (event) => {
        const touches = event.nativeEvent.touches;
        if (touches.length === 0) return;
        const current = gesture.current;
        const point = centroid(touches);
        if (touches.length > 1 && current?.mode !== "view") {
          clearHold();
          finishDrag();
          anchorView(event);
        } else if (current?.mode === "pending") {
          if (Math.hypot(point.x - current.start.x, point.y - current.start.y) < TOUCH_SLOP) return;
          clearHold();
          if (current.hit) gesture.current = { mode: "drag", id: current.hit };
          else anchorView(event);
        } else if (current?.mode === "view" && current.touches !== touches.length) {
          anchorView(event);
        }
        const next = gesture.current;
        if (next?.mode === "drag") {
          const world = toWorld(view.current!, point);
          simRef.current.pin(next.id, world.x, world.y);
          invalidate();
        } else if (next?.mode === "view") {
          view.current = pinchTo(next.start, next.focal, point, next.distance, spread(touches));
          invalidate();
        }
      },
      onPanResponderRelease: () => {
        const current = gesture.current;
        clearHold();
        finishDrag();
        if (current?.mode === "pending" && !current.held) focus(current.hit);
        gesture.current = null;
      },
      onPanResponderTerminate: () => {
        clearHold();
        finishDrag();
        gesture.current = null;
      },
    });
  }, [focus, invalidate]);

  const open = useCallback((node: MapNode) => {
    tap();
    if (node.kind === "bot") navigation.navigate("Chat", { botId: node.bot.id });
    else if (node.kind === "group") navigation.navigate("GroupChat", { groupId: node.group.id });
    else if (admin) navigation.navigate("Computers");
  }, [navigation, admin]);
  const details = useCallback((node: MapNode) => {
    tap();
    if (node.kind === "bot") navigation.navigate("Bot", { botId: node.bot.id });
    else if (node.kind === "group") navigation.navigate("Group", { groupId: node.group.id });
  }, [navigation]);

  const refit = () => {
    tap();
    reload();
    const to = fitBounds(sim.bounds(24), viewport);
    if (reduceMotion) {
      view.current = to;
      invalidate();
      return;
    }
    loop.current.fit = { from: view.current!, to, start: performance.now() };
    kick();
  };

  const botCount = graph.nodes.filter((node) => node.kind === "bot").length;
  const groupCount = graph.nodes.filter((node) => node.kind === "group").length;
  const linkCount = graph.edges.filter((edge) => edge.kind !== "together").length;
  const summary = [
    `${botCount} ${botCount === 1 ? "bot" : "bots"}`,
    groupCount ? `${groupCount} ${groupCount === 1 ? "group" : "groups"}` : "",
    `${linkCount} ${linkCount === 1 ? "link" : "links"}`,
  ].filter(Boolean).join(" · ");

  const focused = focusId ? nodes.get(focusId) : undefined;
  const header = (
    <View style={[mapStyles.header, { paddingTop: insets.top + 6 }]} pointerEvents="box-none">
      <Glass radius={25} interactive style={mapStyles.headerButton}>
        <Pressable accessibilityRole="button" accessibilityLabel="Close bot map" hitSlop={6} onPress={() => { tap(); onClose(); }} style={mapStyles.headerPress}>
          <Icon name="chevron-back" size={24} />
        </Pressable>
      </Glass>
      <View style={mapStyles.titleBlock} pointerEvents="none">
        <Text style={mapStyles.title} accessibilityRole="header">Bot map</Text>
        <Text style={mapStyles.subtitle} numberOfLines={1}>{summary}</Text>
      </View>
      {screenReader ? <View style={mapStyles.headerButton} /> : (
        <Glass radius={25} interactive style={mapStyles.headerButton}>
          <Pressable accessibilityRole="button" accessibilityLabel="Refresh and fit the map to the screen" hitSlop={6} onPress={refit} style={mapStyles.headerPress}>
            <Icon name="refresh" size={22} />
          </Pressable>
        </Glass>
      )}
    </View>
  );

  if (botCount === 0) {
    return (
      <View style={mapStyles.root}>
        <Backdrop />
        <View style={[mapStyles.empty, { paddingTop: insets.top + MAP_HEADER_HEIGHT }]}>
          <EmptyState title="No bots yet" body="Your bots, their group chats and how they work together show up here." icon="people-outline" />
        </View>
        {header}
      </View>
    );
  }

  if (screenReader) {
    return (
      <View style={mapStyles.root}>
        <NodeList graph={graph} links={links} onOpen={open} onDetails={details} header={<View style={{ height: insets.top + MAP_HEADER_HEIGHT }} />} />
        {header}
      </View>
    );
  }

  const transform = view.current;
  const scale = transform.scale;
  const near = focused ? neighbourhood(graph, focused.id) : null;
  const showArrows = arrowsShown(scale);
  const labelsAt = labelOpacity(scale);
  const segments = new Map<string, string[]>();
  const add = (group: string, d: string) => {
    const list = segments.get(group);
    if (list) list.push(d);
    else segments.set(group, [d]);
  };
  const r1 = (value: number) => Math.round(value * 10) / 10;
  for (const edge of graph.edges) {
    const from = sim.position(edge.source);
    const to = sim.position(edge.target);
    if (!from || !to) continue;
    const tone = near ? (edge.source === focused!.id || edge.target === focused!.id ? "hot" : "dim") : "base";
    add(`${edge.kind}|${tone}|line`, `M${r1(from.x)} ${r1(from.y)}L${r1(to.x)} ${r1(to.y)}`);
    if (edge.directed && showArrows) {
      const tip = edgeEnd(from, to, nodeRadius(links.get(edge.target) ?? 0) + 2 / scale);
      add(`${edge.kind}|${tone}|arrow`, arrowHead(tip, Math.atan2(to.y - from.y, to.x - from.x), 6 / scale));
    }
  }
  const glowColor = focused ? nodeColor(focused) : "#ffffff";
  const focusPoint = focused ? sim.position(focused.id) : undefined;

  return (
    <View style={mapStyles.root}>
      <Backdrop />
      <View style={StyleSheet.absoluteFill} {...canvas.panHandlers}>
        <Svg style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="focusGlow" cx="50%" cy="50%" r="50%">
              <Stop offset="0" stopColor={glowColor} stopOpacity={0.45} />
              <Stop offset="1" stopColor={glowColor} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <G transform={`translate(${transform.x} ${transform.y}) scale(${scale})`}>
            {focused && focusPoint && (
              <Circle cx={focusPoint.x} cy={focusPoint.y} r={nodeRadius(links.get(focused.id) ?? 0) * 3.4} fill="url(#focusGlow)" />
            )}
            {[...segments].map(([group, parts]) => {
              const [kind, tone, shape] = group.split("|") as [MapEdgeKind, "hot" | "dim" | "base", "line" | "arrow"];
              const look = LINK_LOOK[kind];
              const opacity = tone === "hot" ? Math.min(1, look.opacity * 2 + 0.3) : tone === "dim" ? look.opacity * 0.25 : look.opacity;
              const width = (tone === "hot" ? look.width * 1.4 : look.width) / scale;
              return (
                <Path
                  key={group}
                  d={parts.join("")}
                  stroke={tone === "hot" || kind === "handoff" ? HOT_LINK : "#ffffff"}
                  strokeOpacity={opacity}
                  strokeWidth={width}
                  strokeDasharray={shape === "line" && look.dash ? [look.dash[0] / scale, look.dash[1] / scale] : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                />
              );
            })}
            {graph.nodes.map((node) => {
              const at = sim.position(node.id);
              if (!at) return null;
              const dim = near !== null && !near.has(node.id);
              const busy = node.kind === "bot" && (node.bot.busy || node.bot.activity === "waiting-on-you");
              return (
                <Circle
                  key={node.id}
                  cx={at.x}
                  cy={at.y}
                  r={nodeRadius(links.get(node.id) ?? 0)}
                  fill={nodeColor(node)}
                  fillOpacity={dim ? 0.18 : 1}
                  stroke={node.id === focusId ? "#ffffff" : busy ? colors.warning : CANVAS}
                  strokeOpacity={dim ? 0.3 : 1}
                  strokeWidth={(node.id === focusId || busy ? 1.6 : 1.5) / scale}
                />
              );
            })}
            {graph.nodes.map((node) => {
              const at = sim.position(node.id);
              if (!at) return null;
              const opacity = !near ? labelsAt : node.id === focusId ? 1 : near.has(node.id) ? Math.max(labelsAt, 0.85) : labelsAt * 0.25;
              if (opacity < 0.03) return null;
              const size = 11.5 / Math.pow(scale, 0.6);
              const name = nodeName(node);
              return (
                <SvgText
                  key={`label:${node.id}`}
                  x={at.x}
                  y={at.y + nodeRadius(links.get(node.id) ?? 0) + size * 1.15}
                  fontSize={size}
                  fontWeight={node.id === focusId ? "600" : "400"}
                  fill={node.id === focusId ? colors.text : colors.secondary}
                  fillOpacity={opacity}
                  textAnchor="middle"
                >
                  {name.length > 22 ? `${name.slice(0, 21)}…` : name}
                </SvgText>
              );
            })}
          </G>
        </Svg>
        {linkCount === 0 && (
          <Text style={[mapStyles.hint, { top: insets.top + MAP_HEADER_HEIGHT + 6 }]} pointerEvents="none">Put bots in a group chat to connect them.</Text>
        )}
      </View>

      {header}

      <View style={[mapStyles.bottom, { bottom: Math.max(insets.bottom, 12) }]} pointerEvents="box-none">
        {focused && (
          <Glass radius={22} strong style={mapStyles.card}>
            <View style={mapStyles.cardHead}>
              <View style={[mapStyles.cardDot, { backgroundColor: nodeColor(focused) }]} />
              <View style={mapStyles.cardText}>
                <Text style={mapStyles.cardName} numberOfLines={1}>{nodeName(focused)}</Text>
                <Text style={mapStyles.cardSub} numberOfLines={1}>{nodeSummary(focused, links.get(focused.id) ?? 0)}</Text>
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel="Clear focus" hitSlop={10} onPress={() => focus(null)}>
                <Icon name="close" size={18} color={colors.muted} />
              </Pressable>
            </View>
            <View style={mapStyles.cardActions}>
              {(focused.kind !== "computer" || admin) && (
                <CardButton label={openLabel(focused)} primary onPress={() => open(focused)} onLongPress={() => details(focused)} />
              )}
              {focused.kind !== "computer" && <CardButton label="Details" onPress={() => details(focused)} />}
            </View>
          </Glass>
        )}
        <Legend kinds={legend} />
      </View>
    </View>
  );
}

const mapStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: CANVAS, overflow: "hidden" },
  header: { position: "absolute", left: 0, right: 0, top: 0, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, minHeight: MAP_HEADER_HEIGHT },
  headerButton: { width: 50, height: 50 },
  headerPress: { flex: 1, alignItems: "center", justifyContent: "center" },
  titleBlock: { flex: 1, alignItems: "center", minWidth: 0 },
  title: { color: colors.text, fontSize: 18, fontWeight: "700", letterSpacing: -0.2 },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 2 },
  hint: { position: "absolute", left: 24, right: 24, color: colors.muted, fontSize: 14, textAlign: "center" },
  empty: { flex: 1, justifyContent: "center" },
  bottom: { position: "absolute", left: 16, right: 16, alignItems: "center", gap: 10 },
  card: { alignSelf: "stretch", padding: 14, gap: 12 },
  cardHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  cardDot: { width: 14, height: 14, borderRadius: 7 },
  cardText: { flex: 1, minWidth: 0 },
  cardName: { color: colors.text, fontSize: 17, fontWeight: "600" },
  cardSub: { color: colors.muted, fontSize: 13, marginTop: 2 },
  cardActions: { flexDirection: "row", gap: 10 },
  cardButton: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: 11, borderRadius: 14, backgroundColor: "#ffffff14" },
  cardPrimary: { backgroundColor: colors.text },
  cardButtonText: { color: colors.text, fontSize: 15, fontWeight: "600" },
  cardPrimaryText: { color: colors.background },
  legend: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: 12, rowGap: 5, paddingHorizontal: 14, paddingVertical: 8 },
  legendItem: { flexDirection: "row", alignItems: "center", gap: 5 },
  legendText: { color: colors.secondary, fontSize: 11 },
  list: { paddingHorizontal: 20, paddingBottom: 40, gap: 4 },
  listRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 },
  listDot: { width: 12, height: 12, borderRadius: 6 },
  listName: { color: colors.text, fontSize: 17 },
});
