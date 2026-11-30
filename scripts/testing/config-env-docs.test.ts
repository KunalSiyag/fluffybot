import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8").replace(/\r\n/g, "\n");

function configEnvOverrides(): string[] {
  const source = read("server/config.ts");
  const names = new Set<string>();
  for (const match of source.matchAll(/process\.env\.([A-Z][A-Z0-9_]+) !== undefined/g)) names.add(match[1]!);
  for (const match of source.matchAll(/\["[a-z]+", "([A-Z][A-Z0-9_]+)"\]/g)) names.add(match[1]!);
  return [...names].sort();
}

function documentedOverrides(): string[] {
  const docs = read("docs/self-hosting.md");
  const start = docs.indexOf("\n### Keys from the environment\n");
  const end = docs.indexOf("\n## ", start + 1);
  return docs.slice(start, end).split("\n")
    .filter((line) => line.startsWith("| `"))
    .flatMap((line) => [...line.split("|")[1]!.matchAll(/`([A-Z][A-Z0-9_]+)`/g)].map((match) => match[1]!))
    .sort();
}

it("documents every environment variable that overrides config.json", () => {
  const overrides = configEnvOverrides();
  expect(overrides.length).toBeGreaterThan(20);
  expect(documentedOverrides()).toEqual(overrides);
});
