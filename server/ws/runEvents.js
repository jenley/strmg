import crypto from 'node:crypto';

const MAX_SUBSCRIBERS = 100;
const MAX_FILE_CHANGE_SUBSCRIBERS = 50;

export function createRunEventHub({ getSetting, getRunById, hashValue, sanitizeText }) {
  const runSubscribers = new Map();
  const fileChangeSubscribers = new Set();
  let totalRunSubCount = 0;  // 维护计数器，避免每次遍历
  const HEARTBEAT_INTERVAL = 30_000;
  let heartbeatTimer = null;

  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      if (!runSubscribers.size && !fileChangeSubscribers.size) { stopHeartbeat(); return; }
      pruneDeadClients();
    }, HEARTBEAT_INTERVAL);
  }

  function stopHeartbeat() { if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; } }

  function pruneDeadClients() {
    for (const [runId, subs] of runSubscribers) {
      for (const client of subs) {
        if (client.socket.destroyed) unsub(client);
      }
      if (!subs.size) runSubscribers.delete(runId);
    }
    for (const client of fileChangeSubscribers) {
      if (client.socket.destroyed) unsub(client);
    }
  }

  function handleWebSocketUpgrade(req, socket) {
    if (!req.url?.startsWith('/ws/runs')) { socket.destroy(); return; }
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const token = sanitizeText(url.searchParams.get('token'));
    const tokenHash = getSetting('session_token_hash');
    if (!token || !tokenHash || tokenHash !== hashValue(token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); socket.destroy(); return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.destroy(); return; }
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade',`Sec-WebSocket-Accept: ${accept}`,'',''].join('\r\n'));

    const client = { socket, runId: '', fileChanges: false };
    socket.on('data', (buffer) => {
      const msg = decodeFrame(buffer);
      if (!msg) return;
      try {
        const payload = JSON.parse(msg);
        if (payload?.type === 'subscribeRun') {
          const runId = sanitizeText(payload.runId);
          if (!runId) return;
          unsub(client);
          // 限制订阅数 (使用计数器，O(1))
          if (totalRunSubCount >= MAX_SUBSCRIBERS) return;
          client.runId = runId;
          if (!runSubscribers.has(runId)) runSubscribers.set(runId, new Set());
          runSubscribers.get(runId).add(client);
          totalRunSubCount++;
          const run = getRunById(runId);
          if (run) sendJson(client.socket, { type: 'runSnapshot', run });
        } else if (payload?.type === 'subscribeFileChanges') {
          unsub(client);
          if (fileChangeSubscribers.size >= MAX_FILE_CHANGE_SUBSCRIBERS) return;
          client.fileChanges = true;
          fileChangeSubscribers.add(client);
        }
      } catch {}
    });
    socket.on('close', () => unsub(client));
    socket.on('error', () => unsub(client));
    startHeartbeat();
  }

  function unsub(client) {
    if (client.runId) {
      const subs = runSubscribers.get(client.runId);
      if (subs) { subs.delete(client); totalRunSubCount--; if (!subs.size) runSubscribers.delete(client.runId); }
      client.runId = '';
    }
    if (client.fileChanges) {
      fileChangeSubscribers.delete(client);
      client.fileChanges = false;
    }
  }

  function broadcastRunSnapshot(runId) {
    const subs = runSubscribers.get(runId);
    if (!subs?.size) return;
    const run = getRunById(runId);
    if (!run) return;
    for (const client of subs) {
      if (!sendJson(client.socket, { type: 'runSnapshot', run })) unsub(client);
    }
  }

  function broadcastRunPatch(runId, patch) {
    const subs = runSubscribers.get(runId);
    if (!subs?.size) return;
    for (const client of subs) {
      if (!sendJson(client.socket, { type: 'runPatch', runId, patch })) unsub(client);
    }
  }

  function broadcastFileChange(taskId, change) {
    for (const client of fileChangeSubscribers) {
      if (!sendJson(client.socket, { type: 'fileChange', taskId, change })) unsub(client);
    }
  }

  return { handleWebSocketUpgrade, broadcastRunSnapshot, broadcastRunPatch, broadcastFileChange };
}

function sendJson(socket, payload) {
  if (socket.destroyed) return false;
  try {
    socket.write(encodeFrame(JSON.stringify(payload)));
    return true;
  } catch {
    return false;
  }
}

function encodeFrame(message, opcode = 0x1) {
  const payload = Buffer.from(message);
  const len = payload.length;
  const fin = 0x80 | opcode;
  if (len < 126) return Buffer.concat([Buffer.from([fin, len]), payload]);
  if (len < 65536) {
    const h = Buffer.alloc(4); h[0] = fin; h[1] = 126; h.writeUInt16BE(len, 2);
    return Buffer.concat([h, payload]);
  }
  const h = Buffer.alloc(10); h[0] = fin; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([h, payload]);
}

function decodeFrame(buffer) {
  if (buffer.length < 6) return '';
  const opcode = buffer[0] & 0x0f;
  if (opcode !== 0x1) return '';
  const masked = Boolean(buffer[1] & 0x80);
  let length = buffer[1] & 0x7f, offset = 2;
  if (length === 126) { length = buffer.readUInt16BE(offset); offset += 2; }
  else if (length === 127) { length = Number(buffer.readBigUInt64BE(offset)); offset += 8; }
  if (!masked || buffer.length < offset + 4 + length) return '';
  const mask = buffer.subarray(offset, offset + 4); offset += 4;
  const payload = Buffer.alloc(length);
  for (let i = 0; i < length; i++) payload[i] = buffer[offset + i] ^ mask[i % 4];
  return payload.toString('utf8');
}
