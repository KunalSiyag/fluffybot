import { adoptLegacyClientState } from "../../shared/client-state-keys";
import { LEGACY_DESKTOP_BRIDGE_NAMES } from "../../shared/legacy-names";

type BridgeHost = Partial<Record<string, unknown>> & { fluffybot?: Window["fluffybot"] };

/** Inside an older desktop app, whose preload gives the bridge only the name it had then, the page uses it by that name. */
export function adoptLegacyDesktopBridge(target: BridgeHost): void {
  if (target.fluffybot) return;
  const bridge = LEGACY_DESKTOP_BRIDGE_NAMES.map((name) => target[name]).find((value) => value !== null && typeof value === "object");
  if (bridge) target.fluffybot = bridge as Window["fluffybot"];
}

if (typeof window !== "undefined") {
  adoptLegacyDesktopBridge(window as unknown as BridgeHost);
  try {
    adoptLegacyClientState(window.localStorage);
  } catch {}
}
