// Whose process is at the other end of a loopback TCP connection, from Linux's socket tables (/proc/net/tcp and tcp6:
// `sl local_address rem_address st ... uid ...`, addresses as hex words in host byte order). When bots run as their own
// user, a loopback request from one is a bot's shell, so it gets `service` trust whatever the server's own setting.
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";

export type LoopbackPeer = "server" | "other";

/** `127.0.0.1` from `0100007F` (one little-endian word), or the IPv6 text from four. */
export function procAddress(hex: string): string | null {
  if (hex.length === 8) {
    const word = Number.parseInt(hex, 16);
    if (!Number.isFinite(word)) return null;
    return [word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff].join(".");
  }
  if (hex.length !== 32) return null;
  const bytes: number[] = [];
  for (let index = 0; index < 32; index += 8) {
    const word = Number.parseInt(hex.slice(index, index + 8), 16);
    if (!Number.isFinite(word)) return null;
    bytes.push(word & 0xff, (word >>> 8) & 0xff, (word >>> 16) & 0xff, (word >>> 24) & 0xff);
  }
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) return bytes.slice(12).join(".");
  const groups: string[] = [];
  for (let index = 0; index < 16; index += 2) groups.push(((bytes[index]! << 8) | bytes[index + 1]!).toString(16));
  return plainAddress(groups.join(":"));
}

/** One spelling per address: IPv4 for a mapped one, RFC 5952's for IPv6 (the URL parser's). */
function plainAddress(address: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return mapped[1]!;
  if (isIPv4(address) || !address.includes(":")) return address;
  try { return new URL(`http://[${address}]`).hostname.slice(1, -1); } catch { return address.toLowerCase(); }
}

export interface Endpoint { address: string; port: number }

/** The uid owning the socket whose local end is `peer` and remote end is `server`, from one table's text. */
export function socketOwner(table: string, peer: Endpoint, server: Endpoint): number | null {
  const want = { local: `${plainAddress(peer.address)}:${peer.port}`, remote: `${plainAddress(server.address)}:${server.port}` };
  for (const line of table.split("\n").slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 8) continue;
    const end = (column: string) => {
      const [address, port] = column.split(":");
      const text = address ? procAddress(address) : null;
      return text && port ? `${text}:${Number.parseInt(port, 16)}` : null;
    };
    if (end(columns[1]!) === want.local && end(columns[2]!) === want.remote) {
      const uid = Number(columns[7]);
      return Number.isInteger(uid) ? uid : null;
    }
  }
  return null;
}

/** `server` only when the connection's other end is a socket of this process's own user; anything unproven is `other`. */
export function loopbackPeer(
  socket: { remoteAddress?: string; remotePort?: number; localAddress?: string; localPort?: number },
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
  ownUid: number = process.getuid?.() ?? -1,
): LoopbackPeer {
  const { remoteAddress, remotePort, localAddress, localPort } = socket;
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return "other";
  const peer = { address: remoteAddress, port: remotePort }, server = { address: localAddress, port: localPort };
  for (const table of isIPv4(plainAddress(remoteAddress)) ? ["/proc/net/tcp", "/proc/net/tcp6"] : ["/proc/net/tcp6"]) {
    let text: string;
    try { text = read(table); } catch { continue; }
    const uid = socketOwner(text, peer, server);
    if (uid !== null) return uid === ownUid ? "server" : "other";
  }
  return "other";
}
