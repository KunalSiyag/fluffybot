// A real server, asked the way an older desktop, phone, CLI or browser asks: under the routes, headers and cookie
// names the product had before it was FluffyBot.
import { describe, expect, it } from "vitest";

import { launchVerificationServer } from "../scripts/control-fluffybot.ts";
import { legacySessionCookieName, sessionCookieName } from "./request-auth.ts";

describe("a server asked under the names it had before", () => {
  it("answers the old public routes and health value, and keeps a browser signed in under its old cookie", async () => {
    const fixture = await launchVerificationServer({ FLUFFYBOT_DEV_TRUST_LOCAL_BROWSER: "0" });
    const url = fixture.info.url;
    const page = { origin: url, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
    try {
      const current = await fetch(`${url}/.well-known/fluffybot/environment`).then((answer) => answer.json()) as { environmentId: string };
      const legacy = await fetch(`${url}/.well-known/openmausbot/environment`);
      expect(legacy.status).toBe(200);
      expect((await legacy.json() as { environmentId: string }).environmentId).toBe(current.environmentId);
      expect(await fetch(`${url}/api/health`).then((answer) => answer.json())).toMatchObject({ app: "fluffybot" });

      const opened = await fetch(`${url}/api/auth/pairing`, { method: "POST", headers: { "content-type": "application/json", "x-openmausbot-cli": "1" }, body: "{}" });
      const { code } = await opened.json() as { code: string };
      const paired = await fetch(`${url}/api/auth/pair`, { method: "POST", headers: { ...page, "content-type": "application/json" }, body: JSON.stringify({ code, label: "Old browser", cookie: true }) });
      expect(paired.status).toBe(200);
      const port = Number(new URL(url).port);
      const name = sessionCookieName(port, current.environmentId);
      const oldName = legacySessionCookieName(port, current.environmentId);
      const issued = paired.headers.getSetCookie().find((cookie) => cookie.startsWith(`${name}=`))!;
      expect(issued).toBeDefined();
      const token = issued.slice(name.length + 1).split(";", 1)[0]!;

      const signedIn = await fetch(`${url}/api/auth/session`, { headers: { ...page, cookie: `${oldName}=${token}` } });
      expect(signedIn.status).toBe(200);
      const renamed = signedIn.headers.getSetCookie();
      expect(renamed.some((cookie) => cookie.startsWith(`${name}=${token};`))).toBe(true);
      expect(renamed.some((cookie) => cookie.startsWith(`${oldName}=;`) && /Max-Age=0/.test(cookie))).toBe(true);

      const loggedOut = await fetch(`${url}/api/auth/logout`, { method: "POST", headers: { ...page, cookie: `${oldName}=${token}` } });
      expect(loggedOut.status).toBe(200);
      expect(loggedOut.headers.getSetCookie().some((cookie) => cookie.startsWith(`${oldName}=;`))).toBe(true);
      expect((await fetch(`${url}/api/auth/session`, { headers: { ...page, cookie: `${oldName}=${token}` } })).status).toBe(401);
    } finally {
      await fixture.close();
    }
  }, 120_000);
});
