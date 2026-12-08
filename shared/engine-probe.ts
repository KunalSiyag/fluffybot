/** Why an engine's CLI gave no version: `missing`, it is not there (installing it is the fix); `slow`, it did not answer
 * in time; `failed`, it exited with an error or was killed. Slow and failed are worth checking again, not reinstalling. */
export type EngineProbe = "missing" | "slow" | "failed";

/** A read that says nothing final about the engine: its CLI is there, but did not answer this time. */
export function inconclusiveProbe(snapshot: { state: string; probe?: EngineProbe } | undefined): boolean {
  return snapshot?.state === "unavailable" && (snapshot.probe === "slow" || snapshot.probe === "failed");
}
