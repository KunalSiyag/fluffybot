import { ENVIRONMENT_PATH, wellKnownPaths } from "./server-identity.generated.mjs";

/**
 * Asks a server of any age for its environment descriptor: `ask(path)` at the path a server answers it now, then at the
 * one an older server answers it, while the answer is `missing` (not ok) or the asking throws an HTTP answer (an error
 * with a `status`). Returns the first answer that is not missing; when none is, the current path's answer or error.
 * A server that does not answer at all (an error without a status) is asked once.
 */
export async function askEnvironment(ask, missing = (answer) => answer?.ok === false) {
  let first;
  for (const path of wellKnownPaths(ENVIRONMENT_PATH)) {
    try {
      const answer = await ask(path);
      if (!missing(answer)) return answer;
      first ??= { answer };
    } catch (error) {
      if (typeof error?.status !== "number") throw error;
      first ??= { error };
    }
  }
  if ("error" in first) throw first.error;
  return first.answer;
}
