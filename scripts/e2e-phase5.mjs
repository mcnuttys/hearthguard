// Phase 5 end-to-end: ore veins + mine designation, the guild chain (Worker -> Carpenter -> Mason -> Runesmith -> Knight),
// Town Gates that lock with the bell, chassis swapping with abilities and looks, procedural audio + particles,
// and world persistence across a real server restart.
// This script starts (and restarts) its own server on PORT 8091 with a temporary data folder; build the client first:
//   npm run build && node scripts/e2e-phase5.mjs
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const PORT = 8091;
const BASE = `http://localhost:${PORT}`;
const OUT = 'e2e-out/phase5';
mkdirSync(OUT, { recursive: true });
const DATA = mkdtempSync(join(tmpdir(), 'hearthguard-'));
const room = `p5-${Date.now().toString(36)}`;
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(300); } return false; };

let server = null;
let serverLog = '';
const startServer = async () => {
  server = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: 'server', env: { ...process.env, PORT: String(PORT), HEARTHGUARD_DEBUG: '1', HEARTHGUARD_DATA: DATA }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (d) => { serverLog += d; });
  server.stderr.on('data', (d) => { serverLog += d; });
  await waitFor(async () => serverLog.includes('listening'), 20000);
};
const stopServer = async () => {
  const done = new Promise((r) => server.once('exit', r));
  server.kill('SIGTERM');
  await done;
};

await startServer();
const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
});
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
const send = (p, m) => hg(p, (m) => window.hearthguard.send(m), m);
const units = (p) => hg(p, () => window.hearthguard.units());
const stock = (p) => hg(p, () => window.hearthguard.stockpile());
const pos = (p) => hg(p, () => window.hearthguard.state().pos);
const toasts = (p) => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent));
const getB = (p, c) => hg(p, (c) => window.hearthguard.getBlock(...c), c);
const B_ = { STONE: 4, SANDSTONE: 3, IRON_ORE: 15, MANA_ORE: 16, GATE_OPEN: 18, GATE_CLOSED: 19, MASON_BENCH: 20, RUNE_FORGE: 21, PLANKS: 8 };
const JOB = { WORKER: 0, CARPENTER: 1, FOOTMAN: 2, MASON: 4, RUNESMITH: 5, KNIGHT: 6 };

const A = await open('Aldric');
await send(A, { t: 'debug', cmd: 'freezeClock' });
await send(A, { t: 'debug', cmd: 'grant' });
await sleep(500);
const town = await hg(A, () => window.hearthguard.town());
const [HX, HY, HZ] = town.hearth;

// ---- 1. Ore veins ----
const ores = await hg(A, ([hx, hy, hz]) => {
  let mana = 0, iron = 0;
  for (let x = hx - 40; x < hx + 40; x++) for (let z = hz - 40; z < hz + 40; z++) for (let y = 1; y < hy + 10; y++) {
    const b = window.hearthguard.getBlock(x, y, z);
    if (b === 16) mana++; else if (b === 15) iron++;
  }
  return { mana, iron };
}, [HX, HY, HZ]);
check('Mana-Shard veins and Iron Ore pockets generate inside the plateaus', ores.mana > 20 && ores.iron > 20, JSON.stringify(ores));

// ---- 2. Mine designation (M): Workers dig out the marked region ----
// A 3x2x3 quarry pit beside the town (all solid ground).
const pit = await hg(A, ([hx, hy, hz]) => {
  for (const [dx, dz] of [[6, -5], [-6, -5], [6, 6], [-7, 5], [8, 0]]) {
    const x = hx + dx, z = hz + dz;
    let top = hy + 6; while (top > 1 && !window.hearthguard.isSolid(window.hearthguard.getBlock(x, top, z))) top--;
    let ok = true;
    for (let a = 0; a < 3; a++) for (let c = 0; c < 3; c++) for (let y = top - 1; y <= top; y++) if (!window.hearthguard.isSolid(window.hearthguard.getBlock(x + a, y, z + c))) ok = false;
    if (ok) return { min: [x, top - 1, z], max: [x + 2, top, z + 2] };
  }
  return null;
}, [HX, HY, HZ]);
await hg(A, () => window.hearthguard.pressKey('KeyM'));
check('M switches to Mine mode', (await A.textContent('#mode-label')).startsWith('Mine'));
await hg(A, () => window.hearthguard.pressKey('KeyM'));
const stone0 = (await stock(A)).stone;
await hg(A, (p) => window.hearthguard.mine(p.min, p.max), pit);
await sleep(600);
check('mine designation marks the whole box (any rock or soil)', (await hg(A, () => window.hearthguard.marks())) >= 18, `${await hg(A, () => window.hearthguard.marks())} marks`);
const pitCells = []; for (let x = pit.min[0]; x <= pit.max[0]; x++) for (let y = pit.min[1]; y <= pit.max[1]; y++) for (let z = pit.min[2]; z <= pit.max[2]; z++) pitCells.push([x, y, z]);
const dug = await waitFor(async () => (await hg(A, (cs) => cs.filter((c) => window.hearthguard.getBlock(...c) === 0).length, pitCells)) >= 12, 90000);
check('Workers excavate the marked region on their own', dug, `${await hg(A, (cs) => cs.filter((c) => window.hearthguard.getBlock(...c) === 0).length, pitCells)}/${pitCells.length} dug`);
await A.screenshot({ path: `${OUT}/1-quarry.png` });

// ---- 3. Guild chain: Worker -> Carpenter -> Mason -> Runesmith ----
const bench = town.workbenches[0];
await hg(A, (b) => window.hearthguard.openBench(...b), bench);
await hg(A, () => window.hearthguard.craft('CARPENTER_SAW'));
const carp = await waitFor(async () => (await units(A)).some((u) => u.job === JOB.CARPENTER), 60000);
check('a Worker becomes a Carpenter (saw)', carp);
await hg(A, () => window.hearthguard.craft('MASON_CHISEL'));
const mason = await waitFor(async () => (await units(A)).some((u) => u.job === JOB.MASON), 60000);
check("the Carpenter crafts a Mason's Chisel and a villager becomes a Mason", mason);
check('promotion plays a fanfare with golden sparkles', (await hg(A, () => window.hearthguard.juice())).particles > 30);
// Place a Mason's Workbench and a gate next to Aldric (now allowed because the town has a Mason).
const spot = async (dx, dz) => hg(A, ([dx, dz]) => {
  const p = window.hearthguard.state().pos;
  const x = Math.floor(p.x) + dx, z = Math.floor(p.z) + dz;
  let y = Math.floor(p.y) + 2; while (y > 1 && !window.hearthguard.isSolid(window.hearthguard.getBlock(x, y - 1, z))) y--;
  return [x, y, z];
}, [dx, dz]);
const mb = await spot(2, -1);
await hg(A, () => window.hearthguard.pressKey('Digit9')); // Mason's Workbench slot
await hg(A, (c) => window.hearthguard.place(c[0], c[1], c[2], 20), mb);
const mbOk = await waitFor(async () => (await getB(A, mb)) === B_.MASON_BENCH && (await hg(A, () => window.hearthguard.town())).stations.some((s) => s.kind === 'mason'), 4000);
check("a Mason's Workbench can be built once the town has a Mason", mbOk);
await hg(A, (b) => window.hearthguard.openBench(...b), mb);
check("the Mason's Workbench offers mason recipes", (await A.textContent('#craft-title')).includes('Mason') && (await A.textContent('#craft-recipes')).includes('Runesmith'));
await hg(A, () => window.hearthguard.craft('RUNESMITH_HAMMER'));
const rs = await waitFor(async () => (await units(A)).some((u) => u.job === JOB.RUNESMITH), 70000);
check("the Mason crafts a Runesmith's Hammer and a villager becomes a Runesmith", rs, JSON.stringify((await units(A)).map((u) => u.job)));
const rf = await spot(-2, -1);
await hg(A, (c) => window.hearthguard.place(c[0], c[1], c[2], 21), rf);
const rfOk = await waitFor(async () => (await getB(A, rf)) === B_.RUNE_FORGE, 4000);
check('a Rune Forge can be built once the town has a Runesmith', rfOk);
// Footman -> Knight via forged plate; Rune-Core raises the chassis tier.
await hg(A, (b) => window.hearthguard.openBench(...b), bench);
await hg(A, () => window.hearthguard.craft('FOOTMAN_SWORD'));
await hg(A, (b) => window.hearthguard.openBench(...b), rf);
await hg(A, () => window.hearthguard.craft('KNIGHT_PLATE'));
await hg(A, () => window.hearthguard.craft('RUNE_CORE'));
const knight = await waitFor(async () => (await units(A)).some((u) => u.job === JOB.KNIGHT), 90000);
check('the Runesmith forges Knight Plate and a Footman becomes a Knight', knight, JSON.stringify((await units(A)).map((u) => u.job)));
const tier = await waitFor(async () => (await hg(A, () => window.hearthguard.chassisTier())) >= 1, 40000);
check('a forged Rune-Core raises every chassis tier (+max HP)', tier && (await A.textContent('#hp-text')).includes('/ 155'), await A.textContent('#hp-text'));
await hg(A, () => window.hearthguard.pressKey('KeyF'));
await hg(A, () => window.hearthguard.setCamera(Math.PI * 0.85, 0.45, 9));
await sleep(500);
await A.screenshot({ path: `${OUT}/2-guilds.png` });

// ---- 4. Town Gates ----
const g1 = await spot(0, 3);
const g2 = [g1[0] + 1, g1[1], g1[2]];
await hg(A, () => window.hearthguard.pressKey('Equal')); // gate slot
for (const c of [g1, g2, [g1[0], g1[1] + 1, g1[2]], [g2[0], g2[1] + 1, g2[2]]]) { await hg(A, (c) => window.hearthguard.place(c[0], c[1], c[2], 18), c); await sleep(150); }
const gatesUp = await waitFor(async () => (await getB(A, g1)) === B_.GATE_OPEN && (await getB(A, g2)) === B_.GATE_OPEN, 4000);
check('Town Gate voxels can be built (Mason in town)', gatesUp);
check('an open gate lets friendly units through (not solid)', !(await hg(A, (c) => window.hearthguard.isSolid(window.hearthguard.getBlock(...c)), g1)));
await hg(A, () => window.hearthguard.pressKey('KeyG'));
const locked = await waitFor(async () => (await getB(A, g1)) === B_.GATE_CLOSED && (await getB(A, g2)) === B_.GATE_CLOSED, 5000);
check('ringing the Town Bell locks every gate (solid)', locked && (await hg(A, (c) => window.hearthguard.isSolid(window.hearthguard.getBlock(...c)), g1)));
await hg(A, () => window.hearthguard.setCamera(Math.PI, 0.35, 7));
await sleep(400);
await A.screenshot({ path: `${OUT}/3-gate-locked.png` });
await hg(A, () => window.hearthguard.pressKey('KeyG'));
check('standing the bell down opens them again', await waitFor(async () => (await getB(A, g1)) === B_.GATE_OPEN, 5000));

// ---- 5. Chassis bay, looks and abilities ----
const B = await open('Bryn');
await sleep(1000);
const pa = await pos(A);
check('Aldric is at the chassis bay (Town Hearth)', Math.hypot(pa.x - HX - 0.5, pa.z - HZ - 0.5) <= 6);
await hg(A, () => window.hearthguard.pressKey('KeyV')); // vanguard -> mason
const masonSeen = await waitFor(async () => (await hg(B, () => window.hearthguard.commanders())).find((c) => c.name === 'Aldric')?.chassis === 'mason', 3000);
check('V at the Hearth swaps to the Mason-Rig and teammates see it', masonSeen);
check('the Mason-Rig has its own max HP (100 + tier)', await waitFor(async () => (await A.textContent('#hp-text')).includes('/ 115'), 2000), await A.textContent('#hp-text'));
await hg(B, () => window.hearthguard.setCamera(Math.PI * 0.2, 0.35, 6));
await sleep(500);
await B.screenshot({ path: `${OUT}/4-B-sees-mason-rig.png` });
await hg(A, () => window.hearthguard.pressKey('KeyV')); // mason -> steward
await waitFor(async () => (await hg(A, () => window.hearthguard.combat())).chassis === 'steward', 3000);
// Steward-Rig doubles dig yield.
const rock = await hg(A, () => {
  const p = window.hearthguard.state().pos;
  for (let dx = -3; dx <= 3; dx++) for (let dz = -3; dz <= 3; dz++) for (let y = Math.floor(p.y) - 1; y >= Math.floor(p.y) - 6; y--) {
    const b = window.hearthguard.getBlock(Math.floor(p.x) + dx, y, Math.floor(p.z) + dz);
    if ((b === 3 || b === 4) && Math.hypot(dx, dz) > 1.5) return [Math.floor(p.x) + dx, y, Math.floor(p.z) + dz];
  }
  return null;
});
let stewardYield = null;
if (rock) {
  // clear what's above so it is in reach
  for (let y = rock[1] + 2; y > rock[1]; y--) { await hg(A, (c) => window.hearthguard.dig(c[0], c[1], c[2]), [rock[0], y, rock[2]]); await sleep(150); }
  await sleep(500);
  const s0 = (await stock(A)).stone;
  await hg(A, (c) => window.hearthguard.dig(c[0], c[1], c[2]), rock);
  await waitFor(async () => (await stock(A)).stone !== s0, 3000);
  stewardYield = (await stock(A)).stone - s0;
}
check('the Steward-Rig gets double resources from digging', stewardYield === 2, `+${stewardYield} stone`);
await hg(A, () => window.hearthguard.pressKey('KeyV')); // steward -> vanguard
await waitFor(async () => (await hg(A, () => window.hearthguard.combat())).chassis === 'vanguard', 3000);
await hg(A, () => window.hearthguard.pressKey('KeyT'));
check('Vanguard Warhorn rallies nearby soldiers', await waitFor(async () => (await toasts(A)).some((t) => t.includes('Warhorn')), 3000), (await toasts(A)).join(' | '));
await send(A, { t: 'debug', cmd: 'raiderHere' });
await waitFor(async () => (await units(A)).some((u) => u.job === 3), 3000);
await hg(A, () => window.hearthguard.pressKey('KeyZ'));
const stunned = await waitFor(async () => (await units(A)).some((u) => u.job === 3 && u.hp < 1 && u.state === 0), 3000);
check('Vanguard Shield Bash hits, stuns and knocks back a goblin', stunned);
// Hearth swaps only: walk away and try.
await B.keyboard.down('KeyW'); await B.keyboard.down('Space');
await waitFor(async () => { const p = await pos(B); return Math.hypot(p.x - HX, p.z - HZ) > 8; }, 12000);
await B.keyboard.up('Space'); await B.keyboard.up('KeyW');
const pb = await pos(B);
if (Math.hypot(pb.x - HX, pb.z - HZ) > 7) {
  await hg(B, () => window.hearthguard.pressKey('KeyV'));
  await sleep(500);
  check('chassis can only be swapped at the Hearth or a Rune Forge', (await toasts(B)).some((t) => t.includes('Hearth')) && (await hg(B, () => window.hearthguard.combat())).chassis === 'vanguard');
} else check('chassis can only be swapped at the Hearth or a Rune Forge', false, 'Bryn could not walk far enough away');

// ---- 6. Juice ----
const juice = await hg(A, () => window.hearthguard.juice());
check('procedural Web Audio is running and sound effects played', juice.audio && juice.sounds > 10, JSON.stringify(juice));
check('voxel particle bursts spawned for digging, placing, hits and promotions', juice.particles > 100, JSON.stringify(juice));

// ---- 7. Persistence across a server restart ----
const marker = await spot(-1, 3);
await hg(A, (c) => window.hearthguard.place(c[0], c[1], c[2], 8), marker); // a plank "signpost"
await sleep(800);
await hg(A, () => window.hearthguard.command('/save'));
check('/save writes the kingdom to disk', await waitFor(async () => (await toasts(A)).some((t) => t.includes('saved the kingdom')), 4000));
const before = {
  stock: await stock(A),
  villagers: (await hg(A, () => window.hearthguard.villagers())).map((v) => `${v.name}:${v.job}`).sort(),
  marker: await getB(A, marker), gate: await getB(A, g1), mb: await getB(A, mb), rf: await getB(A, rf), pitAir: await getB(A, pit.max),
  tier: await hg(A, () => window.hearthguard.chassisTier()),
};
await B.close();
await A.close();
await stopServer();
check('the server saved on shutdown', serverLog.includes('SIGTERM: saving') && existsSync(join(DATA, 'rooms', `${room}.json`)));
serverLog = '';
await startServer();
const A2 = await open('Aldric');
await sleep(1500);
const after = {
  stock: await stock(A2),
  villagers: (await hg(A2, () => window.hearthguard.villagers())).map((v) => `${v.name}:${v.job}`).sort(),
  marker: await getB(A2, marker), gate: await getB(A2, g1), mb: await getB(A2, mb), rf: await getB(A2, rf), pitAir: await getB(A2, pit.max),
  tier: await hg(A2, () => window.hearthguard.chassisTier()),
};
check('after a restart the edited terrain is back (placed block, quarry, gate, stations)',
  after.marker === before.marker && after.gate === before.gate && after.mb === B_.MASON_BENCH && after.rf === B_.RUNE_FORGE && after.pitAir === before.pitAir,
  JSON.stringify({ before: [before.marker, before.gate, before.mb, before.rf, before.pitAir], after: [after.marker, after.gate, after.mb, after.rf, after.pitAir] }));
const sameStock = ['wood', 'stone', 'iron', 'mana'].every((k) => Math.abs(after.stock[k] - before.stock[k]) <= 2);
check('the stockpile is restored', sameStock, `${JSON.stringify(before.stock)} -> ${JSON.stringify(after.stock)}`);
check('the villager roster (names and guilds) is restored', JSON.stringify(after.villagers) === JSON.stringify(before.villagers), after.villagers.join(', '));
check('the chassis tier is restored', after.tier === before.tier, `${before.tier} -> ${after.tier}`);
await hg(A2, () => window.hearthguard.pressKey('KeyG'));
const relocked = await waitFor(async () => (await getB(A2, g1)) === B_.GATE_CLOSED || (await getB(A2, g2)) === B_.GATE_CLOSED, 10000);
check('restored gates still lock with the bell', relocked,
  `alert ${(await hg(A2, () => window.hearthguard.combat())).alert}, gate blocks ${await getB(A2, g1)},${await getB(A2, g2)}; ${serverLog.split('\n').filter((l) => /bell|restored/.test(l)).join(' / ')}`);
await hg(A2, () => window.hearthguard.pressKey('KeyG'));
await hg(A2, () => window.hearthguard.setCamera(Math.PI * 0.85, 0.5, 12));
await sleep(600);
await A2.screenshot({ path: `${OUT}/5-after-restart.png` });

await browser.close();
await stopServer();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${OUT}/`);
process.exit(failed ? 1 : 0);
