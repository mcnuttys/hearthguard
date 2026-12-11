// Phase 2 end-to-end check: resources, custom design + save/reload/rotate/place, export/import,
// blueprint + scaffolding sync, walking through scaffolding, build-beam construction and running out of resources.
// Requires a running server that serves the built client (npm start). Usage: node scripts/e2e-phase2.mjs [baseUrl]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const OUT = 'e2e-out/phase2';
mkdirSync(OUT, { recursive: true });
const room = `p2-${Date.now().toString(36)}`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const open = async (name) => {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 680 }, acceptDownloads: true });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log(`[${name}] page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name}] console error: ${m.text()}`); });
  await page.goto(`${BASE}/?room=${room}&name=${name}&debug=1`);
  return page;
};
const hg = (p, fn, arg) => p.evaluate(fn, arg);
const st = (p) => hg(p, () => window.hearthguard.state());
const waitReady = async (p) => {
  for (let i = 0; i < 120; i++) {
    const s = await st(p);
    if (s.spawned && s.chunks > 400 && s.pendingMeshes === 0) break;
    await sleep(500);
  }
  await hg(p, () => window.hearthguard.hideOverlay());
};
const hud = (p) => p.evaluate(() => ({ wood: Number(document.getElementById('res-wood').textContent), stone: Number(document.getElementById('res-stone').textContent) }));
const bps = (p) => hg(p, () => window.hearthguard.blueprints());
const toasts = (p) => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent));
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(150); } return false; };

/** Find a flat, empty w x d patch (ground solid, h cells of air above, no blueprints/scaffolding) near (x0, z0), at least minR away. */
const findFlat = (p, x0, y0, z0, w, d, h, minR = 3) => hg(p, ([x0, y0, z0, w, d, h, minR]) => {
  const g = window.hearthguard;
  const st = g.state();
  const people = [st.pos, ...st.remotes];
  const ok = (x, y, z) => {
    // Keep the whole patch (plus a margin) clear of every Commander: the beam never builds into a player.
    for (const p of people) if (p.x > x - 1.5 && p.x < x + w + 1.5 && p.z > z - 1.5 && p.z < z + d + 1.5) return false;
    for (let dx = 0; dx < w; dx++) for (let dz = 0; dz < d; dz++) {
      const below = g.getBlock(x + dx, y - 1, z + dz);
      if (!g.isSolid(below) || below === 7 || below === 6) return false;
      for (let dy = 0; dy < h; dy++) if (g.getBlock(x + dx, y + dy, z + dz) !== 0 || g.isScaffoldOrBlueprint(x + dx, y + dy, z + dz)) return false;
    }
    return true;
  };
  for (let r = minR; r < 24; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    for (const dy of [0, 1, -1, 2, -2, 3, -3]) if (ok(x0 + dx, y0 + dy, z0 + dz)) return [x0 + dx, y0 + dy, z0 + dz];
  }
  return null;
}, [x0, y0, z0, w, d, h, minR]);
const posOf = async (p) => { const q = (await st(p)).pos; return [Math.floor(q.x), Math.floor(q.y + 0.01), Math.floor(q.z)]; };

const A = await open('Aldric');
// Keep this long test in daylight: no goblin raids (honoured when the server runs with HEARTHGUARD_DEBUG=1).
await A.evaluate(() => window.hearthguard.send({ t: 'debug', cmd: 'freezeClock' }));
await waitReady(A);
const B = await open('Bryn');
await waitReady(B);

// ---- 1. Starting stockpile + dig rewards ----
let ha = await hud(A), hb = await hud(B);
check('HUD shows starting stockpile 30 Wood / 20 Stone in both tabs', ha.wood === 30 && ha.stone === 20 && hb.wood === 30 && hb.stone === 20, `A ${JSON.stringify(ha)} B ${JSON.stringify(hb)}`);
const pa = (await st(A)).pos;
const ax = Math.floor(pa.x), fy = Math.floor(pa.y + 0.01), az = Math.floor(pa.z);
// Dig down beside the Commander until a sandstone (stone) voxel is removed.
const dug = await hg(A, ([x, y, z]) => {
  const g = window.hearthguard; const out = [];
  for (let d = 1; d <= 5; d++) { const b = g.getBlock(x, y - d, z); out.push(b); g.dig(x, y - d, z); if (b === 3) break; }
  return out;
}, [ax + 2, fy, az]);
await sleep(500);
ha = await hud(A); hb = await hud(B);
// Refill the hole with (free) soil so it does not trap anyone later.
await hg(A, ([x, y, z, n]) => { for (let d = n; d >= 1; d--) window.hearthguard.place(x, y - d, z, 2); }, [ax + 2, fy, az, dug.length]);
check('digging sandstone awards +1 Stone, synced to both tabs', dug.includes(3) && ha.stone === 21 && hb.stone === 21, `dug ids ${dug.join(',')}; stone A ${ha.stone} B ${hb.stone}`);

// Tree: find the nearest log and walk to it with the keyboard, then dig it.
const log = await hg(A, ([x0, y0, z0]) => {
  const g = window.hearthguard; let best = null;
  for (let r = 1; r < 40 && !best; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    for (let y = y0 - 4; y < y0 + 8; y++) if (g.getBlock(x0 + dx, y, z0 + dz) === 6) { best = [x0 + dx, y, z0 + dz]; break; }
  }
  return best;
}, [ax, fy, az]);
let woodOk = false;
if (log) {
  for (let i = 0; i < 60; i++) {
    const p = (await st(A)).pos;
    const d = Math.hypot(log[0] + 0.5 - p.x, log[2] + 0.5 - p.z);
    if (d < 3.5) break;
    // forward = -(sin yaw, cos yaw)  =>  yaw = atan2(-dx, -dz)
    await hg(A, ([dx, dz]) => window.hearthguard.setCamera(Math.atan2(-dx, -dz), 0.35), [log[0] + 0.5 - p.x, log[2] + 0.5 - p.z]);
    await A.keyboard.down('KeyW');
    if (i % 3 === 2) await A.keyboard.press('Space');
    await sleep(250);
  }
  await A.keyboard.up('KeyW');
  await sleep(300);
  const before = (await hud(A)).wood;
  // Dig the lowest trunk block in reach.
  await hg(A, ([x, y, z]) => { const g = window.hearthguard; for (let d = -3; d <= 3; d++) if (g.getBlock(x, y + d, z) === 6 && g.dig(x, y + d, z)) return true; return false; }, log);
  await sleep(500);
  const after = await hud(B);
  woodOk = after.wood === before + 1;
  check('digging a tree log awards +1 Wood, synced to both tabs', woodOk, `wood ${before} -> ${after.wood}`);
} else check('digging a tree log awards +1 Wood (no tree found nearby)', false);

// Re-read A's position (it may have walked to the tree) and walk back near B for the build tests.
const home = (await st(B)).pos;
for (let i = 0; i < 60; i++) {
  const p = (await st(A)).pos;
  const dx = home.x + 2 - p.x, dz = home.z - p.z;
  if (Math.hypot(dx, dz) < 1.5) break;
  await hg(A, ([dx, dz]) => window.hearthguard.setCamera(Math.atan2(-dx, -dz), 0.35), [dx, dz]);
  await A.keyboard.down('KeyW');
  if (i % 3 === 2) await A.keyboard.press('Space');
  await sleep(200);
}
await A.keyboard.up('KeyW');
await sleep(600);
const [px0, py0, pz0] = await posOf(A);
const hutSite = await findFlat(A, px0, py0, pz0, 6, 4, 4);
// Plan base occupies x in [X-6, X-3], z in [Z+3, Z+4] at height Y (inside the flat site, leaving a ring).
const X = hutSite[0] + 7, Y = hutSite[1], Z = hutSite[2] - 2;

// ---- 2. Custom design: C mode, box-extrude a 4x3x2 asymmetric hut, save by name, export ----
await A.keyboard.press('KeyB');
await A.keyboard.press('KeyC');
let bs = await hg(A, () => window.hearthguard.build.state());
check('B enters Build Mode and C toggles Custom Plan', bs.active && bs.custom);
await hg(A, ([X, Y, Z]) => {
  const b = window.hearthguard.build;
  b.addPlanBox([X - 6, Y, Z + 3], [X - 3, Y, Z + 4], 'COBBLE_STONE'); // 4x1x2 stone base (8 stone)
  b.addPlanBox([X - 6, Y + 1, Z + 3], [X - 6, Y + 2, Z + 4], 'WOOD_PLANK'); // timber wall at one end (4 wood)
  b.addPlanBox([X - 3, Y + 1, Z + 3], [X - 3, Y + 1, Z + 3], 'WOOD_PLANK'); // one post at the other end (1 wood)
  b.setName('Test Hut');
}, [X, Y, Z]);
bs = await hg(A, () => window.hearthguard.build.state());
check('custom plan holds 13 voxels', bs.plan === 13, `${bs.plan}`);
await A.click('#bp-save');
bs = await hg(A, () => window.hearthguard.build.state());
check('Save Design adds "Test Hut" to the library', bs.library === 1 && bs.entries.some((e) => e.tab === 'saved' && e.name === 'Test Hut'));
const [download] = await Promise.all([A.waitForEvent('download'), A.click('#bp-export')]);
const exportPath = `${OUT}/${download.suggestedFilename()}`;
await download.saveAs(exportPath);
check('Export JSON downloads a .json file', exportPath.endsWith('.json'), download.suggestedFilename());
await A.screenshot({ path: `${OUT}/1-A-custom-plan.png` });

// ---- 3. Enter places the plan; B sees blueprint + scaffolding ----
// Since Phase 3, villagers may also pick up resources to help build, so measure the total cost from before placement.
const resBeforePlace = await hud(B);
await A.keyboard.press('Enter');
const gotBp = await waitFor(async () => (await bps(B)).length === 1);
const bpB = (await bps(B))[0];
check('Enter sends PLACE_BLUEPRINT; tab B receives it', gotBp, bpB && `${bpB.name}, ${bpB.voxels} voxels`);
check('auto-scaffolding generated around the blueprint (seen in B)', bpB && bpB.scaffolding > 0, bpB && `${bpB.scaffolding} scaffolding cells`);
await A.keyboard.press('KeyC'); // leave custom mode
await A.keyboard.press('KeyB'); // leave build mode
await hg(B, () => window.hearthguard.setCamera(Math.PI * 0.25, 0.5, 11));
await sleep(400);
await B.screenshot({ path: `${OUT}/2-B-blueprint-scaffolding.png` });

// ---- 4. Build-beam (hold E): bottom-to-top until complete, scaffolding auto-clears ----
const res0 = await hud(B);
const cells = await hg(B, ([X, Y, Z]) => {
  const out = []; for (let y = Y; y <= Y + 2; y++) for (let x = X - 6; x <= X - 3; x++) for (let z = Z + 3; z <= Z + 4; z++) out.push([x, y, z]); return out;
}, [X, Y, Z]);
await A.keyboard.down('KeyE');
let orderOk = true; let lastSnapshot = '';
const done = await waitFor(async () => {
  // Bottom-to-top: no voxel above a layer may exist while that layer still has unbuilt cells.
  const snap = await hg(B, (cells) => cells.map(([x, y, z]) => window.hearthguard.getBlock(x, y, z)), cells);
  const s = snap.join(''); if (s !== lastSnapshot) lastSnapshot = s;
  const layerBuilt = [0, 1, 2].map((l) => snap.slice(l * 8, l * 8 + 8).filter((b) => b === 8 || b === 10).length);
  if (layerBuilt[0] < 8 && (layerBuilt[1] > 0 || layerBuilt[2] > 0)) orderOk = false;
  if (layerBuilt[0] === 4) await A.screenshot({ path: `${OUT}/3-A-build-beam.png` });
  return (await bps(B)).length === 0;
}, 12000);
await A.keyboard.up('KeyE');
const toastsAtCompletion = await toasts(A);
await sleep(3500); // let any villager carrying a block for a voxel the beam already built return it
const res1 = await hud(B);
check('holding E channels the build-beam until the blueprint completes', done);
check('construction proceeds bottom-to-top', orderOk);
check('stockpile decreases by the blueprint cost (5 Wood, 8 Stone)', resBeforePlace.wood - res1.wood === 5 && resBeforePlace.stone - res1.stone === 8, `${JSON.stringify(resBeforePlace)} -> ${JSON.stringify(res1)}`);
void res0;
check('scaffolding cleared on completion in both tabs', (await hg(A, () => window.hearthguard.scaffoldCount())) === 0 && (await hg(B, () => window.hearthguard.scaffoldCount())) === 0);
check('completion toast shown', toastsAtCompletion.some((t) => t.includes('complete')));
await hg(B, () => window.hearthguard.setCamera(Math.PI * 0.25, 0.5, 11));
await sleep(300);
await B.screenshot({ path: `${OUT}/4-B-hut-complete.png` });

// ---- 5. Refresh, load the saved design, rotate, place two copies ----
await A.reload();
await waitReady(A);
await A.keyboard.press('KeyB');
bs = await hg(A, () => window.hearthguard.build.state());
const savedIdx = bs.entries.findIndex((e) => e.name === 'Test Hut');
check('after a browser refresh, "Test Hut" is still in Saved Blueprints', savedIdx >= 0, `library ${bs.library}`);
await A.keyboard.press(`Digit${savedIdx + 1}`);
await A.keyboard.press('KeyR');
const [RX, RY, RZ] = await posOf(A);
const site1 = await findFlat(A, RX, RY, RZ, 4, 6, 4); // rotated 2x4 footprint + ring
await hg(A, ([x, y, z]) => window.hearthguard.build.placeAt(x, y, z), [site1[0] + 1 + 1, site1[1], site1[2] + 1 + 2]);
await waitFor(async () => (await bps(A)).length === 1);
await A.keyboard.press('KeyR');
const site2 = await findFlat(A, RX, RY, RZ, 6, 4, 4);
await hg(A, ([x, y, z]) => window.hearthguard.build.placeAt(x, y, z), [site2[0] + 1 + 2, site2[1], site2[2] + 1 + 1]);
await waitFor(async () => (await bps(B)).length === 2);
const copies = await bps(B);
check('two copies of the saved design placed and synced to B', copies.length === 2 && copies.every((c) => c.name === 'Test Hut'), copies.map((c) => `${c.dims.width}x${c.dims.height}x${c.dims.depth}`).join(' & '));
check('R rotates the design 90° (dims 2x3x4) then 180° (4x3x2)',
  copies.length === 2 && copies[0].dims.width === 2 && copies[0].dims.depth === 4 && copies[1].dims.width === 4 && copies[1].dims.depth === 2);

// ---- 6. Import the exported JSON in tab B and place it ----
await B.keyboard.press('KeyB');
await B.setInputFiles('#import-file', exportPath);
await waitFor(async () => (await hg(B, () => window.hearthguard.build.state())).library === 1, 5000);
const bsB = await hg(B, () => window.hearthguard.build.state());
check('Import JSON (file picker) validates and adds the design to B\'s library', bsB.library === 1 && bsB.entries.some((e) => e.tab === 'saved' && e.name === 'Test Hut'), `library ${bsB.library}; toasts ${JSON.stringify(await toasts(B))}`);
const badPath = `${OUT}/bad.json`;
(await import('node:fs')).writeFileSync(badPath, JSON.stringify({ id: 'x', name: 'Bad', dimensions: { width: 1, height: 1, depth: 1 }, entries: [{ dx: 3, dy: 0, dz: 0, voxelType: 'WOOD_PLANK' }] }));
await B.setInputFiles('#import-file', badPath);
await waitFor(async () => (await toasts(B)).some((t) => t.startsWith('Import failed')), 5000);
check('Import rejects an invalid blueprint with a message', (await toasts(B)).some((t) => t.startsWith('Import failed')), (await toasts(B)).find((t) => t.startsWith('Import failed')));
const idsBefore = new Set((await bps(A)).map((b) => b.id));
const [BX, BY, BZ] = await posOf(B);
const site3 = await findFlat(B, BX, BY, BZ, 6, 4, 4);
await hg(B, ([x, y, z]) => window.hearthguard.build.placeAt(x, y, z), [site3[0] + 1 + 2, site3[1], site3[2] + 1 + 1]);
check('imported blueprint placed from B appears in A', await waitFor(async () => (await bps(A)).some((b) => !idsBefore.has(b.id) && b.name === 'Test Hut')));
await B.keyboard.press('KeyB');

// ---- 7. Cottage preset; Commander walks through scaffolding; beam until resources run out ----
await A.keyboard.press('Digit1'); // Timber Cottage
await A.keyboard.press('KeyR'); await A.keyboard.press('KeyR'); // back to 0° (rotation is shared state)
const [CX0, CY0, CZ0] = await posOf(A);
// Cottage footprint (6x6) must be flat; the scaffolding ring around it may follow the terrain.
const site4 = (await findFlat(A, CX0, CY0, CZ0, 8, 8, 3, 4)) ?? (await findFlat(A, CX0, CY0, CZ0, 6, 6, 3, 4))?.map((v, i) => (i === 1 ? v : v - 1));
let site4Final = process.env.FORCE_LEVEL ? null : site4;
if (!site4Final) {
  // No flat patch nearby: level one. Commander A digs out everything above its feet level and fills holes with soil
  // over an 8x8 area next to it (respecting the server's 15 edits/second limit).
  console.log('      no flat ground near A, levelling an 8x8 site');
  const [lx, ly, lz] = [CX0 - 3, CY0, CZ0 - 4]; // centred on A so every cell is within reach
  const edits = await hg(A, ([x0, y0, z0]) => {
    const g = window.hearthguard; const ops = [];
    for (let x = x0; x < x0 + 8; x++) for (let z = z0; z < z0 + 8; z++) {
      for (let y = y0 + 3; y >= y0; y--) if (g.getBlock(x, y, z) !== 0) ops.push(['dig', x, y, z]);
      for (let y = y0 - 3; y < y0; y++) if (!g.isSolid(g.getBlock(x, y, z))) ops.push(['place', x, y, z]);
    }
    return ops;
  }, [lx, ly, lz]);
  for (const [op, x, y, z] of edits) {
    await hg(A, ([op, x, y, z]) => (op === 'dig' ? window.hearthguard.dig(x, y, z) : window.hearthguard.place(x, y, z, 2)), [op, x, y, z]);
    await sleep(80);
  }
  await sleep(500);
  site4Final = [lx, ly, lz];
  // Step out of the levelled area (toward -X) so the walk-through test starts outside the scaffolding.
  await hg(A, () => window.hearthguard.setCamera(Math.PI / 2, 0.4));
  for (let i = 0; i < 10; i++) { await A.keyboard.down('KeyW'); if (i % 3 === 2) await A.keyboard.press('Space'); await sleep(150); }
  await A.keyboard.up('KeyW'); await sleep(400);
}
check('found (or levelled) flat ground for the cottage', !!site4Final);
const corigin = [site4Final[0] + 1, site4Final[1], site4Final[2] + 1];
await hg(A, ([x, y, z]) => window.hearthguard.build.placeAt(x, y, z), [corigin[0] + 3, corigin[1], corigin[2] + 3]);
const gotCottage = await waitFor(async () => (await bps(B)).some((b) => b.name === 'Timber Cottage'));
const cottage = (await bps(A)).find((b) => b.name === 'Timber Cottage');
check('Timber Cottage preset placed (6x7x6) with scaffolding', gotCottage && cottage.dims.width === 6 && cottage.dims.height === 7 && cottage.scaffolding > 0, cottage && `${cottage.scaffolding} scaffolding cells`);
await A.keyboard.press('KeyB');
// Walk (jumping over any terrain steps) from A's position to the cottage centre, sampling whether A ever stands inside a scaffolding cell.
const center = [corigin[0] + 3, corigin[2] + 3];
let inScaffold = false, reached = false;
await hg(A, ([ox, oz]) => {
  window.__inScaff = false;
  window.__scaffTimer = setInterval(() => {
    const g = window.hearthguard, q = g.state().pos;
    const x = Math.floor(q.x), y = Math.floor(q.y + 0.01), z = Math.floor(q.z);
    if (g.isScaffoldOrBlueprint(x, y, z) && (x < ox || x > ox + 5 || z < oz || z > oz + 5)) window.__inScaff = true;
  }, 30);
}, [corigin[0], corigin[2]]);
for (let i = 0; i < 90 && !reached; i++) {
  const q = (await st(A)).pos;
  const dx = center[0] - q.x, dz = center[1] - q.z;
  if (Math.hypot(dx, dz) < 1.2) { reached = true; break; }
  const cell = [Math.floor(q.x), Math.floor(q.y + 0.01), Math.floor(q.z)];
  const sc = await hg(A, ([x, y, z, ox, oz]) => window.hearthguard.isScaffoldOrBlueprint(x, y, z) && (x < ox || x > ox + 5 || z < oz || z > oz + 5), [...cell, corigin[0], corigin[2]]);
  if (sc) inScaffold = true;
  await hg(A, ([dx, dz]) => window.hearthguard.setCamera(Math.atan2(-dx, -dz), 0.4), [dx, dz]);
  await A.keyboard.down('KeyW');
  if (i % 4 === 3) await A.keyboard.press('Space');
  await sleep(120);
}
await A.keyboard.up('KeyW');
await sleep(400);
inScaffold = inScaffold || (await hg(A, () => { clearInterval(window.__scaffTimer); return window.__inScaff; }));
const solidScaff = await hg(B, () => window.hearthguard.solidScaffoldCells());
check('every scaffolding cell is non-solid to movement (anti-jam)', solidScaff === 0, `${solidScaff} solid of ${await hg(B, () => window.hearthguard.scaffoldCount())}`);
const aNow = (await st(A)).pos;
const bView = (await st(B)).remotes.find((r) => r.name === 'Aldric');
check('Commander walked through the scaffolding ring into the footprint without getting stuck', reached && inScaffold, `reached centre ${reached}, passed through scaffold cell ${inScaffold}`);
check('server accepted the move (B sees A inside the footprint)', bView && Math.hypot(bView.x - aNow.x, bView.z - aNow.z) < 0.3 && Math.hypot(bView.x - center[0], bView.z - center[1]) < 2, bView && `B sees ${bView.x.toFixed(1)},${bView.z.toFixed(1)}; centre ${center}`);
// Walk back out of the footprint (toward -X) so nobody stands in the way of the next layer.
for (let i = 0; i < 40; i++) {
  const q = (await st(A)).pos;
  if (q.x < corigin[0] - 1.6) break;
  await hg(A, ([dx, dz]) => window.hearthguard.setCamera(Math.atan2(-dx, -dz), 0.4), [corigin[0] - 3 - q.x, corigin[2] + 3 - q.z]);
  await A.keyboard.down('KeyW');
  if (i % 4 === 3) await A.keyboard.press('Space');
  await sleep(120);
}
await A.keyboard.up('KeyW'); await sleep(300);
await hg(A, () => window.hearthguard.setCamera(Math.PI * 1.5 + 0.5, 0.55, 12));
await hg(A, (id) => window.hearthguard.beam(id), cottage.id);
// Beam until a resource runs dry (normal case) or, if the stockpile happened to cover it, until the cottage completes.
// Villagers (Phase 3) compete for the same stockpile, so "runs out" means either resource hits zero.
let noticeSeen = '';
const ran = await waitFor(async () => { noticeSeen ||= (await toasts(A)).find((t) => t.includes('needs more') || t.includes('Out of')) ?? ''; const h = await hud(B); return h.stone === 0 || h.wood === 0 || !(await bps(B)).some((b) => b.name === 'Timber Cottage'); }, 30000);
for (let i = 0; i < 16 && !noticeSeen; i++) { await sleep(250); noticeSeen = (await toasts(A)).find((t) => t.includes('needs more') || t.includes('Out of')) ?? ''; }
await sleep(500);
const resEnd = await hud(B);
const cottageAfter = (await bps(B)).find((b) => b.name === 'Timber Cottage');
check('beam spends the stockpile on the cottage', ran, JSON.stringify(resEnd));
if (cottageAfter) {
  // Villagers share the stockpile, so the cottage may get no voxels at all if they spent the stone first;
  // then the paused notice is the observable outcome.
  check('cottage stays an unfinished blueprint once resources run out', cottageAfter.remaining > 0 && (cottageAfter.remaining < cottageAfter.voxels || !!noticeSeen), `${cottageAfter.voxels - cottageAfter.remaining}/${cottageAfter.voxels} built`);
  check('INSUFFICIENT_RESOURCES notice shown to the builder', noticeSeen, noticeSeen);
} else {
  check('cottage completed (stockpile was large enough) and its scaffolding cleared', (await hg(B, () => window.hearthguard.scaffoldCount())) === 0, JSON.stringify(resEnd));
}
await A.screenshot({ path: `${OUT}/5-A-cottage-out-of-resources.png` });
await hg(A, () => window.hearthguard.beam(null));
await hg(B, () => window.hearthguard.setCamera(Math.PI * 1.6, 0.6, 22));
await sleep(500);
await B.screenshot({ path: `${OUT}/6-B-overview.png` });

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${OUT}/`);
process.exit(failed ? 1 : 0);
