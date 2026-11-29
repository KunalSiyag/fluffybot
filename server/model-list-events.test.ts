import { describe, expect, it } from "vitest";

import { noteModelListChange, onModelListChanged } from "./model-list-events.ts";

describe("model list changes", () => {
  const list = (ids: string[], fallback = ids[0]!) => ({ default: fallback, options: ids.map((id) => ({ id, label: id })) });

  it("tells listeners only when the models or the default changed, not when a read returned the same list", () => {
    let told = 0;
    const stop = onModelListChanged(() => { told += 1; });
    noteModelListChange(list(["a", "b"]), list(["a", "b"]));
    expect(told).toBe(0);
    noteModelListChange(list(["a", "b"]), list(["new", "a", "b"]));
    noteModelListChange(list(["a", "b"]), list(["a", "b"], "b"));
    expect(told).toBe(2);
    stop();
    noteModelListChange(list(["a"]), list(["b"]));
    expect(told).toBe(2);
  });
});
