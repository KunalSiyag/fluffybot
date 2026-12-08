// Whose process is at the other end of a loopback TCP connection, from Linux's socket tables (/proc/net/tcp and tcp6:
// `sl local_address rem_address st ... uid ...`, addresses as hex words in host byte order). When bots run as their own
// user, a loopback request from one is a bot's shell, so it gets `service` trust whatever the server's own setting.
import { closeSync, openSync, readSync } from "node:fs";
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

/** Security: a table past this size is not read, and its peer is `other`, so a flood of sockets costs one bounded read. */
export const TABLE_MAX_BYTES = 4 * 1024 * 1024;

/** The table's text, or null when it is larger than `TABLE_MAX_BYTES`. */
export function readTable(path: string, max = TABLE_MAX_BYTES): string | null {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(max + 1);
    let length = 0;
    for (let read; length <= max && (read = readSync(fd, buffer, length, max + 1 - length, null)) > 0;) length += read;
    return length > max ? null : buffer.toString("utf8", 0, length);
  } finally {
    closeSync(fd);
  }
}

type PeerSocket = { remoteAddress?: string; remotePort?: number; localAddress?: string; localPort?: number };
const known = new WeakMap<object, LoopbackPeer>();

/** `server` only when the connection's other end is a socket of this process's own user; anything unproven is `other`.
 * A connection's answer is kept for its life, since its two ends never change. */
export function loopbackPeer(socket: PeerSocket, read: (path: string) => string | null = readTable, ownUid: number = process.getuid?.() ?? -1): LoopbackPeer {
  const kept = known.get(socket);
  if (kept) return kept;
  const peer = findPeer(socket, read, ownUid);
  known.set(socket, peer);
  return peer;
}

function findPeer(socket: PeerSocket, read: (path: string) => string | null, ownUid: number): LoopbackPeer {
  const { remoteAddress, remotePort, localAddress, localPort } = socket;
  if (!remoteAddress || !remotePort || !localAddress || !localPort) return "other";
  const peer = { address: remoteAddress, port: remotePort }, server = { address: localAddress, port: localPort };
  for (const table of isIPv4(plainAddress(remoteAddress)) ? ["/proc/net/tcp", "/proc/net/tcp6"] : ["/proc/net/tcp6"]) {
    let text: string | null;
    try { text = read(table); } catch { continue; }
    if (text === null) return "other";
    const uid = socketOwner(text, peer, server);
    if (uid !== null) return uid === ownUid ? "server" : "other";
  }
  return "other";
}
