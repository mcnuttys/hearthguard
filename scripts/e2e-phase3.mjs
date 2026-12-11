// Phase 3 end-to-end: villagers synced across tabs, harvest designation -> chop/mine -> haul to stockpile,
// workbench saw -> Worker promoted to Carpenter -> Carpenter fulfils an order, villagers build a blueprint via scaffolding.
// Requires a running server serving the built client (npm start). Usage: node scripts/e2e-phase3.mjs [baseUrl]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const OUT = 'e2e-out/phase3';
mkdirSync(OUT, { recursive: true });
const room = `p3-${Date.now().toString(36)}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(250); } return false; };

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const open = async (name) => {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 680 } })).newPage();
  page.on('pageerror', (e) => console.log(`[${name}] page error: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name}] console error: ${m.text()}`); });
  await page.goto(`${BASE}/?room=${room}&name=${name}&debug=1`);
  for (let i = 0; i < 120; i++) { const s = await page.evaluate(() => window.hearthguard.state()); if (s.spawned && s.chunks > 400 && s.pendingMeshes === 0) break; await sleep(500); }
  await page.evaluate(() => window.hearthguard.hideOverlay());
  return page;
};
const hg = (p, fn, arg) => p.evaluate(fn, arg);
const vill = (p) => hg(p, () => window.hearthguard.villagers());
const stock = (p) => hg(p, () => window.hearthguard.stockpile());
const toasts = (p) => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent));

const A = await open('Aldric');
// Keep this long test in daylight: no goblin raids (honoured when the server runs with HEARTHGUARD_DEBUG=1).
await A.evaluate(() => window.hearthguard.send({ t: 'debug', cmd: 'freezeClock' }));
const B = await open('Bryn');
await sleep(1500);

// ---- 1. Villagers spawn and sync ----
const va = await vill(A), vb = await vill(B);
check('4+ Worker villagers spawn around the Town Hearth', va.length >= 4 && va.every((v) => v.job === 'Worker'), `${va.length}: ${va.map((v) => v.name).join(', ')}`);
const town = await hg(A, () => window.hearthguard.town());
const nearHearth = va.filter((v) => Math.hypot(v.x - town.hearth[0], v.z - town.hearth[2]) < 9).length;
check('villagers start near the Hearth', nearHearth === va.length, `${nearHearth}/${va.length} within 9 voxels`);
const diffs = va.map((v) => { const o = vb.find((w) => w.id === v.id); return o ? Math.hypot(o.x - v.x, o.z - v.z) : 99; });
check('both tabs show the same villagers in the same places', vb.length === va.length && Math.max(...diffs) < 1.0, `max position difference ${Math.max(...diffs).toFixed(2)}`);
// Smoothness: sample rendered villager positions with the frame timestamp; implied speed between rendered frames
// must stay near walking speed (software rendering in headless Chrome can be slow, so we normalise by frame time).
let maxSpeed = 0, moving = 0;
const sampleB = () => B.evaluate(() => ({ t: window.hearthguard.state().frameTime, v: window.hearthguard.villagers() }));
let prev = await sampleB();
for (let i = 0; i < 60; i++) {
  await sleep(50);
  const cur = await sampleB();
  const dt = (cur.t - prev.t) / 1000;
  if (dt <= 0) continue;
  for (const v of cur.v) { const p = prev.v.find((w) => w.id === v.id); if (!p) continue; const d = Math.hypot(v.x - p.x, v.z - p.z); if (d > 0.01) moving++; maxSpeed = Math.max(maxSpeed, d / dt); }
  prev = cur;
}
check('villager motion is smooth in the other tab (no teleports)', moving > 0 && maxSpeed < 6, `max rendered speed ${maxSpeed.toFixed(2)} voxels/s (walk speed 3.3), ${moving} moving samples`);
await hg(A, () => window.hearthguard.setCamera(Math.PI * 0.8, 0.5, 10));
await sleep(300);
await A.screenshot({ path: `${OUT}/1-A-town-villagers.png` });

// ---- 2. Workbench: queue a Carpenter's Saw; a Worker crafts it, another picks it up and becomes a Carpenter ----
const bench = town.workbenches[0];
await hg(A, (b) => window.hearthguard.openBench(...b), bench);
await hg(A, () => window.hearthguard.pressKey('Digit1')); // queue recipe 1 = Carpenter's Saw via the panel's hotkey
check('craft order queued from the workbench panel', await waitFor(async () => (await hg(A, () => window.hearthguard.orders())).length === 1, 4000));
await A.screenshot({ path: `${OUT}/2-A-workbench-panel.png` });
const promoted = await waitFor(async () => (await vill(B)).some((v) => v.job === 'Carpenter'), 40000);
const carp = (await vill(B)).find((v) => v.job === 'Carpenter');
check('a Worker equips the saw and is promoted to Carpenter (seen in tab B)', promoted, carp && carp.name);
check('promotion announced to players', (await toasts(B)).some((t) => t.includes('Carpenter')));
// Carpenter fulfils a plank order: 2 wood -> 3 plank items -> hauled back.
const w0 = (await stock(A)).wood;
await hg(A, () => window.hearthguard.craft('PLANK_BUNDLE'));
const planksMade = await waitFor(async () => (await hg(A, () => window.hearthguard.orders())).length === 0, 40000);
check('the Carpenter crafts a queued order at the workbench', planksMade);
await hg(A, () => window.hearthguard.pressKey('KeyF')); // close panel
const planksHauled = await waitFor(async () => (await stock(A)).wood === w0 - 2 + 3 && (await hg(A, () => window.hearthguard.items())).filter((i) => i.item === 3).length === 0, 40000);
check('crafted planks are hauled to the stockpile (net +1 wood)', planksHauled, `wood ${w0} -> ${(await stock(A)).wood}`);

// ---- 3. Harvest: mark the nearest tree; villagers fell it and haul logs to the stockpile ----
const tree = await hg(A, ([hx, hy, hz]) => {
  const g = window.hearthguard;
  for (let r = 3; r < 30; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    for (let y = hy - 6; y < hy + 6; y++) if (g.getBlock(hx + dx, y, hz + dz) === 6 && g.getBlock(hx + dx, y - 1, hz + dz) !== 6) return [hx + dx, y, hz + dz];
  }
  return null;
}, town.hearth);
check('found a tree near town', !!tree, tree && tree.join(','));
const s0 = await stock(A);
await hg(A, (t) => window.hearthguard.harvest(t, t, true), tree);
await sleep(500);
const marked = await hg(A, () => window.hearthguard.marks());
check('clicking a log marks the whole tree', marked >= 3, `${marked} logs marked`);
let sawCarrying = false, sawHarvesting = false;
const felled = await waitFor(async () => {
  const vs = await vill(B);
  if (vs.some((v) => v.state === 2)) sawHarvesting = true;
  if (vs.some((v) => v.carried === 1)) sawCarrying = true;
  if (vs.some((v) => v.state === 2) && !globalThis.__shot) { globalThis.__shot = true; await B.screenshot({ path: `${OUT}/3-B-harvesting.png` }); }
  return (await hg(B, (t) => window.hearthguard.getBlock(...t), tree)) === 0;
}, 60000);
check('a Worker walks over and fells the tree', felled && sawHarvesting);
const hauled = await waitFor(async () => {
  if ((await vill(B)).some((v) => v.carried === 1)) sawCarrying = true;
  return (await stock(B)).wood >= s0.wood + marked;
}, 150000);
check('logs are carried back and added to the stockpile', hauled && sawCarrying, `wood ${s0.wood} -> ${(await stock(B)).wood} (+${marked} expected)`);
if (!hauled) console.log('      leftover items:', JSON.stringify(await hg(B, () => window.hearthguard.items())), 'villagers:', JSON.stringify((await vill(B)).map((v) => [v.name, v.state, v.carried])));

// Rock: mark exposed sandstone near town.
const rocks = await hg(A, ([hx, hy, hz]) => {
  const g = window.hearthguard; const out = [];
  for (let r = 2; r < 30 && out.length < 3; r++) for (let dx = -r; dx <= r && out.length < 3; dx++) for (let dz = -r; dz <= r && out.length < 3; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    for (let y = hy - 8; y < hy + 8; y++) {
      const x = hx + dx, z = hz + dz;
      if (g.getBlock(x, y, z) === 3 && [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => g.getBlock(x + a, y, z + b) === 0)) { out.push([x, y, z]); break; }
    }
  }
  return out;
}, town.hearth);
if (rocks.length) {
  const st0 = (await stock(A)).stone;
  for (const r of rocks) await hg(A, (c) => window.hearthguard.harvest(c, c, true), r);
  const mined = await waitFor(async () => (await stock(B)).stone >= st0 + rocks.length, 90000);
  check('marked cliff rock is mined and hauled as stone', mined, `stone ${st0} -> ${(await stock(B)).stone} (+${rocks.length} expected)`);
} else check('marked cliff rock is mined and hauled (no exposed sandstone found nearby)', false);

// ---- 4. Villagers build a multi-storey blueprint, climbing scaffolding ----
// A 2x7x2 tower: stone base, timber above. Villagers reach ~3.5 voxels, so the top storeys need the scaffolding.
const site = await hg(A, ([hx, hy, hz]) => {
  const g = window.hearthguard; const st = g.state();
  const ok = (x, y, z) => {
    for (const p of [st.pos, ...st.remotes]) if (p.x > x - 2 && p.x < x + 6 && p.z > z - 2 && p.z < z + 6) return false;
    for (let dx = -1; dx <= 2; dx++) for (let dz = -1; dz <= 2; dz++) {
      if (!g.isSolid(g.getBlock(x + dx, y - 1, z + dz)) || [6, 7, 12, 13, 14].includes(g.getBlock(x + dx, y - 1, z + dz))) return false;
      for (let dy = 0; dy < 8; dy++) if (g.getBlock(x + dx, y + dy, z + dz) !== 0 || g.isScaffoldOrBlueprint(x + dx, y + dy, z + dz)) return false;
    }
    return true;
  };
  for (let r = 4; r < 22; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
    if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
    for (const dy of [0, 1, -1, 2, -2]) if (ok(hx + dx, hy + dy, hz + dz)) return [hx + dx, hy + dy, hz + dz];
  }
  return null;
}, town.hearth);
check('found a site for the tower near town', !!site);
const [TX, TY, TZ] = site;
await hg(A, ([x, y, z]) => {
  const b = window.hearthguard.build;
  window.hearthguard.pressKey('KeyB'); window.hearthguard.pressKey('KeyC');
  for (let dy = 0; dy < 7; dy++) for (let dx = 0; dx < 2; dx++) for (let dz = 0; dz < 2; dz++) {
    b.addPlanBox([x + dx, y + dy, z + dz], [x + dx, y + dy, z + dz], dy === 0 ? 'COBBLE_STONE' : 'WOOD_PLANK');
  }
  b.setName('Villager Tower');
}, [TX, TY, TZ]);
await hg(A, () => { window.hearthguard.pressKey('Enter'); window.hearthguard.pressKey('KeyC'); window.hearthguard.pressKey('KeyB'); });
await waitFor(async () => (await hg(B, () => window.hearthguard.blueprints())).length === 1, 5000);
const tower = (await hg(B, () => window.hearthguard.blueprints()))[0];
check('tower blueprint placed with scaffolding', tower && tower.scaffolding > 0, tower && `${tower.voxels} voxels, ${tower.scaffolding} scaffolding`);
let climbed = false, maxY = 0, orderOk = true;
const cells = [];
for (let dy = 0; dy < 7; dy++) for (let dx = 0; dx < 2; dx++) for (let dz = 0; dz < 2; dz++) cells.push([TX + dx, TY + dy, TZ + dz]);
await hg(B, ([x, y, z]) => window.hearthguard.setCamera(Math.PI * 1.25, 0.45, 14), [TX, TY, TZ]);
let shots = 0;
const built = await waitFor(async () => {
  const vs = await vill(B);
  for (const v of vs) {
    const c = [Math.floor(v.x), Math.floor(v.y + 0.05), Math.floor(v.z)];
    if (v.y >= TY + 2 && (await hg(B, (c) => window.hearthguard.isScaffold(...c), c))) climbed = true;
    if (Math.abs(v.x - (TX + 1)) < 3 && Math.abs(v.z - (TZ + 1)) < 3) maxY = Math.max(maxY, v.y - TY);
  }
  const snap = await hg(B, (cells) => cells.map((c) => window.hearthguard.getBlock(...c)), cells);
  for (let l = 1; l < 7; l++) if (snap.slice(l * 4, l * 4 + 4).some((b) => b !== 0) && snap.slice((l - 1) * 4, l * 4).some((b) => b === 0)) orderOk = false;
  const done = (await hg(B, () => window.hearthguard.blueprints())).length === 0;
  if (climbed && shots === 0) { shots++; await B.screenshot({ path: `${OUT}/4-B-villagers-on-scaffolding.png` }); }
  return done;
}, 180000);
check('Workers construct the whole tower block-by-block (no Commander beam used)', built);
check('Workers climbed the scaffolding to build upper storeys', climbed, `highest villager near the tower: ${maxY.toFixed(1)} above its base`);
check('villager construction goes bottom-to-top', orderOk);
check('scaffolding cleared when the villagers finish', (await hg(B, () => window.hearthguard.scaffoldCount())) === 0);
// Nobody may be left stranded on top of the finished tower.
const down = await waitFor(async () => (await vill(B)).every((v) => v.y < TY + 2 || Math.hypot(v.x - (TX + 1), v.z - (TZ + 1)) > 3), 20000);
check('no villager is left stranded on the finished tower', down, JSON.stringify((await vill(B)).map((v) => [v.name, +(v.y - TY).toFixed(1)])));
await sleep(500);
await B.screenshot({ path: `${OUT}/5-B-tower-built.png` });
await hg(A, () => window.hearthguard.setCamera(Math.PI * 0.8, 0.55, 14));
await sleep(400);
await A.screenshot({ path: `${OUT}/6-A-town.png` });

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${OUT}/`);
process.exit(failed ? 1 : 0);
