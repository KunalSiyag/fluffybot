import type { UsageGroup } from "../../api-settings";
import type { Bot } from "../../types";

function compact(value: number): string {
  return value >= 100 ? Math.round(value).toString() : value.toFixed(1).replace(/\.0$/, "");
}

export function formatTokens(count: number): string {
  if (count >= 1_000_000_000) return `${compact(count / 1_000_000_000)}B`;
  if (count >= 1_000_000) return `${compact(count / 1_000_000)}M`;
  if (count >= 1_000) return `${compact(count / 1_000)}K`;
  return String(Math.round(count));
}

export function formatMoney(amount: number, currency = "USD"): string {
  if (amount > 0 && amount < 0.01) return `<${formatMoney(0.01, currency)}`;
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function relativeTime(at: number, now = Date.now()): string {
  const delta = at - now;
  const span = Math.abs(delta);
  if (span < MINUTE) return delta > 0 ? "in a moment" : "just now";
  let text: string;
  if (span < HOUR) text = `${Math.round(span / MINUTE)} min`;
  else if (span < DAY) text = plural(Math.round(span / HOUR), "hour");
  else if (span < 30 * DAY) text = plural(Math.round(span / DAY), "day");
  else return shortDate(at);
  return delta > 0 ? `in ${text}` : `${text} ago`;
}

export function shortDate(at: number): string {
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
}

export function dateTime(at: number): string {
  const date = new Date(at);
  return `${shortDate(at)}, ${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
}

export function countdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function canonicalZone(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return zone;
  }
}

export function sameTimeZone(a: string, b: string): boolean {
  return a === b || canonicalZone(a) === canonicalZone(b);
}

export function zoneOffset(zone: string): string {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    return "";
  }
}

export interface UsageTotals {
  turns: number;
  input: number;
  output: number;
  costUsd: number | null;
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

export function botUsage(bot: Bot): UsageTotals {
  const totals: UsageTotals = { turns: 0, input: 0, output: 0, costUsd: null };
  for (const task of bot.tasks ?? []) {
    if (!("usage" in task) || !task.usage || typeof task.usage !== "object") continue;
    const usage = task.usage as Record<string, unknown>;
    totals.turns += count(usage.turns);
    totals.input += count(usage.input);
    totals.output += count(usage.output);
    if (typeof usage.costUsd === "number" && Number.isFinite(usage.costUsd)) totals.costUsd = (totals.costUsd ?? 0) + usage.costUsd;
  }
  return totals;
}

export function sumUsage(items: UsageTotals[]): UsageTotals {
  return items.reduce<UsageTotals>(
    (sum, item) => ({
      turns: sum.turns + item.turns,
      input: sum.input + item.input,
      output: sum.output + item.output,
      costUsd: item.costUsd === null ? sum.costUsd : (sum.costUsd ?? 0) + item.costUsd,
    }),
    { turns: 0, input: 0, output: 0, costUsd: null },
  );
}

export function groupCost(group: UsageGroup, currency: string | undefined): string | null {
  if (currency && group.billableUsd !== null) return formatMoney(group.billableUsd, currency);
  if (group.costUsd !== null) return `${group.estimatedUsd ? "~" : ""}${formatMoney(group.costUsd)}`;
  return null;
}

export function usageHeadline(cost: string | null, tokens: number): string {
  if (cost) return cost;
  return tokens > 0 ? `${formatTokens(tokens)} tokens` : "";
}
