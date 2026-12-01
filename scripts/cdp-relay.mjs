#!/usr/bin/env node
// Persistent local CDP relay for Chrome 136+ `chrome://inspect/#remote-debugging`.
// Chrome listens on port 9222 via DevToolsActivePort (where /json/version returns 404)
// and prompts the user to "Allow" on every new WebSocket connection. This relay holds
// ONE approved upstream connection and exposes a standard /json/version + WebSocket
// endpoint so `cdp.mjs --port <listen>` and `northern-claim.mjs --port <listen>` work
// without re-prompting on every invocation.

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const USAGE = `Usage: cdp-relay.mjs [--listen PORT] [--active-port PATH]

Options:
  --listen PORT        Local port to expose /json/version + WebSocket (default: 9229)
  --active-port PATH   Path to Chrome DevToolsActivePort file (auto-detected if omitted)
  -h, --help           Show this help`;

const argv = process.argv.slice(2);
let listenPort = 9229;
let activePortArg = null;
while (argv.length) {
  const flag = argv.shift();
  if (flag === '--listen') listenPort = Number(argv.shift());
  else if (flag === '--active-port') activePortArg = argv.shift();
  else if (flag === '-h' || flag === '--help') { console.log(USAGE); process.exit(0); }
  else { console.error(`Unknown flag: ${flag}\n${USAGE}`); process.exit(1); }
}

function findActivePortPath(explicit) {
  if (explicit) {
    const p = resolve(explicit);
    if (!existsSync(p)) throw new Error(`DevToolsActivePort not found at ${p}`);
    return p;
  }
  const home = homedir();
  const candidates = [
    resolve(home, 'Library/Application Support/Google/Chrome/DevToolsActivePort'),
    resolve(home, '.config/google-chrome/DevToolsActivePort'),
    resolve(home, '.config/chromium/DevToolsActivePort'),
    process.env.LOCALAPPDATA ? resolve(process.env.LOCALAPPDATA, 'Google/Chrome/User Data/DevToolsActivePort') : null,
  ].filter(Boolean);
  const found = candidates.find(p => existsSync(p));
  if (!found) {
    throw new Error(
      `No Chrome DevToolsActivePort file found (checked: ${candidates.join(', ')}). ` +
      'Enable remote debugging at chrome://inspect/#remote-debugging in Chrome first.'
    );
  }
  return found;
}

const activePortPath = findActivePortPath(activePortArg);
const [chromePort, chromeWsPath] = readFileSync(activePortPath, 'utf8').trim().split(/\r?\n/);
if (!chromePort || !chromeWsPath) {
  console.error(`Error: Invalid DevToolsActivePort contents in ${activePortPath}`);
  process.exit(1);
}
const upstreamUrl = `ws://127.0.0.1:${chromePort}${chromeWsPath}`;

let approved = false;
let nextUpId = 100;
const inFlight = new Map(); // upId -> { client, origId, method }
const clients = new Set();

console.log('WAITING_FOR_APPROVAL');
const upstream = new WebSocket(upstreamUrl);

upstream.onopen = () => {
  upstream.send(JSON.stringify({ id: 1, method: 'Target.getTargets' }));
};

upstream.onmessage = ({ data }) => {
  const raw = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
  const msg = JSON.parse(raw);

  if (msg.id !== undefined) {
    if (msg.id === 1) {
      approved = true;
      console.log('READY');
      return;
    }
    const entry = inFlight.get(msg.id);
    if (!entry) return;
    inFlight.delete(msg.id);
    if (entry.method === 'Target.attachToTarget' && msg.result?.sessionId) {
      entry.client.sessions.add(msg.result.sessionId);
    }
    if (!entry.client.closed) {
      sendText(entry.client.socket, JSON.stringify({ ...msg, id: entry.origId }));
    }
    return;
  }

  if (msg.sessionId) {
    for (const c of clients) {
      if (!c.closed && c.sessions.has(msg.sessionId)) sendText(c.socket, raw);
    }
  } else {
    for (const c of clients) {
      if (!c.closed) sendText(c.socket, raw);
    }
  }
};

upstream.onclose = () => {
  for (const c of clients) {
    try { c.socket.destroy(); } catch {}
  }
  process.exit(0);
};

upstream.onerror = (err) => {
  console.error('Upstream WebSocket error:', err?.message || err);
  process.exit(1);
};

function sendFrame(socket, opcode, payloadBuf) {
  if (socket.destroyed) return;
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  socket.write(Buffer.concat([header, payloadBuf]));
}

function sendText(socket, text) {
  sendFrame(socket, 0x1, Buffer.from(text, 'utf8'));
}

const server = createServer((req, res) => {
  if (req.url === '/json/version') {
    if (!approved) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'waiting_for_approval' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${listenPort}/devtools/browser` }));
    return;
  }
  res.writeHead(404);
  res.end();
});

server.on('upgrade', (req, socket) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || !approved || upstream.readyState !== WebSocket.OPEN) {
    socket.destroy();
    return;
  }
  const accept = createHash('sha1')
    .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );

  const client = { socket, sessions: new Set(), closed: false };
  clients.add(client);

  let buf = Buffer.alloc(0);
  let fragChunks = null;

  socket.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (buf.length < offset + 2) break;
        len = buf.readUInt16BE(offset);
        offset += 2;
      } else if (len === 127) {
        if (buf.length < offset + 8) break;
        len = Number(buf.readBigUInt64BE(offset));
        offset += 8;
      }

      let mask = null;
      if (masked) {
        if (buf.length < offset + 4) break;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
      }

      if (buf.length < offset + len) break;
      const payload = Buffer.from(buf.subarray(offset, offset + len));
      buf = buf.subarray(offset + len);

      if (masked) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }

      if (opcode === 0x8) {
        sendFrame(socket, 0x8, Buffer.alloc(0));
        socket.end();
        break;
      } else if (opcode === 0x9) {
        sendFrame(socket, 0xA, payload);
      } else if (opcode === 0xA) {
        // pong: ignore
      } else if (opcode === 0x1 || opcode === 0x2) {
        if (fin) handleClientMessage(client, payload.toString('utf8'));
        else fragChunks = [payload];
      } else if (opcode === 0x0 && fragChunks) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          fragChunks = null;
          handleClientMessage(client, full.toString('utf8'));
        }
      }
    }
  });

  const cleanup = () => {
    if (client.closed) return;
    client.closed = true;
    clients.delete(client);
    if (upstream.readyState === WebSocket.OPEN) {
      for (const sid of client.sessions) {
        upstream.send(JSON.stringify({ id: nextUpId++, method: 'Target.detachFromTarget', params: { sessionId: sid } }));
      }
    }
    client.sessions.clear();
  };

  socket.on('close', cleanup);
  socket.on('error', cleanup);
});

function handleClientMessage(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (upstream.readyState !== WebSocket.OPEN) return;
  const upId = nextUpId++;
  inFlight.set(upId, { client, origId: msg.id, method: msg.method });
  upstream.send(JSON.stringify({ ...msg, id: upId }));
}

server.listen(listenPort, '127.0.0.1');
