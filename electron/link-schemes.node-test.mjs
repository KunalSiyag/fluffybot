import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { appLink, appLinks, LINK_SCHEMES } from "./link-schemes.mjs";

test("links are written as fluffybot://, and the schemes earlier versions wrote stay the app's", () => {
  assert.deepEqual(LINK_SCHEMES, ["fluffybot", "dotbox", "openmausbot"]);
  assert.equal(appLink("cloud"), "fluffybot://cloud");
  assert.deepEqual(appLinks("bot/"), ["fluffybot://bot/", "dotbox://bot/", "openmausbot://bot/"]);
});

test("the installed app registers every one of them with the system", () => {
  const config = readFileSync(new URL("../electron-builder.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const schemes = /^protocols:\n(?:.*\n)*?\s+schemes: \[([^\]]*)\]/m.exec(config)?.[1].split(",").map((scheme) => scheme.trim());
  assert.deepEqual(schemes, LINK_SCHEMES);
});
