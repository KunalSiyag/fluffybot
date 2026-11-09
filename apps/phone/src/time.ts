export function messageTime(value: string | number | undefined): number {
  if (typeof value === "number") return value;
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function formatInboxTime(isoOrMs: string | number | undefined): string {
  const timestamp = messageTime(isoOrMs);
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  if (startDate === startToday) {
    return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  }
  if (startDate === startToday - 86_400_000) return "Yesterday";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
