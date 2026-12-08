import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, createServer, type Socket } from "node:net";
import { describe, expect, it } from "vitest";

import { loopbackPeer, procAddress, readTable, socketOwner } from "./loopback-peer.ts";

const TABLE = `  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode
   0: 0100007F:225F 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1001        0 1 1 0000000000000000 100 0 0 10 0
   1: 0100007F:D431 0100007F:225F 01 00000000:00000000 00:00000000 00000000  1002        0 2 1 0000000000000000 20 4 30 10 -1
   2: 0100007F:225F 0100007F:D431 01 00000000:00000000 00:00000000 00000000  1001        0 3 1 0000000000000000 20 4 30 10 -1
   3: 0200007F:D432 0100007F:225F 01 00000000:00000000 00:00000000 00000000  1001        0 4 1 0000000000000000 20 4 30 10 -1
   4: 0100007F:D433 0100007F:225F 01 00000000:00000000 00:00000000 00000000  1001        0 5 1 0000000000000000 20 4 30 10 -1
`;

describe("telling whose process is on the other end of a loopback connection", () => {
  it("reads Linux's socket table addresses", () => {
    expect(procAddress("0100007F")).toBe("127.0.0.1");
    expect(procAddress("00000000000000000000000001000000")).toBe("::1");
    expect(procAddress("0000000000000000FFFF00000100007F")).toBe("127.0.0.1");
    expect(procAddress("zz")).toBeNull();
  });

  it("finds the peer's own socket by the whole address pair, never by ports alone", () => {
    const server = { address: "127.0.0.1", port: 0x225f };
    expect(socketOwner(TABLE, { address: "127.0.0.1", port: 0xd431 }, server)).toBe(1002);
    expect(socketOwner(TABLE, { address: "::ffff:127.0.0.1", port: 0xd433 }, server)).toBe(1001);
    expect(socketOwner(TABLE, { address: "127.0.0.1", port: 0xd432 }, server)).toBeNull();
    expect(socketOwner(TABLE, { address: "127.0.0.2", port: 0xd432 }, server)).toBe(1001);
  });

  it("says server only for this user's own socket, and other for anything it cannot prove", () => {
    const read = (path: string) => (path === "/proc/net/tcp" ? TABLE : "header\n");
    const ends = (port: number) => ({ remoteAddress: "127.0.0.1", remotePort: port, localAddress: "127.0.0.1", localPort: 0x225f });
    expect(loopbackPeer(ends(0xd433), read, 1001)).toBe("server");
    expect(loopbackPeer(ends(0xd431), read, 1001)).toBe("other");
    expect(loopbackPeer(ends(0xd499), read, 1001)).toBe("other");
    expect(loopbackPeer({}, read, 1001)).toBe("other");
    expect(loopbackPeer(ends(0xd433), () => { throw new Error("no /proc"); }, 1001)).toBe("other");
    expect(loopbackPeer(ends(0xd433), () => null, 1001)).toBe("other");
  });

  it("reads the tables once per connection, and refuses one past its size bound", () => {
    let reads = 0;
    const socket = { remoteAddress: "127.0.0.1", remotePort: 0xd433, localAddress: "127.0.0.1", localPort: 0x225f };
    const read = (path: string) => { reads += 1; return path === "/proc/net/tcp" ? TABLE : "header\n"; };
    for (let index = 0; index < 5; index += 1) expect(loopbackPeer(socket, read, 1001)).toBe("server");
    expect(reads).toBe(1);
    const dir = mkdtempSync(join(tmpdir(), "fluffybot-peer-table-")), path = join(dir, "tcp");
    writeFileSync(path, TABLE);
    expect(readTable(path)).toBe(TABLE);
    expect(readTable(path, TABLE.length - 1)).toBeNull();
    rmSync(dir, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== "linux")("knows a connection from this very process is its own user's", async () => {
    const accepted = new Promise<Socket>((resolve) => {
      const server = createServer((socket) => { resolve(socket); server.close(); });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address && typeof address === "object") connect(address.port, "127.0.0.1");
      });
    });
    const socket = await accepted;
    expect(loopbackPeer(socket)).toBe("server");
    const { remoteAddress, remotePort, localAddress, localPort } = socket;
    expect(loopbackPeer({ remoteAddress, remotePort, localAddress, localPort }, undefined, (process.getuid?.() ?? 0) + 1)).toBe("other");
    socket.destroy();
  });
});
