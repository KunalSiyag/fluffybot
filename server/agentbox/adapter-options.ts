import type { AgentboxClient, AgentboxPage, AgentboxSnapshot } from "./client.ts";
import type { ShellConnect } from "./shell-channel.ts";

export type SnapshotCalls = Required<Pick<AdapterOptions["client"], "createSnapshot" | "getSnapshot" | "listSnapshots" | "deleteSnapshot">>;

export interface AdapterOptions {
  client: Pick<AgentboxClient,
    "getAgent" | "launch" | "getSandbox" | "listSandboxes" | "deleteSandbox" | "pause" | "resume"
    | "execute" | "getExecution" | "cancelExecution" | "uploadFile" | "downloadFile"> & {
    /** Sandbox v2 clients implement this (metadata PATCH), which makes renames after launch work. */
    updateMetadata?(id: string, metadata: Record<string, string>): Promise<unknown>;
    createSnapshot?(sandboxId: string, metadata: Record<string, string>, idempotencyKey: string): Promise<AgentboxSnapshot>;
    getSnapshot?(id: string): Promise<AgentboxSnapshot>;
    listSnapshots?(options: { page?: number; pageSize?: number }): Promise<AgentboxPage<AgentboxSnapshot>>;
    deleteSnapshot?(id: string): Promise<void>;
    openShell?(id: string): Promise<{ url: string; token: string }>;
    closeShell?(id: string): Promise<void>;
  };
  /** Shared secret the server sends as its Boat token. */
  token: string;
  /** Agent (template) slug the sandboxes launch from. */
  agent: string;
  instanceType?: string;
  snapshotId?: string;
  /** Overrides the Agent's own data center. */
  idc?: string;
  /** Pins an Agentbox lifetime. On v1, unset keeps the platform's auto-renewing default; on v2 an unset
   * lifetime defaults to 300 s there, so the v2 client sends its own default (24 h). Expiry deletes
   * the sandbox, or pauses it when autoPause is on. */
  timeoutSeconds?: number;
  /** Sandbox v2: pause instead of deleting when the lifetime expires (the v2 client defaults this on). */
  autoPause?: boolean;
  /** Sandbox v2: require a traffic token on port URLs; breaks plain browser links, so keep off for phones. */
  secure?: boolean;
  /** `{endpoint}`, `{host}`, `{port}`, `{id}`; default `{endpoint}/vnc.html?autoconnect=1&resize=scale`. */
  desktopUrlTemplate?: string;
  desktopPort?: number;
  /** Run after a resume or a launch from a snapshot, before the computer reports ready (both are cold starts that skip
   * the image's start command). */
  resumeCommand?: string;
  /** Sandbox v2: keep each computer's disk with snapshots (see the header). Needs a client with the snapshot calls. */
  snapshots?: boolean;
  /** How long before a running computer's lifetime ends it is snapshotted. Default 30 minutes. */
  snapshotLeadSeconds?: number;
  /** How long a snapshot may stay `creating` before the computer sleeps without it. Default 10 minutes. */
  snapshotWaitMs?: number;
  /** How often running computers are checked against snapshotLeadSeconds. Default 10 minutes. */
  sweepIntervalMs?: number;
  /** Sandbox v2: run commands and small file reads over one persistent shell connection per running computer, with
   * the data-plane API as the fallback. Needs a client with openShell and closeShell. */
  shellChannel?: boolean;
  /** Transport for the shell channel; defaults to a WebSocket. */
  shellConnect?: (url: string, token: string) => ShellConnect;
  /** Run in the background each time a computer's shell channel opens, to start slow apps before they are needed. */
  warmCommand?: string;
  /** Upper bound for one command when the caller never hangs up. */
  commandMaxMs?: number;
  pollIntervalMs?: number;
  /** A created computer the server never names is forgotten after this. */
  pendingTtlMs?: number;
  maxFileBytes?: number;
  log?: (line: string) => void;
  now?: () => number;
}

export interface Pending {
  boxId: string;
  createdAt: number;
}

export interface Known {
  taskId: string;
  name: string;
}

export interface DeletionOperation {
  id: string;
  kind: "sandbox";
  targetId: string;
  status: "pending" | "processing" | "blocked" | "completed";
  stage: string | null;
  createdAt: string;
}
