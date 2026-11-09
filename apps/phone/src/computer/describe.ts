import type { ComputerStatusResponse } from "../api-computer";

export type ComputerState = "none" | "asleep" | "starting" | "ready" | "error" | "unknown";

export type SetupNeed = "not-cloud" | "unconfigured" | "missing";

export interface ComputerDetail {
  state: ComputerState;
  setup: SetupNeed | null;
  backend: "box" | "vps";
  boxState: string | null;
  viewerTarget: string | null;
  desktopAvailable: boolean;
  teamComputer: { id: string; name: string } | null;
  manageable: boolean;
  problem: string;
}

const READY = new Set(["idle", "ready", "running"]);
const ASLEEP = new Set(["archived", "archiving", "stopped"]);

function setupDetail(setup: SetupNeed, backend: "box" | "vps", manageable: boolean): ComputerDetail {
  return {
    state: "none",
    setup,
    backend,
    boxState: null,
    viewerTarget: null,
    desktopAvailable: false,
    teamComputer: null,
    manageable,
    problem: "",
  };
}

export function boxComputerState(state: string): ComputerState {
  if (READY.has(state)) return "ready";
  if (ASLEEP.has(state)) return "asleep";
  if (state === "error") return "error";
  return "starting";
}

export function describeComputer(bot: { id: string; computer?: string }, status: ComputerStatusResponse): ComputerDetail {
  const explicitCloud = bot.computer === "cloud";
  const problem = typeof status.problem === "string" ? status.problem : "";
  if (status.backend === "vps") {
    if (!status.configured) return setupDetail("unconfigured", "vps", false);
    if (status.container === "missing") return setupDetail("missing", "vps", false);
    const state: ComputerState = status.container === "stopped" ? "asleep" : status.ready ? "ready" : "error";
    return {
      state,
      setup: null,
      backend: "vps",
      boxState: status.container ?? null,
      viewerTarget: state === "ready" ? `vps/${bot.id}` : null,
      desktopAvailable: status.desktopReady !== false,
      teamComputer: null,
      manageable: false,
      problem: state === "error" ? problem || "The VPS computer is not ready." : problem,
    };
  }

  const team = status.teamComputer && typeof status.teamComputer.id === "string" ? status.teamComputer : null;
  if (!team && status.surface !== undefined && status.surface !== "cloud") return setupDetail("not-cloud", "box", true);
  if (!status.configured) {
    return team
      ? { ...setupDetail("unconfigured", "box", false), state: "error", setup: null, teamComputer: team, problem: problem || "Cloud computers are not set up on this server." }
      : setupDetail("unconfigured", "box", false);
  }
  const box = status.box ?? null;
  if (!box) {
    if (team) return { ...setupDetail("missing", "box", false), state: "error", setup: null, teamComputer: team, problem: problem || "This team computer has not been created yet." };
    return setupDetail(explicitCloud ? "missing" : "not-cloud", "box", true);
  }
  const state = boxComputerState(box.state);
  return {
    state,
    setup: null,
    backend: "box",
    boxState: box.state,
    viewerTarget: team ? `cloud/computer_${team.id}` : explicitCloud ? `cloud/${bot.id}` : null,
    desktopAvailable: box.desktopAvailable !== false,
    teamComputer: team,
    manageable: explicitCloud && !team,
    problem: state === "error" ? problem || "The cloud computer reported an error." : problem,
  };
}

export function computerLabel(state: ComputerState, busy: boolean): string {
  switch (state) {
    case "none":
      return "Not set up";
    case "asleep":
      return "Asleep";
    case "starting":
      return "Starting…";
    case "ready":
      return busy ? "Working…" : "Idle";
    case "error":
      return "Unavailable";
    case "unknown":
      return "";
  }
}
