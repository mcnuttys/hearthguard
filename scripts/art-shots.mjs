// Art-pass screenshots: fixed room seed, same camera framings. Usage: node scripts/art-shots.mjs <outDir> [baseUrl]
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';

const OUT = process.argv[2] ?? 'e2e-out/art';
const BASE = process.argv[3] ?? 'http://localhost:8080';
const ROOM = process.env.ROOM ?? 'artpass';
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: 1 })).newPage();
page.on('pageerror', (e) => console.log(`page error: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log(`console ${m.type()}: ${m.text()}`); });
await page.goto(`${BASE}/?room=${ROOM}&name=Aldric&debug=1`);
for (let i = 0; i < 160; i++) { const s = await page.evaluate(() => window.hearthguard.state()); if (s.spawned && s.chunks > 400 && s.pendingMeshes === 0) break; await sleep(500); }
await sleep(1000);
await page.screenshot({ path: `${OUT}/0-title.png` });
await page.evaluate(() => window.hearthguard.hideOverlay());
await page.evaluate(() => { window.hearthguard.send({ t: 'debug', cmd: 'freezeClock' }); window.hearthguard.send({ t: 'debug', cmd: 'grant' }); window.hearthguard.send({ t: 'debug', cmd: 'grant' }); });
const town = await page.evaluate(() => window.hearthguard.town());
const h = town.hearth;
// Timber Cottage near the hearth so scaffolding and villagers building are in shot.
await page.keyboard.press('KeyB');
await page.keyboard.press('Digit1');
let placed = false;
for (const [dx, dz] of [[6, 0], [-7, 0], [0, 6], [0, -7], [6, 6], [-7, -7], [7, -6], [-6, 7]]) {
  const y = await page.evaluate(([x, z]) => window.hearthguard.groundAt(x, z), [h[0] + dx, h[2] + dz]);
  if (y == null) continue;
  placed = await page.evaluate(([x, y, z]) => window.hearthguard.build.placeAt(x, y, z), [h[0] + dx, y, h[2] + dz]);
  if (placed) break;
}
console.log('cottage placed:', placed);
await page.keyboard.press('KeyB');
await page.evaluate(([x, y, z]) => window.hearthguard.teleport(x + 2.5, y + 1, z - 3.5), h);
await sleep(9000);
const shot = async (name, yaw, pitch, dist, settle = 1200) => {
  await page.evaluate(([a, b, c]) => window.hearthguard.setCamera(a, b, c), [yaw, pitch, dist]);
  await sleep(settle);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('shot', name, JSON.stringify(await page.evaluate(() => window.hearthguard.state().fps)));
};
await shot('1-town-close', Math.PI * 1.75, 0.8, 13);
await shot('2-town-wide', Math.PI * 0.25, 0.85, 26);
await sleep(12000);
await shot('3-building', Math.PI * 1.3, 0.75, 18);
// Character close-up: walk the Commander next to the hearth and frame the villagers around it.
await page.evaluate(([x, y, z]) => window.hearthguard.teleport(x - 1.5, y + 1, z - 1.5), h);
await sleep(1500);
// A grove: find the densest patch of tree trunks near town and look across it.
const grove = await page.evaluate(([hx, hy, hz]) => {
  const g = window.hearthguard; let best = null, bestN = 0;
  for (let x = hx - 40; x <= hx + 40; x += 4) for (let z = hz - 40; z <= hz + 40; z += 4) {
    let n = 0;
    for (let dx = -6; dx <= 6; dx++) for (let dz = -6; dz <= 6; dz++) for (let y = hy - 6; y < hy + 8; y++) if (g.getBlock(x + dx, y, z + dz) === 6) { n++; break; }
    if (n > bestN) { bestN = n; best = [x, z]; }
  }
  return best && [best[0], g.groundAt(best[0], best[1]) ?? hy, best[1]];
}, h);
await shot('4-characters', Math.PI * 1.75, 0.3, 6.5, 1500);
if (grove) {
  // High overview pointed toward the grove so the mix of tree shapes is visible.
  const yaw = Math.atan2(h[0] - grove[0], h[2] - grove[2]);
  await shot('6-grove', yaw, 0.6, 30, 2500);
}
// Finish the cottage with the build-beam so the tiled roof shows.
const cot = (await page.evaluate(() => window.hearthguard.blueprints())).find((b) => b.name === 'Timber Cottage');
if (cot) {
  for (let i = 0; i < 4; i++) await page.evaluate(() => window.hearthguard.send({ t: 'debug', cmd: 'grant' }));
  await page.evaluate((id) => window.hearthguard.beam(id), cot.id);
  for (let i = 0; i < 90; i++) { if (!(await page.evaluate(() => window.hearthguard.blueprints())).length) break; await sleep(1000); }
  await page.evaluate(() => window.hearthguard.beam(null));
  await sleep(2000);
  await shot('7-cottage', Math.PI * 1.3, 0.7, 16, 1500);
}
await page.evaluate(() => window.hearthguard.send({ t: 'debug', cmd: 'night' }));
await sleep(4000);
await shot('5-night', Math.PI * 1.75, 0.8, 16, 1500);
await browser.close();
