# Project Hearthguard

Multiplayer co-op medieval-fantasy voxel colony builder / Action-RTS.
Three.js client + authoritative Node.js server over raw WebSockets (`ws`).

**Current state: Phase 5 — guild chain, chassis loadouts, deep mining, procedural sound + particles, and world saves**
(on top of Phase 1's networked voxel sandbox, Phase 2's blueprints, Phase 3's villagers and Phase 4's defence loop).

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
Left click dig · Right click place · 1–9, 0, -, = choose block · **Mouse wheel zooms** (see Defence below) · **/** commands

**Build Mode (B)**
- 1–9 pick a preset or saved blueprint · R rotate 90° · Left click place the ghost (green = valid, red = blocked)
- X cancel the blueprint under the crosshair
- **C** Custom Plan: 1 = Wood plank, 2 = Cobblestone · Left click add voxel (click-drag = box/wall) · Right click (drag) remove · **Enter** confirm & place
- Build menu (Esc to free the mouse): name field, **Save Design**, **Export JSON**, **Import JSON**, Delete

**Town (Phase 3)**
- **H** Harvest mode: click a tree trunk to mark the whole tree, or drag a box over rock; right click/drag unmarks.
  Workers walk over, fell/mine it, and carry logs/stone back to the Stockpile pad (you'll see the piles grow).
- **F** at a Carpenter's Workbench opens its crafting panel (1–3 to queue): Carpenter's Saw (3 Wood),
  Footman Sword (2 Wood + 2 Stone), Refine Planks (2 Wood → 3 Wood). Workbenches can be placed from the hotbar (slot 8).
- Workers also pick up resources and build any placed blueprint bottom-to-top, climbing the scaffolding for upper storeys.
- A crafted Carpenter's Saw is picked up by an idle Worker, who becomes a Carpenter (blue tunic, apron, red cap, saw)
  and then works the crafting queue. New settlers arrive at the Hearth when town wealth outgrows the population.

**Defence (Phase 4)**
- **Mouse wheel** zooms smoothly from over-the-shoulder up to a top-down strategic map. Past the halfway point the
  mouse is freed and icons fade in: Commanders (team colour + chassis letter), Workers, Carpenters, Footmen (shields),
  goblins (red diamonds), the Hearth, blueprints, rally flag and red "DOWN" beacons. **Click the ground** to send your
  Footmen to hold that spot; right-drag turns the map. Scroll back in and click to resume normal play.
- A crafted **Footman Sword** turns an idle Worker into a Footman (grey tunic, helmet, shield, sword) who patrols
  a ring around the Hearth. **F** (when not aiming at a workbench) makes nearby Footmen follow you; F again releases them.
- The day lasts 8 minutes; the last ~38% is night. The light warms at dusk, the world goes dark blue, and the Hearth fire
  burns brighter. Each night a goblin war-band (size grows with population, wealth and days survived) spawns 26–34
  voxels out and pathfinds into town on the same nav graph villagers use, so walls and cliffs funnel them.
  Goblins attack nearby Commanders and villagers, and steal from the stockpile at the Hearth (killing one drops the loot).
  Survivors leave at dawn.
- **G** (or the HUD button) rings the **Town Bell**: Workers and Carpenters drop everything and shelter at the Hearth,
  where goblins leave them alone; Footmen converge on raiders anywhere in town. G again (or dawn) sends everyone back to work.
- **Q** (or left click with a goblin in reach) strikes. **Z** Vanguard Cleave hits every goblin around you and taunts the
  band onto you for 6s (8s cooldown). Footmen following a Vanguard within 9 voxels deal +50% damage and take 30% less.
  **V** switches chassis (Mason/Steward bonuses are not implemented yet, they only matter in a later phase).
- At 0 HP your Commander is **DOWNED** (topples over, can't move). A teammate **holds E** beside you for 3s to revive you
  at half HP, or holds E at the Hearth to reforge you there for 10 stone. Alone (or if everyone is down) the Hearth
  recharges you after 15s. HP regenerates after 7s out of combat.

**Guilds, mining & chassis (Phase 5)**
- Guild chain: **Worker → Carpenter** (Carpenter's Saw) **→ Mason** (Mason's Chisel, 3 Wood + 2 Stone, crafted by a Carpenter)
  **→ Runesmith** (Runesmith's Hammer, 4 Stone + 2 Mana, crafted by a Mason at a **Mason's Workbench**). Runesmiths work the
  **Rune Forge**: Knight Plate (Footman → Knight: 110 HP, heavy hits), Archer Bow (Footman → Archer: shoots from 9 voxels),
  and Chassis Rune-Cores (+1 chassis tier for every Commander, max 3: +15 HP and +10% damage each). F opens any station.
- A Mason in town unlocks the Mason's Workbench, Reinforced Stone and **Town Gates** on the hotbar; a Runesmith unlocks the
  Rune Forge. **Gates** are open for Commanders and villagers, goblins will not walk through them and have to smash them
  (60 HP per voxel), and they **lock solid while the Town Bell rings**. Build a 2-wide, 3-tall gate into a wall gap.
  Goblins (and villagers) can clamber up 2-voxel ledges, so walls need to be 3+ tall.
- Cliffs and underground layers hold glowing blue **Mana-Shard veins** (drawn unlit, so they glow at night and in tunnels)
  and **Iron Ore**. Digging them gives Mana / Iron to the stockpile.
- **M** Mine mode: drag a box into a hill or the ground; Workers and Masons dig out everything inside (tunnels, quarries),
  hauling stone, iron and mana home. They never dig the block they stand on and can climb out of 2-deep pits.
- **V at the Town Hearth (or a Rune Forge)** swaps chassis; each has its own silhouette and rune colour:
  - **Vanguard-Rig** (cyan, tower shield, spiked pauldrons): 140 HP, takes 20% less damage. **Z** Shield Bash/Cleave stuns
    and knocks back goblins around you and taunts the band; **T** Warhorn: soldiers within 14 hit 50% harder and faster for 10s.
  - **Mason-Rig** (amber, hammer on the back): build-beam reaches 18 voxels and builds twice as fast; villagers within 10 build twice as fast.
  - **Steward-Rig** (green, pack frame with lantern): double resources from digging (and from villagers harvesting near you),
    loose resources within 6 voxels fly into the stockpile, and all town crafting runs 1.6x faster while a Steward is online.
- Sound is synthesised in the browser with Web Audio (no audio files): block thuds, chops, pick ticks, the build-beam hum,
  the bronze Town Bell, sword clangs, goblin squeaks, the Warhorn, promotion fanfares. Voxel debris bursts on digging,
  dust puffs on placing, hit flashes on combat, golden sparkles on promotions, finished buildings and revives.
- **Saving:** type **/save** (press `/`) to write the room to disk, **/load** to roll everyone back to the last save.
  Rooms also autosave every 60s while someone is playing, when they go idle, and when the server is stopped (Ctrl+C / SIGTERM).
  Saves live in `data/rooms/<room>.json` under the server's working folder (`HEARTHGUARD_DATA` overrides). They hold edited
  chunks, blueprints, the stockpile, Hearth/stations, villagers (names, guilds, health), items, mine marks, queued orders,
  the chassis tier and the clock. Untouched terrain regenerates from the seed.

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
HEARTHGUARD_DEBUG=1 npm start   # (in one terminal) then, in another:
npm run e2e        # runs all four browser suites below
npm run e2e:phase1 # two headless Chrome tabs: same terrain, movement, jump, dig/place sync
npm run e2e:phase2 # stockpile, custom design + save/refresh/rotate/place, export/import, scaffolding, build-beam
npm run e2e:phase3 # villagers synced, harvest + haul, saw -> Carpenter promotion + crafting, villagers build via scaffolding
npm run e2e:phase5 # ore veins, mine designation, full guild chain, gates locking with the bell, chassis swap/abilities,
                   # Web Audio + particles, /save + server restart restores the kingdom (starts its own server on :8091)
npm run e2e:phase4 # downed + field revive + hearth reforge, Footman promotion/patrol/rally, strategic zoom + icons + map
                   # rally click, night + raid + pathing, Town Bell shelter, combat, dawn, solo auto-revive
```

`npm run e2e` uses `/usr/bin/google-chrome` by default; set `CHROME=/path/to/chrome` to override,
and pass a base URL to test the dev server instead: `node scripts/e2e.mjs http://localhost:5173`.
Screenshots are written to `e2e-out/` (later phases in `e2e-out/phaseN/`).
`HEARTHGUARD_DEBUG=1` enables test-only commands (skip to night/dawn, freeze the clock, damage yourself, spawn a sword or
a goblin). Phases 2 and 3 freeze the clock so a goblin raid can't interrupt them; Phase 4 needs the time skips.
Without the flag those commands are ignored.

## Layout

```
shared/   constants, block IDs, chunk math, seeded noise + terraced terrain generator,
          voxel physics + raycast, binary/JSON protocol codecs, resources/costs,
          BlueprintTemplate schema + validation + rotation + presets + scaffolding math
server/   nav.ts (sparse 3D nav graph + bounded A*), town.ts (Hearth, stockpile, workbenches, items, villager AI),
          defense.ts (day/night clock, raids, Town Bell, soldiers, gates, melee, chassis abilities, downed/revive),
          persist.ts (room snapshots on disk),
          ws server, Room manager (?room=xyz, max 4), 20 Hz tick, chunk streaming, edit validation,
          town stockpile, BlueprintManager (placement, overlap checks, scaffolding), build-beam construction
client/   Vite + Three.js: chunk meshing (face-culled + AO), lighting, follow camera,
          local Commander movement, remote interpolation, dig/place, HUD
scripts/  e2e two-client browser test
```

## Protocol

- **Binary frames** (first byte = opcode): chunk payloads (16³ RLE), chunk unloads,
  20 Hz entity transforms (`Float32Array` of `id,x,y,z,yaw,state,hp`), 20 Hz villager/raider transforms
  (`id,x,y,z,yaw,job,state,carried,hp`), client pose.
- **JSON frames**: welcome, player joined/left, dig/place requests, block updates, position corrections,
  stockpile, placeBlueprint / blueprintPlaced / blueprintCompleted / blueprintCancelled, beam, notices; Phase 4 adds
  clock, bell, raid/raidOver, batched hits (damage numbers), downed/revived, villagerDied, chassis, rally, cooldown.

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
