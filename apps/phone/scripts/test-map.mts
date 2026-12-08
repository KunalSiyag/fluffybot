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

const { CARD_GAP, MAX_COLUMNS, MIN_CARD_WIDTH, buildPhoneTeamMap, departmentGrid, departmentSummary, reportingLines, roomLead, teamMapSummary } = await import(source("map/team-layout.ts"));
const { EMPTY_TEAM_MAP_SNAPSHOT } = await import(source("team-map.generated.ts"));
const { closesFrom, gestureStart, opensFromAnywhere, opensFromEdge, settlesClosed, settlesOpen } = await import(source("map/gestures.ts"));
const { dockLift, keyboardDuration, keyboardOverlap } = await import(source("components/keyboardLift.ts"));

type AnyBot = { id: string; name: string; hidden?: boolean; section?: string; chiefOfStaff?: boolean } & Record<string, unknown>;
type Section = { key: string; name: string; chiefs: AnyBot[]; members: AnyBot[] };
type Department = { section: Section; rooms: Array<{ id: string }>; computer: { id: string } | null };

const bot = (id: string, extra: Partial<AnyBot> = {}): AnyBot => ({ id, threadId: `${id}-t`, name: id[0]!.toUpperCase() + id.slice(1), title: "", color: "#5B6CFF", avatarUrl: null, unread: false, ...extra });
const group = (id: string, memberIds: string[], extra: Record<string, unknown> = {}) => ({
  id, threadId: `${id}-t`, name: id, memberIds, defaultResponder: { kind: "everyone" }, bulletin: "", unread: false, createdAt: 1, working: false, ...extra,
});

const team = [
  bot("fluffy", { chiefOfStaff: true }),
  bot("mochi"),
  bot("atlas", { section: "Product", chiefOfStaff: true }),
  bot("pixel", { section: "Product" }),
  bot("quill", { section: " Product " }),
  bot("ledger", { section: "Finance" }),
  bot("tally", { section: "Finance" }),
  bot("scout", { section: "Research", chiefOfStaff: true }),
  bot("old", { section: "Research", hidden: true }),
];

const keys = (map: { departments: Department[] }) => map.departments.map((department) => department.section.key);
const ids = (bots: AnyBot[]) => bots.map((item) => item.id);

test("departments group the visible bots by section: General first, then the saved order, Chiefs of Staff apart", () => {
  const map = buildPhoneTeamMap({ bots: team, groups: [], sections: ["Research", "Product", "Finance"], snapshot: EMPTY_TEAM_MAP_SNAPSHOT });
  assert.deepEqual(keys(map), ["", "Research", "Product", "Finance"]);
  const [general, research, product, finance] = map.departments as Department[];
  assert.equal(general!.section.name, "General");
  assert.deepEqual([ids(general!.section.chiefs), ids(general!.section.members)], [["fluffy"], ["mochi"]]);
  assert.deepEqual([ids(product!.section.chiefs), ids(product!.section.members)], [["atlas"], ["pixel", "quill"]], "a padded section name is the same department");
  assert.deepEqual([ids(research!.section.chiefs), ids(research!.section.members)], [["scout"], []], "a hidden bot is left off the map");
  assert.deepEqual(ids(finance!.section.chiefs), []);
  assert.equal(map.botCount, 8);
});

test("a department only a saved name or a group chat names still shows, empty", () => {
  const map = buildPhoneTeamMap({ bots: [bot("ada", { section: "Ops" })], groups: [group("plan", ["ada"], { section: "Design" })], sections: ["Legal"], snapshot: EMPTY_TEAM_MAP_SNAPSHOT });
  assert.deepEqual(keys(map), ["Legal", "Design", "Ops"]);
  assert.equal(map.departments[0]!.section.members.length, 0);
});

test("group chats sit in their department; direct chats and rooms with no visible member stay off", () => {
  const groups = [
    group("launch", ["atlas", "pixel", "quill"], { section: "Product", defaultResponder: { kind: "member", botId: "atlas" } }),
    group("budget", ["ledger", "tally"], { section: "Finance" }),
    group("lounge", ["mochi", "pixel"]),
    group("pair", ["pixel", "ledger"], { dm: true }),
    group("ghost", ["old"], { section: "Research" }),
  ];
  const map = buildPhoneTeamMap({ bots: team, groups, sections: ["Product", "Finance", "Research"], snapshot: EMPTY_TEAM_MAP_SNAPSHOT });
  const rooms = Object.fromEntries((map.departments as Department[]).map((department) => [department.section.key, department.rooms.map((room) => room.id)]));
  assert.deepEqual(rooms, { "": ["lounge"], Product: ["launch"], Finance: ["budget"], Research: [] });
  assert.equal(map.roomCount, 3);
  assert.equal(roomLead(groups[0], team)?.id, "atlas");
  assert.equal(roomLead(groups[1], team), undefined);
  assert.equal(roomLead(group("x", ["old"], { defaultResponder: { kind: "member", botId: "old" } }), team), undefined, "a hidden lead is not named");
});

test("a group chat outside any department gets a General department even when every bot has one", () => {
  const map = buildPhoneTeamMap({ bots: [bot("ada", { section: "Ops" })], groups: [group("lounge", ["ada"])], snapshot: EMPTY_TEAM_MAP_SNAPSHOT });
  assert.deepEqual(keys(map), ["", "Ops"]);
  assert.equal(departmentSummary(map.departments[0]), "0 bots · 1 group chat");
});

test("a team's shared computer shows on its department", () => {
  const computers = [{ id: "c1", name: "Studio", section: "Product", state: "ready" }, { id: "c2", name: "Spare", section: null, state: "asleep" }];
  const map = buildPhoneTeamMap({ bots: team, groups: [], sections: ["Product"], snapshot: EMPTY_TEAM_MAP_SNAPSHOT, computers });
  assert.deepEqual((map.departments as Department[]).map((department) => department.computer?.id ?? null), [null, "c1", null, null]);
});

test("hand-offs keep one link per pair, the live one replacing a direct chat, live work first, and never name a hidden bot", () => {
  const snapshot = {
    collaborations: [{ groupId: "pair", botIds: ["pixel", "ledger"], lastAt: 5 }, { groupId: "gone", botIds: ["pixel", "old"], lastAt: 9 }],
    queued: [{ sourceBotId: "atlas", targetBotId: "quill", reason: "draft" }],
    running: [{ sourceBotId: "atlas", targetBotId: "pixel", threadId: "t1" }, { sourceBotId: "ledger", targetBotId: "pixel", threadId: "t2" }],
  };
  const map = buildPhoneTeamMap({ bots: team, groups: [], snapshot });
  assert.deepEqual(map.edges.map((edge: { sourceBotId: string; targetBotId: string; state: string }) => `${edge.sourceBotId}>${edge.targetBotId}:${edge.state}`), [
    "ledger>pixel:running",
    "atlas>pixel:running",
    "atlas>quill:queued",
  ]);
});

test("the summary counts bots, departments and group chats", () => {
  const map = buildPhoneTeamMap({ bots: team, groups: [group("launch", ["atlas"], { section: "Product" })], sections: ["Product", "Finance", "Research"], snapshot: EMPTY_TEAM_MAP_SNAPSHOT });
  assert.equal(teamMapSummary(map), "8 bots · 4 departments · 1 group chat");
  assert.equal(teamMapSummary(buildPhoneTeamMap({ bots: [bot("ada")], groups: [], snapshot: EMPTY_TEAM_MAP_SNAPSHOT })), "1 bot · 1 department");
});

test("member cards fit the panel in equal columns: two on a 393pt iPhone, one on a narrow screen, never overlapping", () => {
  const iphone = 393 - 16 * 2 - 14 * 2;
  assert.equal(departmentGrid(6, iphone).columns, 2);
  assert.equal(departmentGrid(6, 320 - 60).columns, 1);
  assert.equal(departmentGrid(6, 1000).columns, MAX_COLUMNS);
  assert.equal(departmentGrid(1, iphone).columns, 1, "a single member takes the full width");
  for (let width = 200; width <= 900; width += 7) {
    for (let members = 0; members <= 14; members += 1) {
      const grid = departmentGrid(members, width);
      assert.ok(grid.columns >= 1 && grid.columns <= MAX_COLUMNS);
      assert.ok(grid.columns === 1 || grid.cardWidth >= MIN_CARD_WIDTH, `cards stay readable at ${width}pt`);
      const row = grid.columns * grid.cardWidth + (grid.columns - 1) * CARD_GAP;
      assert.ok(Number.isInteger(grid.cardWidth) && row <= width && row > width - grid.columns, `a row fills ${width}pt without spilling over`);
      assert.equal(grid.rows, Math.ceil(members / grid.columns));
      assert.equal(grid.drops.length, Math.min(members, grid.columns));
      grid.drops.forEach((x: number, column: number) => {
        const left = column * (grid.cardWidth + CARD_GAP);
        assert.ok(x > left && x < left + grid.cardWidth, "each drop lands inside its column");
      });
    }
  }
});

test("reporting lines run from the Chief of Staff's centre to the top of every member column", () => {
  const grid = departmentGrid(5, 333);
  const path = reportingLines(grid, 333, 22);
  assert.equal(path, `M166.5 0V11M80.5 11H251.5M80.5 11V22M251.5 11V22`);
  assert.equal(reportingLines(departmentGrid(1, 333), 333, 22), "M166.5 0V11M166.5 11V22", "one column is a straight line down");
  assert.equal(reportingLines(departmentGrid(0, 333), 333, 22), "");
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
  assert.equal(closesFrom({ x: 200, y: 400 }, -20, 4, 390, 100), false, "the middle of the map scrolls it");
  assert.equal(closesFrom({ x: 200, y: 60 }, -20, 4, 390, 100), true);
  assert.equal(closesFrom({ x: 370, y: 400 }, -20, 30, 390, 100), false);
  assert.deepEqual(gestureStart({ moveX: 340, moveY: 410, dx: -30, dy: 10 }), { x: 370, y: 400 }, "the start is read from the move, since x0 is only set on grant");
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

test("a card names the bot's model as the engine lists it, falling back to its id", async () => {
  const { modelLabel } = await import(source("model-label.ts")) as typeof import("../src/model-label.ts");
  const instances = [{ instanceId: "gmi", displayName: "GMI Cloud", models: { default: "deepseek-v4", options: [{ id: "deepseek-v4", label: "DeepSeek V4" }] } }] as never;
  assert.equal(modelLabel({ instanceId: "gmi", model: "deepseek-v4" }, instances), "DeepSeek V4");
  assert.equal(modelLabel({ instanceId: "gmi", model: "" }, instances), "DeepSeek V4");
  assert.equal(modelLabel({ instanceId: "gmi", model: "qwen-3" }, instances), "qwen-3");
  assert.equal(modelLabel({ instanceId: "gone", model: "" }, instances), "gone");
  assert.equal(modelLabel({ instanceId: "gmi", model: "deepseek-v4" }), "deepseek-v4");
  assert.equal(modelLabel(undefined, instances), "");
});
