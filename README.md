# Project Hearthguard

Multiplayer co-op medieval-fantasy voxel colony builder / Action-RTS.
Three.js client + authoritative Node.js server over raw WebSockets (`ws`).

**Current state: Phase 3 — sparse 3D pathfinding, autonomous villagers & job promotions** (on top of Phase 1's networked
voxel sandbox and Phase 2's blueprints/scaffolding).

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

WASD move · Space jump · Shift sprint · Mouse look (click to lock pointer) · Esc release mouse (to use menus)
Left click dig · Right click place · 1–7 or mouse wheel choose block

**Build Mode (B)**
- 1–9 / wheel pick a preset or saved blueprint · R rotate 90° · Left click place the ghost (green = valid, red = blocked)
- X cancel the blueprint under the crosshair
- **C** Custom Plan: 1 = Wood plank, 2 = Cobblestone · Left click add voxel (click-drag = box/wall) · Right click (drag) remove · **Enter** confirm & place
- Build menu (Esc to free the mouse): name field, **Save Design**, **Export JSON**, **Import JSON**, Delete

**Town (Phase 3)**
- **H** Harvest mode: click a tree trunk to mark the whole tree, or drag a box over rock; right click/drag unmarks.
  Workers walk over, fell/mine it, and carry logs/stone back to the Stockpile pad (you'll see the piles grow).
- **F** at a Carpenter's Workbench opens its crafting panel (1–3 to queue): Carpenter's Saw (3 Wood),
  Footman Sword (2 Wood + 2 Stone, for Phase 4), Refine Planks (2 Wood → 3 Wood). Workbenches can be placed from the hotbar (slot 8).
- Workers also pick up resources and build any placed blueprint bottom-to-top, climbing the scaffolding for upper storeys.
- A crafted Carpenter's Saw is picked up by an idle Worker, who becomes a Carpenter (blue tunic, apron, red cap, saw)
  and then works the crafting queue. New settlers arrive at the Hearth when town wealth outgrows the population.

**Build-beam:** hold **E** (nearest blueprint in range) or hold **Left click** on a blueprint hologram.
Voxels are solidified bottom-to-top, each costs 1 Wood (planks) or 1 Stone (cobblestone) from the shared town stockpile.

## Resources

Each room has a shared Town Stockpile, starting at 30 Wood / 20 Stone.
Digging logs or planks gives +1 Wood; digging stone, cobblestone or sandstone gives +1 Stone.
Hand-placing planks/cobblestone also costs 1 Wood/Stone (other blocks are free).
When the stockpile runs out of a resource the beam pauses that block type and the builder sees an `INSUFFICIENT_RESOURCES` notice.

## Tests

```bash
npm test           # shared unit tests: chunk math, RLE codec, binary frames, terrain terracing, physics
npm run typecheck  # tsc over shared, server and client
npm start          # (in one terminal) then, in another:
npm run e2e        # runs both browser suites below
npm run e2e:phase1 # two headless Chrome tabs: same terrain, movement, jump, dig/place sync
npm run e2e:phase2 # stockpile, custom design + save/refresh/rotate/place, export/import, scaffolding, build-beam
npm run e2e:phase3 # villagers synced, harvest + haul, saw -> Carpenter promotion + crafting, villagers build via scaffolding
```

`npm run e2e` uses `/usr/bin/google-chrome` by default; set `CHROME=/path/to/chrome` to override,
and pass a base URL to test the dev server instead: `node scripts/e2e.mjs http://localhost:5173`.
Screenshots are written to `e2e-out/` (Phase 2: `e2e-out/phase2/`).

## Layout

```
shared/   constants, block IDs, chunk math, seeded noise + terraced terrain generator,
          voxel physics + raycast, binary/JSON protocol codecs, resources/costs,
          BlueprintTemplate schema + validation + rotation + presets + scaffolding math
server/   nav.ts (sparse 3D nav graph + bounded A*), town.ts (Hearth, stockpile, workbenches, items, villager AI),
          ws server, Room manager (?room=xyz, max 4), 20 Hz tick, chunk streaming, edit validation,
          town stockpile, BlueprintManager (placement, overlap checks, scaffolding), build-beam construction
client/   Vite + Three.js: chunk meshing (face-culled + AO), lighting, follow camera,
          local Commander movement, remote interpolation, dig/place, HUD
scripts/  e2e two-client browser test
```

## Protocol

- **Binary frames** (first byte = opcode): chunk payloads (16³ RLE), chunk unloads,
  20 Hz entity transforms (`Float32Array` of `id,x,y,z,yaw,state`), client pose.
- **JSON frames**: welcome, player joined/left, dig/place requests, block updates, position corrections,
  stockpile, placeBlueprint / blueprintPlaced / blueprintCompleted / blueprintCancelled, beam, notices.

## Blueprint format

Presets and saved/exported designs share one schema (`shared/src/blueprint.ts`):

```json
{ "id": "custom-…", "name": "Test Hut", "author": "Aldric",
  "dimensions": { "width": 4, "height": 3, "depth": 2 },
  "entries": [ { "dx": 0, "dy": 0, "dz": 0, "voxelType": "COBBLE_STONE" }, … ] }
```

`voxelType` is `WOOD_PLANK` or `COBBLE_STONE`. Max size 24×24×24. Saved designs live in this browser's
`localStorage` under `hearthguard_saved_blueprints`, so they carry across rooms and sessions.

Scaffolding is a server-side overlay (not world blocks): the outer 1-voxel ring around the blueprint's columns,
from the ground up to the blueprint's top layer minus one, only in empty cells. It never blocks movement, and its
cells are kept for Phase 3's climbable navigation graph. It is removed when the blueprint completes.

## Phase 1 notes / known limits

- Movement is client-predicted; the server validates each pose (speed limit + no overlap with solid voxels)
  and sends a correction if it's impossible. It does not re-simulate physics server-side.
- Only edited chunks are stored by the server (plus a bounded cache). Rooms and their edits are dropped
  5 minutes after the last player leaves; nothing is saved to disk yet.
- World is infinite horizontally and 80 voxels tall.
- Blueprints, scaffolding and the stockpile are in server memory only (same lifetime as the room).
- Blueprint cells that overlap terrain are replaced by the beam (costing resources as usual).
