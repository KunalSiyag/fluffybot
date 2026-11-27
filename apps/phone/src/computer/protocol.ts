export const PAGE_GLOBAL = "fluffybotVnc";

export type PageCommand =
  | { t: "start"; session: number; password: string; viewOnly: boolean }
  | { t: "open"; session: number }
  | { t: "data"; session: number; b: string }
  | { t: "closed"; session: number; code: number; reason: string }
  | { t: "error"; session: number }
  | { t: "stop" }
  | { t: "viewOnly"; value: boolean }
  | { t: "keys"; keysyms: number[] }
  | { t: "text"; text: string };

export type PageEvent =
  | { t: "ready" }
  | { t: "send"; session: number; b: string }
  | { t: "close"; session: number }
  | { t: "connected"; session: number }
  | { t: "disconnected"; session: number; clean: boolean }
  | { t: "securityfailure"; session: number; reason: string }
  | { t: "problem"; message: string };

export const KEYSYM = {
  BackSpace: 0xff08,
  Tab: 0xff09,
  Return: 0xff0d,
  Escape: 0xff1b,
  Home: 0xff50,
  Left: 0xff51,
  Up: 0xff52,
  Right: 0xff53,
  Down: 0xff54,
  PageUp: 0xff55,
  PageDown: 0xff56,
  End: 0xff57,
  Shift: 0xffe1,
  Control: 0xffe3,
  Alt: 0xffe9,
  Super: 0xffeb,
  Delete: 0xffff,
} as const;

/** X11 keysyms: Latin-1 maps to itself, everything else to 0x01000000 + code point (X11 keysymdef.h). */
export function textKeysyms(text: string): number[] {
  const keysyms: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 10 || code === 13) keysyms.push(KEYSYM.Return);
    else if (code === 9) keysyms.push(KEYSYM.Tab);
    else if (code >= 0x20 && code <= 0xff && code !== 0x7f) keysyms.push(code);
    else if (code > 0xff) keysyms.push(0x01000000 + code);
  }
  return keysyms;
}

const LINE_SEPARATORS = new RegExp(`[${String.fromCharCode(0x2028, 0x2029)}]`, "g");

export function pageScript(commands: PageCommand[]): string {
  const payload = JSON.stringify(commands).replace(LINE_SEPARATORS, (char) => `\\u${char.charCodeAt(0).toString(16)}`);
  return `window.${PAGE_GLOBAL}&&window.${PAGE_GLOBAL}.receive(${payload});true;`;
}

const isSession = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);

export function parsePageEvent(raw: string): PageEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const event = value as Record<string, unknown>;
  switch (event.t) {
    case "ready":
      return { t: "ready" };
    case "send":
      return isSession(event.session) && typeof event.b === "string" ? { t: "send", session: event.session, b: event.b } : null;
    case "close":
    case "connected":
      return isSession(event.session) ? { t: event.t, session: event.session } : null;
    case "disconnected":
      return isSession(event.session) ? { t: "disconnected", session: event.session, clean: event.clean === true } : null;
    case "securityfailure":
      return isSession(event.session)
        ? { t: "securityfailure", session: event.session, reason: typeof event.reason === "string" ? event.reason : "" }
        : null;
    case "problem":
      return { t: "problem", message: typeof event.message === "string" ? event.message : "" };
    default:
      return null;
  }
}
