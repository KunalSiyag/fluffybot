import assert from "node:assert/strict";
import { test } from "node:test";
import { appModule } from "./app-modules.mts";

const { isPairLink, parseAppLink, parsePairLink } = await appModule("app-links.ts");

test("reads a chat link with its bot, under every scheme the app has had", () => {
  for (const scheme of ["fluffybot", "dotbox", "openmausbot"]) {
    assert.deepEqual(parseAppLink(`${scheme}://thread/t-1?bot=b-1`), { kind: "thread", threadId: "t-1", botId: "b-1" }, scheme);
  }
  assert.deepEqual(parseAppLink("  DOTBOX://thread/t%201  "), { kind: "thread", threadId: "t 1" });
  assert.deepEqual(parseAppLink("FLUFFYBOT://thread/t%201"), { kind: "thread", threadId: "t 1" });
});

test("reads a bot link", () => {
  assert.deepEqual(parseAppLink("fluffybot://bot/b-1"), { kind: "bot", botId: "b-1" });
  assert.deepEqual(parseAppLink("dotbox://bot/b-1"), { kind: "bot", botId: "b-1" });
  assert.deepEqual(parseAppLink("openmausbot://bot/b-1"), { kind: "bot", botId: "b-1" });
});

test("leaves every other link to the system", () => {
  for (const href of [
    "https://example.com/thread/t-1",
    "otherapp://thread/t-1",
    "dotbox://cloud",
    "dotbox://install?url=https://example.com/x.json",
    "fluffybot://pair?address=https://example.com",
    "dotbox://bot/b-1?bot=b-2",
    "dotbox://thread/a/b",
    "dotbox://thread/t-1?bot=",
    "dotbox://thread/t-1?other=x",
    "dotbox://thread/%E0%A4%A",
    "dotbox://thread/%00",
    `dotbox://thread/${"x".repeat(257)}`,
  ]) assert.equal(parseAppLink(href), null, href);
});

const CREDENTIAL = `fluffybot_pair_${"a".repeat(43)}`;
const OLD_CREDENTIAL = `omb_pair_${"a".repeat(43)}`;

test("reads a server's pairing link under every scheme, with the credential an older server issued too", () => {
  assert.deepEqual(
    parsePairLink(`fluffybot://pair?address=https%3A%2F%2Fmini.example&token=${CREDENTIAL}&name=Ada's%20server`),
    { origin: "https://mini.example", code: CREDENTIAL },
  );
  assert.deepEqual(
    parsePairLink(`dotbox://pair?address=https%3A%2F%2Fmini.example%3A8443&token=${CREDENTIAL}`),
    { origin: "https://mini.example:8443", code: CREDENTIAL },
  );
  assert.deepEqual(
    parsePairLink(` OpenMausBot://pair?address=http%3A%2F%2F192.168.1.5%3A8787&token=${OLD_CREDENTIAL}&name=mini `),
    { origin: "http://192.168.1.5:8787", code: OLD_CREDENTIAL },
  );
  assert.deepEqual(parsePairLink("dotbox://pair?address=https%3A%2F%2Fmini.example&code=ABCD-EFGH-JKLM"), { origin: "https://mini.example", code: "ABCD-EFGH-JKLM" });
});

test("reads no server from a companion's link, a link without a credential, or an address with more than an origin", () => {
  for (const href of [
    `fluffybot://pair?address=macbook.tail1234.ts.net%3A8810&token=${CREDENTIAL}&code=004209`,
    `dotbox://pair?address=%5B2001%3Adb8%3A%3A1%5D%3A8810&token=${CREDENTIAL}`,
    "fluffybot://pair?address=https%3A%2F%2Fmini.example",
    `openmausbot://pair?token=${CREDENTIAL}`,
    `dotbox://pair?address=https%3A%2F%2Fuser%3Apass%40mini.example&token=${CREDENTIAL}`,
    `dotbox://pair?address=https%3A%2F%2Fmini.example%2Fx&token=${CREDENTIAL}`,
    `dotbox://pair?address=ftp%3A%2F%2Fmini.example&token=${CREDENTIAL}`,
    `dotbox://pair?address=%E0%A4%A&token=${CREDENTIAL}`,
    `otherapp://pair?address=https%3A%2F%2Fmini.example&token=${CREDENTIAL}`,
    "https://mini.example/pair#code=ABCD",
  ]) assert.equal(parsePairLink(href), null, href);
  assert.equal(isPairLink(`dotbox://pair?address=mac.local%3A8810&token=${CREDENTIAL}`), true);
  assert.equal(isPairLink("https://mini.example/pair#code=ABCD"), false);
});
