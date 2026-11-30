const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

/** Runs an owner-supplied console command without the boat's provider or account credentials in its environment. */
export function isolatedRemoteCommand(command: string): string {
  return [
    "exec env -i",
    'HOME="$HOME"',
    'USER="${USER:-$(id -un)}"',
    'LOGNAME="${LOGNAME:-${USER:-$(id -un)}}"',
    'PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"',
    'DISPLAY="${DISPLAY:-:0}"',
    'XAUTHORITY="${XAUTHORITY:-$HOME/.Xauthority}"',
    'XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"',
    'DBUS_SESSION_BUS_ADDRESS="${DBUS_SESSION_BUS_ADDRESS:-}"',
    "/bin/bash -c",
    shellQuote(command),
  ].join(" ");
}

// Base64 over command stdout came back with a corrupted length on upstream Boat (probed 2026-08-12) and is capped at
// 1 MiB on GMI, so an inline frame is used only when its length and JPEG markers check out; otherwise it comes over HTTP.
// X11 captures leave the pointer out by default, hence scrot --pointer and ffmpeg -draw_mouse.
export const PANEL_PATH = "/tmp/fluffybot-panel.jpg";
export const PANEL_FRAME_WIDTH = 1920;
export const PANEL_FRAME_QUALITY = 85;
// ffmpeg's -q:v runs 2 (best) to 31; 3 lands near JPEG quality 85.
const PANEL_FRAME_FFMPEG_Q = 3;
const INLINE_FRAME = "fluffybot-frame:";

export interface PanelShot {
  width?: number;
  quality?: number;
  framePath?: string;
  nativeSize?: boolean;
  /** Also print the frame as `fluffybot-frame:<bytes>:<base64>`, so one command returns it. */
  inline?: boolean;
  /** Wait this long before capturing, so the screen shows the effect of an action just taken. */
  settleMs?: number;
}

export function panelShotCommand({ width = PANEL_FRAME_WIDTH, quality = PANEL_FRAME_QUALITY, framePath = PANEL_PATH, nativeSize = false, inline = false, settleMs = 0 }: PanelShot = {}): string {
  return [
    ...(settleMs > 0 ? [`sleep ${(settleMs / 1000).toFixed(2)}`] : []),
    "export DISPLAY=${DISPLAY:-:0}",
    `f=${shellQuote(framePath)}`,
    'rm -f "$f"',
    'w=$(xdotool getdisplaygeometry 2>/dev/null | cut -d" " -f1)',
    'case "$w" in ""|*[!0-9]*) w=0;; esac',
    `scrot -o -p -q ${quality} "$f" 2>/dev/null || import -window root -quality ${quality} "$f" 2>/dev/null || ffmpeg -y -f x11grab -draw_mouse 1 -i "$DISPLAY" -frames:v 1 -q:v ${PANEL_FRAME_FFMPEG_Q} "$f" >/dev/null 2>&1`,
    ...(nativeSize ? [] : [`if [ "$w" -gt ${width} ] 2>/dev/null && command -v convert >/dev/null 2>&1; then convert "$f" -resize ${width}x -quality ${quality} "$f" 2>/dev/null || true; fi`]),
    'test -s "$f" && echo captured',
    ...(inline ? [`if test -s "$f"; then printf '\\n${INLINE_FRAME}%s:' "$(stat -c %s "$f")"; base64 -w0 "$f"; echo; fi`] : []),
  ].join("; ");
}

// A compromised sandbox can answer with any size; cap what one frame may buffer.
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
export const FRAME_TOO_LARGE = "the cloud computer's frame exceeds the 8 MB limit";

/** The inline frame in a capture's stdout, or null when it is missing, cut or not a whole JPEG. */
export function inlineFrame(stdout: string): string | null {
  const at = stdout.lastIndexOf(INLINE_FRAME);
  if (at < 0) return null;
  const match = /^(\d+):([A-Za-z0-9+/]+={0,2})\s*$/.exec(stdout.slice(at + INLINE_FRAME.length));
  if (!match) return null;
  const size = Number(match[1]);
  if (size > MAX_FRAME_BYTES) throw new Error(FRAME_TOO_LARGE);
  const bytes = Buffer.from(match[2], "base64");
  const whole = bytes.length === size && size > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[size - 2] === 0xff && bytes[size - 1] === 0xd9;
  return whole ? match[2] : null;
}
