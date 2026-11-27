// End-to-end for rootfs/usr/local/bin/fluffybot-vnc-relay: a fake FluffyBot server answers the
// relay's handshake, splices on a fake viewer's handshake, and bytes must flow between the
// viewer (masked WebSocket client frames) and a fake x11vnc (raw TCP).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RELAY = path.join(path.dirname(fileURLToPath(import.meta.url)), "rootfs/usr/local/bin/fluffybot-vnc-relay");
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const accept = (key) => crypto.createHash("sha1").update(key + WS_GUID).digest("base64");

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function readHead(socket) {
  return new Promise((resolve) => {
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end === -1) return;
      socket.off("data", onData);
      resolve({ head: buffer.subarray(0, end).toString("latin1"), rest: buffer.subarray(end + 4) });
    };
    socket.on("data", onData);
  });
}

/** A client-dialect (masked) WebSocket frame. */
function maskedFrame(opcode, payload) {
  const mask = crypto.randomBytes(4);
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  let header;
  if (body.length < 126) header = Buffer.from([0x80 | opcode, 0x80 | body.length]);
  else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(body.length, 2);
  }
  return Buffer.concat([header, mask, body]);
}

/** Reads one unmasked server-dialect frame; resolves {opcode, payload}. */
function readFrame(socket, first = Buffer.alloc(0)) {
  return new Promise((resolve, reject) => {
    let buffer = first;
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 2) return;
      const opcode = buffer[0] & 0x0f;
      assert.equal(buffer[1] & 0x80, 0, "server-side frames must not be masked");
      let length = buffer[1] & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }
      if (buffer.length < offset + length) return;
      socket.off("data", onData);
      const payload = Buffer.from(buffer.subarray(offset, offset + length));
      const leftover = buffer.subarray(offset + length);
      resolve({ opcode, payload, next: (extra) => readFrame(socket, Buffer.concat([leftover, extra ?? Buffer.alloc(0)])) });
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });
}

function runRelay(args, env = {}) {
  const child = spawn(process.execPath, [RELAY, ...args], { env: { ...process.env, ...env } });
  child.stderr.setEncoding("utf8");
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return { child, stderr: () => stderr };
}

test("viewer bytes reach VNC and VNC bytes reach the viewer, with ping/pong and a clean close", async (t) => {
  const vnc = net.createServer((socket) => {
    socket.write("RFB 003.008\n");
    socket.on("data", (data) => {
      if (data.toString("latin1") === "HELLO") socket.write("WORLD");
    });
  });
  const vncPort = await listen(vnc);
  t.after(() => vnc.close());

  const seen = { relayPath: null };
  const done = new Promise((resolveDone, rejectDone) => {
    const server = net.createServer(async (socket) => {
      try {
        const relayHello = await readHead(socket);
        seen.relayPath = relayHello.head.split(" ")[1];
        const relayKey = /sec-websocket-key:\s*(\S+)/i.exec(relayHello.head)[1];
        socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
          + `Sec-WebSocket-Accept: ${accept(relayKey)}\r\n\r\n`);
        // The server splices: the viewer's own upgrade request is written onto the relay socket.
        const viewerKey = crypto.randomBytes(16).toString("base64");
        socket.write("GET /websockify HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
          + `Sec-WebSocket-Key: ${viewerKey}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
        const viewerAnswer = await readHead(socket);
        assert.match(viewerAnswer.head, /^HTTP\/1\.1 101\b/);
        assert.equal(/sec-websocket-accept:\s*(\S+)/i.exec(viewerAnswer.head)[1], accept(viewerKey));

        const banner = await readFrame(socket, viewerAnswer.rest);
        assert.deepEqual([banner.opcode, banner.payload.toString("latin1")], [0x2, "RFB 003.008\n"]);

        socket.write(maskedFrame(0x2, "HELLO"));
        const world = await banner.next();
        assert.deepEqual([world.opcode, world.payload.toString("latin1")], [0x2, "WORLD"]);

        socket.write(maskedFrame(0x9, "tick"));
        const pong = await world.next();
        assert.deepEqual([pong.opcode, pong.payload.toString("latin1")], [0xa, "tick"]);

        socket.write(maskedFrame(0x8, ""));
        socket.once("close", () => resolveDone());
      } catch (error) {
        rejectDone(error);
      }
    });
    listen(server).then((port) => {
      const { child } = runRelay([`ws://127.0.0.1:${port}/api/computer-relay/testtoken`], { FLUFFYBOT_VNC_PORT: String(vncPort) });
      child.once("exit", (code) => { try { assert.equal(code, 0); } catch (error) { rejectDone(error); } });
      t.after(() => { child.kill(); server.close(); });
    });
  });
  await done;
  assert.equal(seen.relayPath, "/api/computer-relay/testtoken");
});

test("a refused relay handshake exits nonzero and says why", async () => {
  const server = net.createServer(async (socket) => {
    await readHead(socket);
    socket.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
  });
  const port = await listen(server);
  const { child, stderr } = runRelay([`ws://127.0.0.1:${port}/api/computer-relay/expired`]);
  const code = await new Promise((resolve) => child.once("exit", resolve));
  server.close();
  assert.equal(code, 1);
  assert.match(stderr(), /refused the relay handshake \(404\)/);
});

test("arguments are validated", async () => {
  const { child, stderr } = runRelay(["https://example.com/not-websocket"]);
  const code = await new Promise((resolve) => child.once("exit", resolve));
  assert.equal(code, 1);
  assert.match(stderr(), /usage/);
});
