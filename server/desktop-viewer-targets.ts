import { viewerTargetId } from "../shared/desktop-viewer.ts";
import type { ContainerComputerStatus, LocalVmTarget } from "./container-computer.ts";
import type { RequestAuth } from "./request-auth.ts";
import { desktopViewerUrl, type DesktopTarget } from "./routes/desktop-viewer.ts";

/** Native owner windows keep the existing direct viewer and cookie isolation. */
export function localVmViewerStatus<T extends { target_key: string; viewer_url: string }>(status: T, auth: RequestAuth): T {
  return auth.kind === "loopback" ? status : {
    ...status,
    viewer_url: status.viewer_url ? desktopViewerUrl(viewerTargetId({ key: status.target_key })) : "",
  };
}

export function localDesktopTarget(target: LocalVmTarget, deps: {
  status: (target: LocalVmTarget) => Promise<ContainerComputerStatus>;
  touch: (target: LocalVmTarget) => void;
}): DesktopTarget {
  return {
    key: target.key,
    async resolve() {
      const status = await deps.status(target);
      if (!status.managed || !status.imageMatches || status.network !== "loopback" || status.container !== "running"
        || !status.viewer_url) {
        throw Object.assign(new Error("Local VM unavailable"), { status: 409 });
      }
      return {
        port: status.viewer_port ?? 0,
        password: new URLSearchParams(new URL(status.viewer_url).hash.slice(1)).get("password"),
        touch: () => deps.touch(target),
      };
    },
  };
}

/**
 * A bot's cloud desktop opens for a bot pinned to it (or owning a team computer) at once; a bot on Auto only while the
 * computer it is using is that cloud desktop, so opening the viewer never moves it to the cloud.
 */
export function cloudDesktopTarget(id: string, bot: { computer?: string; cloudBackend?: string } | undefined, deps: {
  ownsTeamComputer: boolean;
  usingCloud: () => Promise<boolean>;
  resolve: DesktopTarget["resolve"];
}): DesktopTarget | undefined {
  if (!bot) return undefined;
  const pinned = bot.computer === "cloud" || deps.ownsTeamComputer;
  if (!pinned && (bot.computer !== undefined || bot.cloudBackend === "vps")) return undefined;
  return {
    key: id,
    async resolve(ctx) {
      if (!pinned && !(await deps.usingCloud())) throw Object.assign(new Error("This bot is not using its cloud computer right now"), { status: 409 });
      return deps.resolve(ctx);
    },
  };
}
