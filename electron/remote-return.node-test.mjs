import assert from "node:assert/strict";
import test from "node:test";

import { createRemoteReturn } from "./remote-return.mjs";

function harness({ answers = [], local = true, origin = "https://box.example" } = {}) {
  const state = { local, origin, clock: 0, backTo: [], probed: [] };
  const replies = [...answers];
  const watcher = createRemoteReturn({
    stillLocal: () => state.local,
    originOf: () => state.origin,
    probe: async (url) => { state.probed.push(url); return replies.shift() ?? false; },
    back: async (id) => { state.backTo.push(id); },
    now: () => state.clock,
    every: () => ({ unref() {} }),
    cancel: () => {},
  });
  return { state, watcher };
}

test("goes back to the server once it answers again, and stops watching", async () => {
  const { state, watcher } = harness({ answers: [false, true] });
  watcher.start({ id: "box" });
  await watcher.check();
  assert.deepEqual(state.backTo, []);
  await watcher.check();
  assert.deepEqual(state.backTo, ["box"]);
  assert.equal(watcher.watching(), null);
  await watcher.check();
  assert.deepEqual(state.probed, ["https://box.example", "https://box.example"]);
});

test("leaves the person where they are once they chose another server", async () => {
  const { state, watcher } = harness({ answers: [true] });
  watcher.start({ id: "box" });
  state.local = false;
  await watcher.check();
  assert.deepEqual(state.backTo, []);
  assert.deepEqual(state.probed, []);
  assert.equal(watcher.watching(), null);
});

test("asks the server's current address, and gives up after a day", async () => {
  const { state, watcher } = harness({ answers: [false, true] });
  watcher.start({ id: "box" });
  state.origin = "https://moved.example";
  await watcher.check();
  assert.deepEqual(state.probed, ["https://moved.example"]);
  state.clock = 24 * 60 * 60_000 + 1;
  await watcher.check();
  assert.deepEqual(state.backTo, []);
  assert.equal(watcher.watching(), null);
});
