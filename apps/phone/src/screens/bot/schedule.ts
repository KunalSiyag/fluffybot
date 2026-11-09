import type { RoutineHoldCause, RoutineSchedule } from "../../api-settings";
import { dateTime, shortDate } from "../account/format";

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const plainClock = (time: string) => time.replace(/^0(\d):/, "$1:");

function plainWeekdays(weekdays: readonly number[]): string {
  const days = [...weekdays].sort((a, b) => a - b).join(",");
  if (days === "0,1,2,3,4,5,6") return "Every day";
  if (days === "1,2,3,4,5") return "Weekdays";
  if (days === "0,6") return "Weekends";
  return weekdays.map((day) => WEEKDAYS[day] ?? "").filter(Boolean).join(", ");
}

function genericZoneName(zone: string): string | null {
  try {
    const name = new Intl.DateTimeFormat("en", { timeZone: zone, timeZoneName: "shortGeneric" })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    return name && !/^(?:[A-Z]{1,5}|GMT.*|UTC.*)$/.test(name) ? name.replace(/ Time$/, " time") : null;
  } catch {
    return null;
  }
}

function plainTimeZone(zone: string): string {
  if (/^(?:Etc\/)?(?:UTC|UCT|GMT|Universal|Zulu|Greenwich)(?:[+-]0)?$/i.test(zone.trim())) return "UTC";
  const city = zone.split("/").pop()?.replace(/_/g, " ").trim();
  return genericZoneName(zone) ?? (city ? `${city} time` : zone);
}

function cronLabel(expression: string, timeZone: string): string {
  const [minute, hour, day, month, weekday] = expression.trim().split(/\s+/);
  let label = `Cron ${expression}`;
  if (/^\d+$/.test(minute ?? "") && /^\d+$/.test(hour ?? "")) {
    const time = `${Number(hour)}:${(minute ?? "").padStart(2, "0")}`;
    const monthDay = /^\d+$/.test(day ?? "") ? Number(day) : null;
    if (weekday === "*" && month === "*") {
      if (day === "*") label = `Every day at ${time}`;
      else if (day === "L") label = `Monthly on the last day at ${time}`;
      else if (monthDay !== null) label = `Monthly on day ${monthDay} at ${time}`;
    } else if (weekday === "*" && /^\d+$/.test(month ?? "") && monthDay !== null) {
      const name = MONTHS[Number(month) - 1];
      if (name) label = `Yearly on ${name} ${monthDay} at ${time}`;
    } else if (day === "*" && month === "*") {
      if (weekday === "1-5" || weekday?.toUpperCase() === "MON-FRI") label = `Every weekday at ${time}`;
      else if (/^[0-7]$/.test(weekday ?? "")) label = `Weekly on ${WEEKDAYS[Number(weekday) % 7]} at ${time}`;
      else {
        const nth = /^([0-7])#([1-5]|L)$/i.exec(weekday ?? "");
        if (nth) {
          const order = nth[2]?.toUpperCase() === "L" ? "last" : ["", "first", "second", "third", "fourth", "fifth"][Number(nth[2])];
          label = `Monthly on the ${order} ${WEEKDAYS[Number(nth[1]) % 7]} at ${time}`;
        }
      }
    }
  }
  return `${label} ${plainTimeZone(timeZone)}`;
}

function every(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "Every day" : `Every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
  return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
}

export function scheduleSummary(schedule: RoutineSchedule): string {
  switch (schedule.type) {
    case "once":
      return `Once, ${dateTime(schedule.at)}`;
    case "daily":
      return `${plainWeekdays(schedule.weekdays)} at ${plainClock(schedule.time)}`;
    case "interval": {
      const parts = [every(schedule.everyMinutes)];
      if (schedule.weekdays?.length && schedule.weekdays.length < 7) {
        const days = plainWeekdays(schedule.weekdays);
        parts.push(`on ${days === "Weekdays" || days === "Weekends" ? days.toLowerCase() : days}`);
      }
      if (schedule.window) parts.push(`from ${plainClock(schedule.window.start)} to ${plainClock(schedule.window.end)}`);
      if (schedule.endsAt) parts.push(`until ${shortDate(schedule.endsAt)}`);
      return parts.join(" ");
    }
    case "cron":
      return cronLabel(schedule.expression, schedule.timeZone);
    case "limit_reset": {
      const engine = schedule.engine.charAt(0).toUpperCase() + schedule.engine.slice(1);
      return schedule.repeat === "every_reset" ? `Each time the ${engine} limit resets` : `When the ${engine} limit resets`;
    }
    default:
      return "Custom schedule";
  }
}

export const HOLD_REASONS: Record<RoutineHoldCause, string> = {
  plan_cancelled: "Paused because the plan was cancelled.",
  no_engine: "Paused until an AI is signed in again.",
  no_connections: "Paused until an app is connected again.",
};
