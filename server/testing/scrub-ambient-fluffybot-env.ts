// Side-effect import that scrubs ambient FluffyBot env before a module snapshots it (scripts/mcp-server.ts reads
// FLUFFYBOT_URL / FLUFFYBOT_PORT at evaluation). Import order is the contract: keep it above the module under test.
import { isAmbientFluffyBotKey } from "./fluffybot-env.ts";

for (const key of Object.keys(process.env)) {
  if (isAmbientFluffyBotKey(key)) delete process.env[key];
}
