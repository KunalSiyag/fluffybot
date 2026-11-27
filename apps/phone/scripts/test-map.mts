import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The app's modules use extensionless relative imports (Metro and tsc resolve them); Node needs the ".ts".
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier)) return next(`${specifier}.ts`, context);
      throw error;
    }
  },
});

const phone = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = (path: string) => pathToFileURL(join(phone, "src", path)).href;

const { buildBotMap, layoutKey, linkCounts, mentionedNames, neighbourhood, nodeRadius, sharesTeamComputer, simulationInput } = await import(source("map/graph.ts"));
const { ForceSimulation } = await import(source("map/simulation.ts"));
const { arrowsShown, closesFrom, edgeEnd, fitBounds, gestureStart, labelOpacity, opensFromAnywhere, opensFromEdge, pinchTo, settlesClosed, settlesOpen, toWorld, tween } = await import(source("map/gestures.ts"));
const { dockLift, keyboardDuration, keyboardOverlap } = await import(source("components/keyboardLift.ts"));

type AnyBot = { id: string; name: string; hidden?: boolean; section?: string; computer?: string; cloudBackend?: string } & Record<string, unknown>;

const bot = (id: string, extra: Partial<AnyBot> = {}): AnyBot => ({ id, threadId: `${id}-t`, name: id[0]!.toUpperCase() + id.slice(1), title: "", color: "#5B6CFF", avatarUrl: null, unread: false, ...extra });
const group = (id: string, memberIds: string[], extra: Record<string, unknown> = {}) => ({
  id, threadId: `${id}-t`, name: id, memberIds, defaultResponder: { kind: "everyone" }, bulletin: "", unread: false, createdAt: 1, working: false, ...extra,
});

test("mentions match whole names after a boundary, longest first", () => {
  assert.deepEqual(mentionedNames("thanks @Ada, over to (@Bob Smith)", ["Ada", "Bob Smith", "Bob"]), ["Bob Smith", "Ada"]);
  assert.deepEqual(mentionedNames("mail ada@Adam.com and @Adams", ["Ada", "Adam"]), []);
  assert.deepEqual(mentionedNames("@ada please", ["Ada"]), ["Ada"]);
});

test("the graph links members to groups, marks the lead, and keeps one link per pair of bots", () => {
  const bots = [bot("ada"), bot("bob"), bot("cy"), bot("dee", { hidden: true }), bot("eve")];
  const groups = [
    group("launch", ["ada", "bob", "dee"], { defaultResponder: { kind: "member", botId: "ada" }, messages: [{ id: "m1", role: "bot", kind: "text", text: "@Bob can you take this?", from: { botId: "ada", name: "Ada", color: "" } }] }),
    group("dm", ["bob", "cy"], { dm: true }),
    group("ghost", ["dee"]),
  ];
  const graph = buildBotMap({
    bots, groups,
    snapshot: { collaborations: [], queued: [{ sourceBotId: "cy", targetBotId: "eve", reason: "help" }], running: [{ sourceBotId: "bob", targetBotId: "cy", threadId: "x" }] },
  });
  assert.deepEqual(graph.nodes.map((node: { id: string }) => node.id), ["bot:ada", "bot:bob", "bot:cy", "bot:eve", "group:launch"]);
  const kinds = Object.fromEntries(graph.edges.map((edge: { source: string; target: string; kind: string }) => [`${edge.source}>${edge.target}`, edge.kind]));
  assert.equal(kinds["bot:ada>group:launch"], "lead");
  assert.equal(kinds["bot:bob>group:launch"], "member");
  assert.equal(kinds["bot:ada>bot:bob"], "mention");
  assert.equal(kinds["bot:bob>bot:cy"], "handoff", "a live hand-off outranks the direct chat between the same two bots");
  assert.equal(kinds["bot:cy>bot:eve"], "queued");
  assert.equal(graph.edges.length, 5);
});

test("only Auto bots in the computer's team share it", () => {
  const computer = { id: "c1", name: "Studio", section: "Design", state: "ready" };
  assert.equal(sharesTeamComputer(bot("a", { section: "Design" }), computer), true);
  assert.equal(sharesTeamComputer(bot("a", { section: "Design", computer: "cloud" }), computer), false);
  assert.equal(sharesTeamComputer(bot("a", { section: "Design", cloudBackend: "vps" }), computer), false);
  assert.equal(sharesTeamComputer(bot("a", { section: "Ops" }), computer), false);
  assert.equal(sharesTeamComputer(bot("a"), { ...computer, section: "" }), true);
  assert.equal(sharesTeamComputer(bot("a"), { ...computer, section: null }), false);
  const graph = buildBotMap({ bots: [bot("a", { section: "Design" }), bot("b")], groups: [], computers: [computer, { ...computer, id: "c2", section: "Empty" }] });
  assert.deepEqual(graph.nodes.map((node: { id: string }) => node.id), ["bot:a", "bot:b", "computer:c1"]);
});

test("the layout key ignores status and live links, and changes with structure", () => {
  const groups = [group("g", ["ada", "bob"])];
  const before = layoutKey(buildBotMap({ bots: [bot("ada"), bot("bob")], groups }));
  assert.equal(layoutKey(buildBotMap({ bots: [bot("ada", { busy: true, unread: true }), bot("bob")], groups })), before);
  assert.notEqual(layoutKey(buildBotMap({ bots: [bot("ada"), bot("bob"), bot("cy")], groups })), before);
  const live = buildBotMap({ bots: [bot("ada"), bot("bob")], groups, snapshot: { collaborations: [], queued: [], running: [{ sourceBotId: "ada", targetBotId: "bob", threadId: "t" }] } });
  assert.equal(layoutKey(live), before, "a hand-off starting or ending never moves the map");
  assert.equal(live.edges.find((edge: { key: string }) => edge.key === "pair:ada~bob")?.kind, "handoff");
});

function fixture(size: number) {
  const bots = Array.from({ length: size }, (_, at) => bot(`b${at}`));
  const groups = Array.from({ length: Math.ceil(size / 4) }, (_, at) => group(`g${at}`, bots.slice(at * 3, at * 3 + 5).map((item) => item.id)));
  return buildBotMap({ bots, groups });
}

function simulate(size: number) {
  const graph = fixture(size);
  const input = simulationInput(graph, linkCounts(graph));
  return { graph, sim: new ForceSimulation(input.nodes, input.links) };
}

const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

test("the simulation is deterministic and settles: energy falls, then it sleeps", () => {
  for (const size of [0, 1, 2, 7, 30, 100]) {
    const one = simulate(size).sim;
    const two = simulate(size).sim;
    const early: number[] = [];
    for (let step = 0; step < 40; step += 1) early.push(one.tick());
    for (let step = 0; step < 40; step += 1) two.tick();
    assert.deepEqual([...one.positions()], [...two.positions()], `same seed, same positions at size ${size}`);
    const steps = one.settle(1000);
    assert.ok(one.asleep, `size ${size} sleeps (took ${steps} more steps)`);
    const late = one.tick();
    if (size > 1) assert.ok(late < Math.max(...early.slice(0, 10)) / 50, `energy falls at size ${size}: ${late} vs ${Math.max(...early)}`);
    for (const point of one.positions().values()) assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
  }
});

test("a settled graph has no overlapping nodes and keeps linked nodes closer", () => {
  const { graph, sim } = simulate(30);
  sim.settle(1000);
  const ids = sim.ids;
  let close = 0;
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const gap = distance(sim.position(ids[i]!)!, sim.position(ids[j]!)!) - sim.radius[i]! - sim.radius[j]!;
      if (gap < 2) close += 1;
    }
  }
  assert.equal(close, 0, "nodes keep apart");
  const linked = graph.layoutEdges.filter((edge: { kind: string }) => edge.kind === "member")
    .map((edge: { source: string; target: string }) => distance(sim.position(edge.source)!, sim.position(edge.target)!));
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const all: number[] = [];
  for (let i = 0; i < ids.length; i += 1) for (let j = i + 1; j < ids.length; j += 1) all.push(distance(sim.position(ids[i]!)!, sim.position(ids[j]!)!));
  assert.ok(mean(linked) < mean(all) / 2, `linked ${mean(linked).toFixed(0)} vs all ${mean(all).toFixed(0)}`);
});

test("dragging pins a node, pulls its neighbours along, and releasing lets the graph sleep again", () => {
  const { graph, sim } = simulate(12);
  sim.settle(1000);
  const id = "group:g0";
  const neighbours = [...neighbourhood(graph, id)].filter((other) => other !== id && other.startsWith("bot:"));
  const before = neighbours.map((other) => sim.position(other)!);
  const target = { x: sim.position(id)!.x + 400, y: sim.position(id)!.y - 300 };
  sim.pin(id, target.x, target.y);
  assert.equal(sim.isPinned(id), true);
  assert.equal(sim.asleep, false, "a drag wakes the simulation");
  for (let step = 0; step < 120; step += 1) sim.tick();
  assert.deepEqual(sim.position(id), target, "a held node stays under the finger");
  neighbours.forEach((other, at) => {
    assert.ok(distance(sim.position(other)!, target) < distance(before[at]!, target), `${other} follows ${id}`);
  });
  sim.release(id);
  assert.equal(sim.isPinned(id), false);
  sim.settle(2000);
  assert.ok(sim.asleep, "released, the graph settles again");
  assert.notDeepEqual(sim.position(id), target, "the released node rejoins the simulation");
});

test("a new structure keeps everyone where they were and seeds newcomers by a neighbour", () => {
  const { graph, sim } = simulate(8);
  sim.settle(1000);
  const bigger = buildBotMap({ bots: [...graph.nodes.filter((node: { kind: string }) => node.kind === "bot").map((node: { bot: AnyBot }) => node.bot), bot("zed")], groups: [group("g0", ["b0", "b1", "b2", "b3", "b4", "zed"]), group("g1", ["b3", "b4", "b5", "b6", "b7"])] });
  const input = simulationInput(bigger, linkCounts(bigger));
  const next = new ForceSimulation(input.nodes, input.links, sim.positions());
  assert.deepEqual(next.position("bot:b5"), sim.position("bot:b5"));
  assert.ok(distance(next.position("bot:zed")!, next.position("group:g0")!) < 80, "the newcomer starts beside its group");
  assert.ok(next.alpha < 0.5, "a small change only warms the simulation");
});

test("focus covers the node and its direct links; radius grows gently with links", () => {
  const graph = buildBotMap({ bots: [bot("ada"), bot("bob"), bot("cy")], groups: [group("g", ["ada", "bob"])] });
  assert.deepEqual([...neighbourhood(graph, "bot:ada")].sort(), ["bot:ada", "bot:bob", "group:g"]);
  assert.deepEqual([...neighbourhood(graph, "bot:cy")], ["bot:cy"]);
  assert.ok(nodeRadius(0) < nodeRadius(1) && nodeRadius(1) < nodeRadius(9) && nodeRadius(400) <= 13);
});

test("hits find the nearest node within reach", () => {
  const sim = new ForceSimulation([{ id: "a", radius: 5 }, { id: "b", radius: 5 }], [], new Map([["a", { x: 0, y: 0 }], ["b", { x: 30, y: 0 }]]));
  assert.equal(sim.nearest({ x: 4, y: 3 }, 4), "a");
  assert.equal(sim.nearest({ x: 22, y: 0 }, 4), "b");
  assert.equal(sim.nearest({ x: 15, y: 20 }, 4), null);
});

test("swipes: an edge swipe opens early, a swipe elsewhere must be clearly horizontal", () => {
  assert.equal(opensFromEdge(8, 3), true);
  assert.equal(opensFromEdge(8, 12), false);
  assert.equal(opensFromEdge(-20, 0), false);
  assert.equal(opensFromAnywhere(12, 0), false);
  assert.equal(opensFromAnywhere(30, 10), true);
  assert.equal(opensFromAnywhere(30, 20), false, "a diagonal drag stays with the list");
  assert.equal(settlesOpen(100, 0.6, 390), true);
  assert.equal(settlesOpen(300, -0.6, 390), false);
  assert.equal(settlesOpen(170, 0, 390), true);
  assert.equal(settlesOpen(120, 0, 390), false);
  assert.equal(settlesClosed(-170, 0, 390), true);
  assert.equal(settlesClosed(-300, 0.5, 390), false);
  assert.equal(closesFrom({ x: 370, y: 400 }, -20, 4, 390, 100), true);
  assert.equal(closesFrom({ x: 200, y: 400 }, -20, 4, 390, 100), false, "the middle of the map pans it");
  assert.equal(closesFrom({ x: 200, y: 60 }, -20, 4, 390, 100), true);
  assert.equal(closesFrom({ x: 370, y: 400 }, -20, 30, 390, 100), false);
  assert.deepEqual(gestureStart({ moveX: 340, moveY: 410, dx: -30, dy: 10 }), { x: 370, y: 400 }, "the start is read from the move, since x0 is only set on grant");
});

test("a pinch keeps the point under the fingers fixed and clamps the scale", () => {
  const start = { x: 10, y: 20, scale: 1 };
  const zoomed = pinchTo(start, { x: 110, y: 220 }, { x: 110, y: 220 }, 100, 200);
  assert.equal(zoomed.scale, 2);
  assert.equal((110 - zoomed.x) / zoomed.scale, 100);
  assert.equal((220 - zoomed.y) / zoomed.scale, 200);
  assert.deepEqual(pinchTo(start, { x: 0, y: 0 }, { x: 30, y: -5 }, 0, 0), { x: 40, y: 15, scale: 1 });
  assert.equal(pinchTo(start, { x: 0, y: 0 }, { x: 0, y: 0 }, 10, 1000).scale, 3);
  assert.equal(pinchTo(start, { x: 0, y: 0 }, { x: 0, y: 0 }, 1000, 1).scale, 0.3);
  const fit = fitBounds({ minX: -400, minY: -100, maxX: 400, maxY: 300 }, { width: 400, top: 100, bottom: 700 });
  assert.equal(fit.scale, 0.5);
  assert.deepEqual(toWorld(fit, { x: 200, y: 400 }), { x: 0, y: 100 }, "the middle of the bounds lands in the middle of the view");
  assert.deepEqual(tween(start, fit, 1), fit);
  assert.deepEqual(tween(start, fit, 0), start);
});

test("labels fade in with zoom, arrows show only up close, and arrows stop at the node's edge", () => {
  assert.equal(labelOpacity(0.4), 0);
  assert.equal(labelOpacity(1), 1);
  assert.ok(labelOpacity(0.7) > 0 && labelOpacity(0.7) < 1);
  assert.equal(arrowsShown(0.8), false);
  assert.equal(arrowsShown(1.5), true);
  assert.deepEqual(edgeEnd({ x: 0, y: 0 }, { x: 100, y: 0 }, 10), { x: 90, y: 0 });
  assert.deepEqual(edgeEnd({ x: 0, y: 0 }, { x: 5, y: 0 }, 10), { x: 5, y: 0 });
});

test("the dock rises just above the keyboard and only when covered", () => {
  assert.equal(keyboardOverlap(844, 508), 336);
  assert.equal(keyboardOverlap(500, 508), 0);
  assert.equal(dockLift(336, 34), 312);
  assert.equal(dockLift(0, 34), 0);
  assert.equal(dockLift(20, 34), 0);
  assert.equal(keyboardDuration(0), 250);
  assert.equal(keyboardDuration(undefined), 250);
  assert.equal(keyboardDuration(320), 320);
});
