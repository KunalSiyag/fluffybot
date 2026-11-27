import { describe, expect, it } from "vitest";

import { filterCustomModels, matchesModelQuery, partitionCustomModels, suggestedModels } from "./custom-models";

const rows = [
  { id: "omlx::gemma-4-31b-it-bf16", label: "gemma-4-31b-it-bf16 (oMLX)", loaded: true },
  { id: "omlx::GLM-5.2-fp8", label: "GLM-5.2-fp8 (oMLX)" },
  { id: "ollama::llama3.2:latest", label: "llama3.2:latest (Ollama)" },
];

describe("filterCustomModels", () => {
  it("matches the visible label or the encoded host id", () => {
    expect(filterCustomModels(rows, "gemma").map((row) => row.id)).toEqual(["omlx::gemma-4-31b-it-bf16"]);
    expect(filterCustomModels(rows, "OLLAMA").map((row) => row.id)).toEqual(["ollama::llama3.2:latest"]);
    expect(filterCustomModels(rows, "omlx").map((row) => row.id)).toEqual([
      "omlx::gemma-4-31b-it-bf16",
      "omlx::GLM-5.2-fp8",
    ]);
  });

  it("treats blank search as no filter", () => {
    expect(filterCustomModels(rows, "  ")).toEqual(rows);
  });

  it("ignores case, spaces and punctuation", () => {
    expect(filterCustomModels(rows, "glm5.2").map((row) => row.id)).toEqual(["omlx::GLM-5.2-fp8"]);
    expect(filterCustomModels(rows, "Gemma 4 31b").map((row) => row.id)).toEqual(["omlx::gemma-4-31b-it-bf16"]);
    expect(filterCustomModels(rows, "llama 3.2").map((row) => row.id)).toEqual(["ollama::llama3.2:latest"]);
    expect(filterCustomModels(rows, "llama 3.3")).toEqual([]);
  });

  it("matches the provider", () => {
    const listed = [{ id: "google/gemini-4-neon", label: "Gemini 4 Neon", provider: "GMI Cloud" }, { id: "openai/gpt-6-astra", label: "GPT-6 Astra" }];
    expect(filterCustomModels(listed, "gmi").map((row) => row.id)).toEqual(["google/gemini-4-neon"]);
    expect(matchesModelQuery("gpt6", ["GPT-6 Astra"])).toBe(true);
    expect(matchesModelQuery("gpt 6 astra", ["openai/gpt-6-astra"])).toBe(true);
  });
});

describe("partitionCustomModels", () => {
  it("pins loaded models first and keeps relative order", () => {
    expect(partitionCustomModels(rows)).toEqual({
      pinned: [rows[0]],
      rest: [rows[1], rows[2]],
    });
  });

  it("skips the divider groups when nothing is loaded", () => {
    expect(partitionCustomModels(rows.filter((row) => !row.loaded))).toEqual({
      pinned: [],
      rest: [rows[1], rows[2]],
    });
  });
});

describe("suggestedModels", () => {
  it("pins the active and default models before filling from catalog order", () => {
    const options = ["a", "b", "c", "d", "e", "f"].map((id) => ({ id }));
    expect(suggestedModels(options, "b", "f", 4).map((option) => option.id)).toEqual(["f", "b", "a", "c"]);
  });

  it("does not duplicate a current default", () => {
    const options = ["a", "b", "c"].map((id) => ({ id }));
    expect(suggestedModels(options, "b", "b", 3).map((option) => option.id)).toEqual(["b", "a", "c"]);
  });
});
