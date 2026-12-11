import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { sanitizeRoom } from '@hearthguard/shared';
import { Room } from './room';

const PORT = Number(process.env.PORT ?? 8080);
const ROOM_IDLE_MS = 5 * 60 * 1000;
const CLIENT_DIST = resolve(dirname(fileURLToPath(import.meta.url)), '../../client/dist');

const log = (msg: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);
const rooms = new Map<string, Room>();

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon',
};

// Serves the production client build (npm start). In dev, Vite serves the client and proxies /ws here.
const http = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: [...rooms.values()].map((r) => ({ id: r.id, players: r.size, modifiedChunks: r.world.modifiedChunkCount })) }));
    return;
  }
  if (!existsSync(CLIENT_DIST)) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('Hearthguard server is running. Start the client with `npm run dev` (port 5173) or build it with `npm run build`.');
    return;
  }
  let file = normalize(join(CLIENT_DIST, decodeURIComponent(url.pathname)));
  if (!file.startsWith(CLIENT_DIST) || !existsSync(file) || statSync(file).isDirectory()) file = join(CLIENT_DIST, 'index.html');
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 2 * 1024 * 1024 });

http.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== '/ws') return socket.destroy();
  const roomId = sanitizeRoom(url.searchParams.get('room')) ?? 'lobby';
  wss.handleUpgrade(req, socket, head, (ws) => {
    let room = rooms.get(roomId);
    if (!room) {
      room = openRoom(roomId);
    }
    if (room.isFull) {
      ws.send(JSON.stringify({ t: 'error', message: `Room "${roomId}" is full (4 Commanders max).` }));
      ws.close();
      return;
    }
    room.addPlayer(ws, url.searchParams.get('name'));
  });
});

function openRoom(roomId: string): Room {
  const room = new Room(roomId, log);
  rooms.set(roomId, room);
  log(`room ${roomId}: created (seed ${room.world.seed})`);
  // /load: drop this instance and let the reconnecting clients rebuild it from disk.
  room.onReloadRequest = () => {
    room.stop();
    rooms.delete(roomId);
    setTimeout(() => room.kickAll(), 150);
  };
  return room;
}

const saveAll = (why: string) => {
  for (const room of rooms.values()) {
    try { room.save(); } catch (e) { log(`room ${room.id}: save on ${why} failed: ${(e as Error).message}`); }
  }
};
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => { log(`${sig}: saving ${rooms.size} room(s) before exit`); saveAll(sig); process.exit(0); });
}

// Rooms empty for a while are saved to disk and unloaded; the next visitor loads them back.
setInterval(() => {
  for (const [id, room] of rooms) {
    if (room.size === 0 && Date.now() - room.emptySince > ROOM_IDLE_MS) {
      try { room.save(); } catch (e) { log(`room ${id}: save failed: ${(e as Error).message}`); }
      room.stop();
      rooms.delete(id);
      log(`room ${id}: closed (idle)`);
    }
  }
}, 30_000).unref();

http.listen(PORT, () => log(`Hearthguard server listening on http://localhost:${PORT} (ws path /ws)`));
