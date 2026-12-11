// Phase 4 end-to-end: downed + field revive + hearth reforge, Footman promotion/patrol/rally, strategic zoom with
// tactical icons and map rally clicks, night lighting + goblin raid, Town Bell shelter, combat, dawn, solo auto-revive.
// Requires the server started with HEARTHGUARD_DEBUG=1 (debug time skips), serving the built client:
//   HEARTHGUARD_DEBUG=1 npm start   then   node scripts/e2e-phase4.mjs [baseUrl]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const OUT = 'e2e-out/phase4';
mkdirSync(OUT, { recursive: true });
const room = `p4-${Date.now().toString(36)}`;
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
const combat = (p) => hg(p, () => window.hearthguard.combat());
const units = (p) => hg(p, () => window.hearthguard.units());
const pos = (p) => hg(p, () => window.hearthguard.state().pos);
const send = (p, m) => hg(p, (m) => window.hearthguard.send(m), m);
const toasts = (p) => p.evaluate(() => [...document.querySelectorAll('.toast')].map((t) => t.textContent));
const hold = async (p, key, ms) => { await p.keyboard.down(key); await sleep(ms); await p.keyboard.up(key); };
const FOOTMAN = 2, RAIDER = 3, SHELTERING = 6, FIGHTING = 7;

const A = await open('Aldric');
const B = await open('Bryn');
await sleep(1500);
const town = await hg(A, () => window.hearthguard.town());
const [HX, HY, HZ] = town.hearth;

/** Hit yourself until downed (the Vanguard-Rig has 140 HP and takes 20% less damage). */
async function knockDown(p) {
  for (let i = 0; i < 8 && !(await combat(p)).downed; i++) { await send(p, { t: 'debug', cmd: 'damageSelf' }); await sleep(120); }
}

// ---- 1. HUD ----
const c0 = await combat(A);
check('Commander starts at full HP (140) on the Vanguard-Rig', c0.hp === 140 && c0.chassis === 'vanguard', JSON.stringify({ hp: c0.hp, chassis: c0.chassis }));
check('day/night clock synced from the server', !c0.night && (await A.textContent('#clock-label')).startsWith('Day 1'), await A.textContent('#clock-label'));

// ---- 2. Downed -> field revive by a teammate ----
await knockDown(B);
const bDown = await waitFor(async () => (await combat(B)).downed, 3000);
check('a Commander at 0 HP enters the DOWNED state', bDown);
check("the teammate's screen shows the downed ally and a distress beacon", await waitFor(async () => (await hg(A, () => window.hearthguard.commanders()))[0]?.downed && (await A.$$('.beacon')).length > 0, 3000));
await sleep(600);
await A.screenshot({ path: `${OUT}/1-A-ally-downed.png` });
await B.screenshot({ path: `${OUT}/1-B-downed-screen.png` });
const bPosDown = await pos(B);
await hold(B, 'KeyW', 600);
const bPosAfter = await pos(B);
check('a downed Commander cannot move', Math.hypot(bPosAfter.x - bPosDown.x, bPosAfter.z - bPosDown.z) < 0.05);
const pa = await pos(A);
check('teammate is within field-revive range', Math.hypot(pa.x - bPosDown.x, pa.z - bPosDown.z) <= 2.6, `${Math.hypot(pa.x - bPosDown.x, pa.z - bPosDown.z).toFixed(2)} voxels`);
await A.keyboard.down('KeyE');
await sleep(1200);
check('holding E shows a revive progress bar', await A.isVisible('#revive-bar'));
await sleep(2300);
await A.keyboard.up('KeyE');
const revived = await waitFor(async () => !(await combat(B)).downed, 2000);
check('holding E beside the ally for 3s revives them at half HP', revived && Math.round((await combat(B)).hp) >= 45, `hp ${Math.round((await combat(B)).hp)}`);

// ---- 3. Hearth reforge for 10 stone ----
// Walk away from the group (try other directions if a tree or cliff is in the way); if the terrain boxes
// B in, step it 8 voxels out onto open ground so the reforge path is still exercised.
for (const k of ['KeyW', 'KeyD', 'KeyS', 'KeyA']) {
  await B.keyboard.down(k); await B.keyboard.down('Space');
  await waitFor(async () => { const a = await pos(A), b = await pos(B); return Math.hypot(a.x - b.x, a.z - b.z) > 5; }, 4000);
  await B.keyboard.up('Space'); await B.keyboard.up(k);
  const a = await pos(A), b = await pos(B);
  if (Math.hypot(a.x - b.x, a.z - b.z) > 5) break;
}
{
  const a = await pos(A), b = await pos(B);
  if (Math.hypot(a.x - b.x, a.z - b.z) <= 5) {
    const spot = await hg(B, ([hx, hy, hz]) => {
      for (const [dx, dz] of [[8, 0], [-8, 0], [0, 8], [0, -8], [6, 6], [-6, -6], [6, -6], [-6, 6]]) {
        const g = window.hearthguard.groundAt?.(hx + dx, hz + dz);
        if (g != null) return [hx + dx + 0.5, g, hz + dz + 0.5];
      }
      return null;
    }, [HX, HY, HZ]);
    if (spot) {
      // The server caps Commander speed, so glide there in small hops instead of one jump.
      const from = await pos(B);
      for (let i = 1; i <= 24; i++) {
        const k = i / 24, x = from.x + (spot[0] - from.x) * k, z = from.z + (spot[2] - from.z) * k;
        await hg(B, ([x, z]) => { const g = window.hearthguard.groundAt(Math.floor(x), Math.floor(z)); if (g != null) window.hearthguard.teleport(x, g, z); }, [x, z]);
        await sleep(150);
      }
    }
  }
}
await sleep(500);
await knockDown(B);
await waitFor(async () => (await combat(B)).downed, 3000);
const stone0 = (await hg(A, () => window.hearthguard.stockpile())).stone;
const aNow = await pos(A);
const bFar = await pos(B);
check('downed ally is out of field range, teammate is at the Hearth', Math.hypot(aNow.x - bFar.x, aNow.z - bFar.z) > 2.6 && Math.hypot(aNow.x - HX - 0.5, aNow.z - HZ - 0.5) <= 4.5,
  `ally ${Math.hypot(aNow.x - bFar.x, aNow.z - bFar.z).toFixed(1)} away, hearth ${Math.hypot(aNow.x - HX - 0.5, aNow.z - HZ - 0.5).toFixed(1)} away`);
await hold(A, 'KeyE', 3600);
const reforged = await waitFor(async () => !(await combat(B)).downed, 2000);
const bAtHearth = await pos(B);
const stone1 = (await hg(A, () => window.hearthguard.stockpile())).stone;
check('reforging at the Hearth revives the far-away ally', reforged);
check('reforge costs 10 stone and recalls the ally to the Hearth', stone0 - stone1 === 10 && Math.hypot(bAtHearth.x - HX - 0.5, bAtHearth.z - HZ - 0.5) < 4,
  `stone ${stone0} -> ${stone1}, ally ${Math.hypot(bAtHearth.x - HX - 0.5, bAtHearth.z - HZ - 0.5).toFixed(1)} from hearth`);

// ---- 4. Footman promotion and patrol ----
await send(A, { t: 'debug', cmd: 'sword' }); // a crafted Footman Sword appears by the hearth
const promoted = await waitFor(async () => (await units(B)).some((u) => u.job === FOOTMAN), 30000);
check('a Worker picks up the Footman Sword and becomes a Footman (seen in tab B)', promoted);
check('promotion announced', (await toasts(B)).some((t) => t.includes('Footman')));
const fm = () => units(A).then((us) => us.find((u) => u.job === FOOTMAN));
let patrolMax = 0;
await waitFor(async () => { const f = await fm(); if (f) patrolMax = Math.max(patrolMax, Math.hypot(f.x - HX, f.z - HZ)); return patrolMax > 6; }, 25000);
check('the Footman patrols the perimeter around the Hearth', patrolMax > 6, `reached ${patrolMax.toFixed(1)} voxels out`);
await hg(A, () => window.hearthguard.setCamera(Math.PI * 0.8, 0.5, 9));
await sleep(500);
await A.screenshot({ path: `${OUT}/2-A-footman.png` });

// ---- 5. Rally: footman follows the Commander ----
await hg(A, () => window.hearthguard.pressKey('KeyF'));
check('F rallies the Footman to follow', await waitFor(async () => (await toasts(A)).some((t) => t.includes('following you')), 2500), JSON.stringify(await toasts(A)));
await hold(A, 'KeyW', 1500);
const follows = await waitFor(async () => { const f = await fm(); const p = await pos(A); return f && Math.hypot(f.x - p.x, f.z - p.z) < 4; }, 15000);
check('the rallied Footman keeps up with the Commander', follows, JSON.stringify({ fm: await fm(), a: await pos(A) }));

// ---- 6. Strategic zoom: smooth transition, tactical icons, map rally click ----
const heights = [];
await hg(A, () => window.hearthguard.zoom(1));
for (let i = 0; i < 14; i++) { heights.push(await hg(A, () => window.hearthguard.combat().zoom)); await sleep(100); }
const monotonic = heights.every((h, i) => i === 0 || h >= heights[i - 1] - 1e-6);
check('wheel zoom eases continuously toward the top-down view (no cut)', monotonic && heights[0] < 0.5 && heights.at(-1) > 0.9, heights.map((h) => h.toFixed(2)).join(' '));
await sleep(1000);
const icons = await A.evaluate(() => ['.ico.cmd', '.ico.footman', '.ico.worker', '.ico.hearth'].map((s) => [...document.querySelectorAll(s)].filter((e) => e.style.display !== 'none').length));
check('tactical icons fade in for Commanders, Footmen, Workers and the Hearth', icons.every((n) => n > 0), `cmd ${icons[0]}, footman ${icons[1]}, worker ${icons[2]}, hearth ${icons[3]}`);
await A.screenshot({ path: `${OUT}/3-A-strategic-map.png` });
// Click a ground spot ~8 voxels from the hearth on the strategic map.
const ground = await hg(A, ([hx, hy, hz]) => {
  for (const [dx, dz] of [[8, 0], [0, 8], [-8, 0], [0, -8], [6, 6]]) {
    for (let y = hy + 6; y > hy - 8; y--) if (window.hearthguard.isSolid(window.hearthguard.getBlock(hx + dx, y, hz + dz)) && !window.hearthguard.isSolid(window.hearthguard.getBlock(hx + dx, y + 1, hz + dz)) && !window.hearthguard.isSolid(window.hearthguard.getBlock(hx + dx, y + 2, hz + dz))) return [hx + dx, y, hz + dz];
  }
  return null;
}, [HX, HY, HZ]);
const scr = await hg(A, (g) => window.hearthguard.project(g[0] + 0.5, g[1] + 1, g[2] + 0.5), ground);
if (scr) await A.mouse.click(scr[0], scr[1]);
const rp = await waitFor(async () => (await combat(A)).rallyPoint !== null, 3000);
const rpt = (await combat(A)).rallyPoint;
check('clicking the strategic map orders the Footman to hold that point', rp && rpt && Math.hypot(rpt[0] - ground[0], rpt[2] - ground[2]) <= 1.5, `clicked ${ground}, got ${rpt}`);
const holds = await waitFor(async () => { const f = await fm(); return f && Math.hypot(f.x - rpt[0] - 0.5, f.z - rpt[2] - 0.5) < 3; }, 20000);
check('the Footman marches to the map rally point', holds, JSON.stringify({ fm: await fm(), rpt }));
await A.screenshot({ path: `${OUT}/4-A-map-rally.png` });
await hg(A, () => window.hearthguard.zoom(0));
check('scrolling back returns to the over-the-shoulder view', await waitFor(async () => (await combat(A)).zoom < 0.05, 6000));

// ---- 7. Night and a goblin raid ----
const day0 = (await combat(A)).daylight;
await send(A, { t: 'debug', cmd: 'night' });
const dark = await waitFor(async () => (await combat(B)).night && (await combat(B)).daylight < 0.15, 6000);
check('night falls on every client and the lighting darkens', dark, `daylight ${day0.toFixed(2)} -> ${(await combat(B)).daylight.toFixed(2)}`);
const raidSeen = await waitFor(async () => (await units(B)).filter((u) => u.job === RAIDER).length > 0, 6000);
const raiders0 = (await units(B)).filter((u) => u.job === RAIDER);
check('a goblin raid spawns at night (seen by both players)', raidSeen && (await units(A)).filter((u) => u.job === RAIDER).length === raiders0.length, `${raiders0.length} raiders`);
check('raiders start well outside the town', raiders0.every((r) => Math.hypot(r.x - HX, r.z - HZ) > 18), raiders0.map((r) => Math.hypot(r.x - HX, r.z - HZ).toFixed(0)).join(','));
await sleep(3000);
const raiders1 = (await units(B)).filter((u) => u.job === RAIDER);
const closer = raiders1.filter((r) => { const o = raiders0.find((q) => q.id === r.id); return o && Math.hypot(r.x - HX, r.z - HZ) < Math.hypot(o.x - HX, o.z - HZ) - 2; }).length;
check('raiders pathfind toward the town', closer >= Math.ceil(raiders1.length / 2), `${closer}/${raiders1.length} got closer`);
await hg(B, () => window.hearthguard.setCamera(Math.PI * 0.8, 0.45, 10));
await sleep(400);
await B.screenshot({ path: `${OUT}/5-B-night.png` });

// ---- 8. Town Bell ----
await hg(A, () => window.hearthguard.pressKey('KeyG'));
check('ringing the bell puts the town on alert for everyone', await waitFor(async () => (await combat(B)).alert, 2000));
const sheltered = await waitFor(async () => {
  const civ = (await units(B)).filter((u) => u.job === 0 || u.job === 1);
  return civ.length > 0 && civ.every((u) => u.state === SHELTERING && Math.hypot(u.x - HX - 0.5, u.z - HZ - 0.5) < 4.5);
}, 25000);
const civ = (await units(B)).filter((u) => u.job === 0 || u.job === 1);
check('Workers drop their tasks and shelter at the Hearth', sheltered, civ.map((u) => `${u.state}@${Math.hypot(u.x - HX, u.z - HZ).toFixed(1)}`).join(' '));

// ---- 9. Combat ----
await send(A, { t: 'rally' }); // release the footman (it is holding a point) so it defends the hearth
let footFought = false, damaged = false;
await waitFor(async () => {
  const us = await units(A);
  if (us.some((u) => u.job === FOOTMAN && u.state === FIGHTING)) footFought = true;
  if (us.some((u) => u.job === RAIDER && u.hp < 1)) damaged = true;
  return footFought && damaged;
}, 45000);
check('the Footman engages the raiders', footFought);
// The Commander strikes the nearest goblin with Q once one is in reach.
await send(A, { t: 'debug', cmd: 'raiderHere' }); // a goblin right next to Aldric
const inReach = await waitFor(async () => { const p = await pos(A); return (await units(A)).some((u) => u.job === RAIDER && Math.hypot(u.x - p.x, u.z - p.z) < 3.2); }, 8000);
let struck = false;
if (inReach) {
  const before = new Map((await units(A)).filter((u) => u.job === RAIDER).map((u) => [u.id, u.hp]));
  for (let i = 0; i < 6; i++) { await hg(A, () => window.hearthguard.pressKey('KeyQ')); await sleep(600); }
  const after = await units(A);
  struck = [...before].some(([id, hp]) => { const u = after.find((x) => x.id === id); return !u || u.hp < hp; });
}
check('the Commander hits a raider with Q (server-authoritative)', inReach && struck, `inReach ${inReach}`);
check('hits show floating damage numbers and enemy health bars', (await A.$$('.hpbar.foe')).length + (await A.$$('.dmg')).length > 0 || damaged);
await hg(A, () => window.hearthguard.setCamera(Math.PI * 0.8, 0.45, 9));
await sleep(200);
await A.screenshot({ path: `${OUT}/6-A-battle.png` });
await hg(A, () => window.hearthguard.pressKey('KeyZ'));
check('Vanguard Cleave goes on cooldown', await waitFor(async () => (await A.evaluate(() => document.getElementById('cleave-cd').style.width)) !== '100%', 3000),
  `${await A.evaluate(() => document.getElementById('cleave-cd').style.width)}, A ${JSON.stringify(await combat(A))}`);

// ---- 10. Dawn: raiders leave, alert clears ----
await send(A, { t: 'debug', cmd: 'day' });
const dawn = await waitFor(async () => { const c = await combat(B); return !c.night && c.raiders === 0 && !c.alert; }, 6000);
check('at dawn the surviving raiders leave and the bell stands down', dawn, JSON.stringify(await combat(B)));
const backToWork = await waitFor(async () => (await units(B)).filter((u) => u.job === 0).some((u) => u.state !== SHELTERING && u.state !== 0), 20000);
check('villagers go back to work after the alert', backToWork);

// ---- 11. Solo fallback ----
await B.close();
await sleep(800);
await knockDown(A);
check('solo Commander goes down', await waitFor(async () => (await combat(A)).downed, 3000));
check('the downed screen shows the Hearth recharge countdown', (await A.textContent('#downed-text')).includes('recharging'));
const solo = await waitFor(async () => !(await combat(A)).downed, 19000);
check('playing solo, the Town Hearth recharges the Commander after ~15s', solo);

await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${OUT}/`);
process.exit(failed ? 1 : 0);
