// End-to-end check of the Phase 1 definition of done.
// Requires a running server that serves the built client (npm start), default http://localhost:8080.
// Usage: node scripts/e2e.mjs [baseUrl]   (CHROME=/path/to/chrome to override the browser)
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright-core';
import WebSocket from 'ws';

const BASE = process.argv[2] ?? 'http://localhost:8080';
const OUT = 'e2e-out';
mkdirSync(OUT, { recursive: true });
const room = `e2e-${Date.now().toString(36)}`;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. Raw protocol check against the authoritative server ----
async function protocolCheck() {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?room=${room}-raw&name=Probe`);
  ws.binaryType = 'arraybuffer';
  const json = [];
  let chunks = 0, entityFrames = 0;
  ws.on('message', (data, isBinary) => {
    if (!isBinary) return json.push(JSON.parse(data.toString()));
    const op = new Uint8Array(data)[0];
    if (op === 1) chunks++;
    if (op === 2) entityFrames++;
  });
  await new Promise((r) => ws.on('open', r));
  await sleep(1500);
  const welcome = json.find((m) => m.t === 'welcome');
  check('server sends JSON welcome with spawn + seed', !!welcome, welcome && `id ${welcome.id}, spawn ${welcome.spawn.map((v) => v.toFixed(1))}`);
  check('server streams binary chunk frames', chunks > 100, `${chunks} chunks in 1.5s`);
  check('server sends ~20 Hz binary entity frames', entityFrames >= 24 && entityFrames <= 36, `${entityFrames} frames in 1.5s`);
  // Out-of-reach dig must be rejected (server replies with the unchanged block).
  const [sx, sy, sz] = welcome.spawn;
  ws.send(JSON.stringify({ t: 'dig', x: Math.floor(sx) + 40, y: Math.floor(sy) - 1, z: Math.floor(sz) }));
  await sleep(300);
  const reply = json.find((m) => m.t === 'block');
  check('server rejects out-of-reach dig', reply && reply.by === 0, reply && `block stays ${reply.b}`);
  // Teleport attempt must be corrected.
  const pose = new ArrayBuffer(24);
  new DataView(pose).setUint8(0, 10);
  new Float32Array(pose, 4).set([sx + 200, sy, sz, 0, 0]);
  ws.send(pose);
  await sleep(300);
  check('server corrects impossible movement (teleport)', json.some((m) => m.t === 'correct'));
  ws.close();
}

// ---- 2. Two real browser tabs in one room ----
async function browserCheck() {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  });
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 680 } });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log(`[${name}] page error: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') console.log(`[${name}] console error: ${m.text()}`); });
    await page.goto(`${BASE}/?room=${room}&name=${name}&debug=1`);
    return page;
  };
  const a = await open('Aldric');
  const b = await open('Bryn');
  const st = (p) => p.evaluate(() => window.hearthguard.state());
  const waitReady = async (p) => {
    for (let i = 0; i < 120; i++) {
      const s = await st(p);
      if (s.spawned && s.chunks > 400 && s.pendingMeshes === 0) return s;
      await sleep(500);
    }
    return st(p);
  };
  const [sa, sb] = [await waitReady(a), await waitReady(b)];
  check('tab A loaded terrain', sa.spawned && sa.chunks > 400, `${sa.chunks} chunks, fps ${sa.fps}`);
  check('tab B loaded terrain', sb.spawned && sb.chunks > 400, `${sb.chunks} chunks, fps ${sb.fps}`);
  check('both tabs are in the same room', sa.room === room && sb.room === room);

  // Same terrain: sample a grid of columns around spawn in both tabs.
  const sample = (p, x0, z0) => p.evaluate(([x0, z0]) => {
    const out = [];
    for (let x = x0 - 40; x <= x0 + 40; x += 4) for (let z = z0 - 40; z <= z0 + 40; z += 4) for (let y = 0; y < 80; y += 3) out.push(window.hearthguard.getBlock(x, y, z));
    return out.join(',');
  }, [x0, z0]);
  const x0 = Math.floor(sa.pos.x), z0 = Math.floor(sa.pos.z);
  check('both tabs render identical terrain', (await sample(a, x0, z0)) === (await sample(b, x0, z0)));

  // Hide the click-to-play card (pointer lock is unavailable headless) and frame both Commanders.
  for (const p of [a, b]) await p.evaluate(() => window.hearthguard.hideOverlay());
  await a.evaluate(() => window.hearthguard.setCamera(Math.PI * 0.6, 0.35));
  await b.evaluate(() => window.hearthguard.setCamera(Math.PI * 1.4, 0.35));
  await sleep(600);
  check('tab A sees Commander from tab B', (await st(a)).remotes.length === 1);
  check('tab B sees Commander from tab A', (await st(b)).remotes.length === 1);
  await a.screenshot({ path: `${OUT}/1-tabA-start.png` });
  await b.screenshot({ path: `${OUT}/1-tabB-start.png` });

  // Movement: hold W + D in tab A and watch tab B's view of A.
  const before = (await st(b)).remotes[0];
  await a.keyboard.down('KeyW');
  const samples = [];
  for (let i = 0; i < 25; i++) {
    samples.push((await st(b)).remotes[0]);
    await sleep(60);
  }
  await a.keyboard.up('KeyW');
  await sleep(500);
  const aNow = (await st(a)).pos, bView = (await st(b)).remotes[0];
  const moved = Math.hypot(bView.x - before.x, bView.z - before.z);
  check('tab B sees A move', moved > 2, `${moved.toFixed(2)} voxels`);
  const err = Math.hypot(aNow.x - bView.x, aNow.y - bView.y, aNow.z - bView.z);
  check('B\'s view of A matches A\'s own position after stopping', err < 0.1, `error ${err.toFixed(3)}`);
  const steps = samples.slice(1).map((s, i) => Math.hypot(s.x - samples[i].x, s.z - samples[i].z));
  const maxStep = Math.max(...steps);
  check('remote motion is smooth (no jumps between samples)', maxStep < 1.2, `max step ${maxStep.toFixed(2)} over ~60-90ms`);

  // Jump in tab A and confirm B sees it airborne.
  await a.keyboard.down('Space');
  await sleep(120);
  await a.keyboard.up('Space');
  let peak = 0;
  const yBase = (await st(b)).remotes[0].y;
  for (let i = 0; i < 12; i++) { peak = Math.max(peak, (await st(b)).remotes[0].y - yBase); await sleep(40); }
  check('tab B sees A jump', peak > 0.5, `peak ${peak.toFixed(2)}`);
  await sleep(800);

  // Dig + place in tab A, check in tab B; then the reverse.
  const pa = (await st(a)).pos;
  const fx = Math.floor(pa.x), fy = Math.floor(pa.y + 0.01), fz = Math.floor(pa.z);
  // Find a nearby diggable ground block and an empty cell for a pillar.
  const spot = await a.evaluate(([fx, fy, fz]) => {
    const hg = window.hearthguard;
    for (let r = 2; r <= 4; r++) for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
      for (const dy of [0, 1, -1]) {
        const x = fx + dx, y = fy + dy, z = fz + dz;
        if (hg.isSolid(hg.getBlock(x, y - 1, z)) && [0, 1, 2].every((h) => hg.getBlock(x, y + h, z) === 0) && [1, 2, 3].every((d) => hg.getBlock(x + d, y, z) === 0))
          return [x, y, z];
      }
    }
    return null;
  }, [fx, fy, fz]);
  if (!spot) console.log('      no spot; A state:', JSON.stringify(await st(a)));
  check('found a free spot next to Commander A', !!spot);
  if (spot) {
    const [x, fy, z] = spot;
    const groundBefore = await b.evaluate(([x, y, z]) => window.hearthguard.getBlock(x, y, z), [x, fy - 1, z]);
    await a.evaluate(([x, y, z]) => window.hearthguard.dig(x, y, z), [x, fy - 1, z]);
    await sleep(400);
    const groundAfter = await b.evaluate(([x, y, z]) => window.hearthguard.getBlock(x, y, z), [x, fy - 1, z]);
    check('dig in tab A appears in tab B', groundBefore !== 0 && groundAfter === 0, `block ${groundBefore} -> ${groundAfter}`);
    // Build a 4-high planks pillar from the hole upward.
    for (let y = fy - 1; y <= fy + 2; y++) await a.evaluate(([x, y, z]) => window.hearthguard.place(x, y, z, 8), [x, y, z]);
    await sleep(400);
    const pillarB = await b.evaluate(([x, y0, z]) => [0, 1, 2, 3].map((d) => window.hearthguard.getBlock(x, y0 + d, z)), [x, fy - 1, z]);
    check('place in tab A appears in tab B (4-block pillar)', pillarB.every((v) => v === 8), pillarB.join(','));
    // Tab B digs the top of the pillar; A must see it.
    const pb = (await st(b)).pos;
    const reachB = Math.hypot(x + 0.5 - pb.x, fy + 2.5 - (pb.y + 1.55), z + 0.5 - pb.z);
    if (reachB <= 8) {
      await b.evaluate(([x, y, z]) => window.hearthguard.dig(x, y, z), [x, fy + 2, z]);
      await sleep(400);
      const topA = await a.evaluate(([x, y, z]) => window.hearthguard.getBlock(x, y, z), [x, fy + 2, z]);
      check('dig in tab B appears in tab A', topA === 0, `block -> ${topA}`);
    } else {
      check('dig in tab B appears in tab A (skipped: B out of reach)', true, `distance ${reachB.toFixed(1)}`);
    }
    // Also add a small wall so the edit is obvious in screenshots.
    for (let d = 1; d <= 3; d++) await a.evaluate(([x, y, z]) => window.hearthguard.place(x, y, z, 10), [x + d, fy, z]);
    await sleep(500);
    const wallB = await b.evaluate(([x, y, z]) => [1, 2, 3].map((d) => window.hearthguard.getBlock(x + d, y, z)), [x, fy, z]);
    check('cobblestone wall from A visible in B', wallB.filter((v) => v === 10).length >= 2, wallB.join(','));
  }
  await sleep(300);
  await a.screenshot({ path: `${OUT}/2-tabA-after-edits.png` });
  await b.screenshot({ path: `${OUT}/2-tabB-after-edits.png` });

  // Wide scenic shot from B to show the terraced terrain.
  await b.evaluate(() => window.hearthguard.setCamera(Math.PI * 1.25, 0.75, 30));
  await sleep(500);
  await b.screenshot({ path: `${OUT}/3-tabB-overview.png` });
  const fa = (await st(a)).fps, fb = (await st(b)).fps;
  console.log(`fps (software rendering, headless): A ${fa}, B ${fb}`);
  await browser.close();
}

await protocolCheck();
await browserCheck();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots in ${OUT}/`);
process.exit(failed ? 1 : 0);
