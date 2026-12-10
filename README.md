# Project Hearthguard

Multiplayer co-op medieval-fantasy voxel colony builder / Action-RTS.
Three.js client + authoritative Node.js server over raw WebSockets (`ws`).

**Current state: Phase 1 — Core networking & infinite voxel sandbox.**

## Quick start

Requires Node.js 20+.

```bash
npm install
npm run dev        # server on :8080 + Vite client on :5173 (proxies /ws to the server)
```

Open http://localhost:5173/?room=test in two tabs (or send the URL to a friend on your network).
If you open it without `?room=`, a random room id is generated and put in the URL so you can share it.

Production-style single port:

```bash
npm start          # builds the client, then serves it + the WebSocket from http://localhost:8080
```

## Controls

WASD move · Space jump · Shift sprint · Mouse look (click to lock pointer) · Q/E rotate camera
Left click dig · Right click place · 1–7 or mouse wheel choose block · Esc release mouse

## Tests

```bash
npm test           # shared unit tests: chunk math, RLE codec, binary frames, terrain terracing, physics
npm run typecheck  # tsc over shared, server and client
npm start          # (in one terminal) then, in another:
npm run e2e        # two headless Chrome tabs in one room: same terrain, movement, jump, dig/place sync
```

`npm run e2e` uses `/usr/bin/google-chrome` by default; set `CHROME=/path/to/chrome` to override,
and pass a base URL to test the dev server instead: `node scripts/e2e.mjs http://localhost:5173`.
Screenshots are written to `e2e-out/`.

## Layout

```
shared/   constants, block IDs, chunk math, seeded noise + terraced terrain generator,
          voxel physics + raycast, binary/JSON protocol codecs (imported by both sides)
server/   ws server, Room manager (?room=xyz, max 4), 20 Hz tick, chunk streaming, edit validation
client/   Vite + Three.js: chunk meshing (face-culled + AO), lighting, follow camera,
          local Commander movement, remote interpolation, dig/place, HUD
scripts/  e2e two-client browser test
```

## Protocol

- **Binary frames** (first byte = opcode): chunk payloads (16³ RLE), chunk unloads,
  20 Hz entity transforms (`Float32Array` of `id,x,y,z,yaw,state`), client pose.
- **JSON frames**: welcome, player joined/left, dig/place requests, block updates, position corrections.

## Phase 1 notes / known limits

- Movement is client-predicted; the server validates each pose (speed limit + no overlap with solid voxels)
  and sends a correction if it's impossible. It does not re-simulate physics server-side.
- Only edited chunks are stored by the server (plus a bounded cache). Rooms and their edits are dropped
  5 minutes after the last player leaves; nothing is saved to disk yet.
- World is infinite horizontally and 80 voxels tall.
