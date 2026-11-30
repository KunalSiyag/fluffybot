export const INCLUDED_BOAT_UNAVAILABLE = "The cloud computers included with your Cloud plan aren't available right now. Try again later.";
export const boatServiceName = (included: boolean) => included ? "FluffyBot Cloud's computer service" : "boat.dev";

export function boatErrorMessage(status: number, what: string, body?: any, included = false): string {
  const theirs = typeof body?.message === "string" ? body.message.trim() : "";
  const link = typeof body?.error?.details?.billingUrl === "string" ? body.error.details.billingUrl : "";
  if (status === 402) {
    return [theirs || "boat.dev needs a paid Boat plan before it will create a computer.", link].filter(Boolean).join(" ");
  }
  if (status === 401 || status === 403) {
    if (included) return INCLUDED_BOAT_UNAVAILABLE;
    return "boat.dev rejected your Boat API key — paste a current one in Settings → API keys";
  }
  if (status === 429) {
    return theirs || "boat.dev is rate-limiting this account — wait a minute and try again";
  }
  return theirs ? `${what} failed: ${theirs}` : `${what} failed (${status})`;
}

export function boatRefusal(status: number, what: string, body?: any, included = false): Error & { boatStatus: number; boatCode?: string } {
  const code = body?.error?.code ?? body?.code;
  return Object.assign(new Error(boatErrorMessage(status, what, body, included)), {
    boatStatus: status, ...(typeof code === "string" && /^[a-z0-9_]{1,64}$/.test(code) ? { boatCode: code } : {}),
  });
}
