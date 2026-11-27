// Local stand-in for GMI Agentbox: the real FluffyBot adapter (server/agentbox) on :18790 in front of an in-memory Agentbox
// whose sandboxes answer agent-desktop and pixel-tool commands with canned output. For end-to-end tests with no GMI key:
//   node --experimental-strip-types scripts/fluffybot/fake-stack.ts
// then run the server with FLUFFYBOT_BOAT_API=http://127.0.0.1:18790 BOX_TOKEN=$FAKE_STACK_TOKEN.
import { AgentboxClient } from "../../server/agentbox/client.ts";
import { startAdapter } from "../../server/agentbox/adapter.ts";
import { createFakeAgentbox, FAKE_AGENTBOX_BASE } from "../../server/agentbox/fake-agentbox.ts";

const token = process.env.FAKE_STACK_TOKEN ?? "fake-stack-token-0123456789";
const fake = createFakeAgentbox();
const commands: string[] = [];
fake.exec = (command: string) => {
  commands.push(command);
  if (command.includes("agent-desktop list-apps")) {
    return { exit_code: 0, stdout: JSON.stringify({ version: "2.5", ok: true, command: "list-apps", data: { apps: [{ name: "google-chrome", pid: 812 }, { name: "mousepad", pid: 901 }] } }), stderr: "" };
  }
  if (command.includes("xdotool getdisplaygeometry")) return { exit_code: 0, stdout: "1440 900\n", stderr: "" };
  return { exit_code: 0, stdout: "", stderr: "" };
};

const client = new AgentboxClient({ apiKey: fake.apiKey, baseUrl: FAKE_AGENTBOX_BASE, fetch: fake.fetch });
const { url } = await startAdapter({ client, token, agent: fake.slug, port: 18790, log: (line) => console.log(`[adapter] ${line}`) });
console.log(`fake stack ready: FLUFFYBOT_BOAT_API=${url}`);
setInterval(() => {
  const latest = commands.splice(0);
  for (const command of latest) console.log(`[sandbox] ran: ${command.slice(0, 220)}`);
}, 500);
