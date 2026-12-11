import * as THREE from 'three';
import {
  BEAM_RANGE, BLOCKS, BLOCK_COST, Block, HARVEST_YIELD, RECIPES, type CraftOrder, type RecipeId, PLACEABLE, PLAYER_EYE, REACH, TICK_MS, commanderOverlapsCell, isDiggable, isReplaceable,
  isSolid, raycastVoxels, sanitizeRoom, type PlayerInfo, type ServerMessage, type Stockpile, type VoxelHit,
  CHASSIS_INFO, CHASSIS_LIST, CLEAVE, COMMANDER_STATS, CommanderState, Job, REVIVE, type ChassisId,
  CHASSIS_SWAP_RANGE, JOB_NAMES, MINE_YIELD, RESOURCE_LIST, STATION_NAME, WARHORN, commanderMaxHp, isGate, stationOf,
  type StationKind,
} from '@hearthguard/shared';
import { DayNight } from './daynight';
import { Sky } from './sky';
import { TownProps } from './props';
import { Sfx } from './audio';
import { Particles } from './particles';
import { ScreenLayer } from './screenLayer';
import { BeamRenderer } from './beam';
import { BlueprintView } from './blueprintView';
import { BuildController } from './build';
import { TownView } from './townView';
import { VillagerRenderer } from './villagers';
import { animateCommander, createCommanderMesh, setChassis, type CommanderMesh } from './commander';
import { Connection } from './net';
import { FollowCamera, LocalCommander, commanderChunkReady, type InputState } from './player';
import { RemoteCommanders } from './remote';
import { ClientWorld } from './world';

// ---------- room from URL (?room=xyz); generate one if absent so the URL is shareable ----------
const params = new URLSearchParams(location.search);
let room = sanitizeRoom(params.get('room'));
if (!room) {
  room = Math.random().toString(36).slice(2, 8);
  params.set('room', room);
  history.replaceState(null, '', `${location.pathname}?${params}`);
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
$('room-name').textContent = room;

// ---------- renderer / scene ----------
const SKY = 0xeee4c6;
const canvas = $<HTMLCanvasElement>('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: params.has('debug') });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;
// Filmic tone mapping rolls off highlights (hearth fire, runes, sunlit sand) instead of clipping them flat.
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 55, 100);
const camera = new THREE.PerspectiveCamera(44, innerWidth / innerHeight, 0.1, 400);

// Warm late-afternoon sun + sky/ground hemisphere fill.
const hemi = new THREE.HemisphereLight(0xcfe4ff, 0xa88660, 1.6);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xffe1b0, 2.3);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
const sc = sun.shadow.camera;
sc.left = sc.bottom = -45;
sc.right = sc.top = 45;
sc.near = 1;
sc.far = 200;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.03;
// Shadows stay readable but never go black: cozy, sun-dappled rather than harsh.
sun.shadow.intensity = 0.72;
scene.add(sun, sun.target);
const SUN_OFFSET = new THREE.Vector3(-34, 62, -46);

const sky = new Sky();
scene.add(sky.group);
const world = new ClientWorld();
scene.add(world.group);
const blueprints = new BlueprintView(world);
scene.add(blueprints.group);
const beams = new BeamRenderer();
scene.add(beams.group);
const villagers = new VillagerRenderer();
scene.add(villagers.group);
const townView = new TownView();
scene.add(townView.group);
const props = new TownProps(world.getBlock);
scene.add(props.group);
const dayNight = new DayNight();
const sfx = new Sfx();
const particles = new Particles();
scene.add(particles.group);
/** Arrow tracers from Archers. */
const arrows: Array<{ line: THREE.Line; born: number }> = [];
const arrowMat = new THREE.LineBasicMaterial({ color: 0xfff0c0 });
function arrow(from: [number, number, number], to: [number, number, number]): void {
  const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(...from), new THREE.Vector3(...to)]);
  const line = new THREE.Line(geo, arrowMat);
  scene.add(line);
  arrows.push({ line, born: performance.now() });
}
let townTier = 0;
const selfMaxHp = () => commanderMaxHp((selfInfo?.chassis ?? 'vanguard') as ChassisId, townTier);
const layer = new ScreenLayer(camera);
// Cleave shockwave rings.
const shockwaves: Array<{ mesh: THREE.Mesh; born: number }> = [];
const shockGeo = new THREE.RingGeometry(0.85, 1, 40).rotateX(-Math.PI / 2);
function shockwave(x: number, y: number, z: number): void {
  const mesh = new THREE.Mesh(shockGeo, new THREE.MeshBasicMaterial({ color: 0x9ff2ff, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
  mesh.position.set(x, y + 0.15, z);
  scene.add(mesh);
  shockwaves.push({ mesh, born: performance.now() });
}
// Rally flag shown where Footmen were ordered to hold.
let rallyPoint: [number, number, number] | null = null;
let orders: CraftOrder[] = [];
/** Which blueprint each Commander (by player id) is channelling its build-beam on. */
const beamTargets = new Map<number, number>();

// ---------- local Commander ----------
let selfId = -1;
let selfInfo: PlayerInfo | null = null;
const me = new LocalCommander();
let meMesh: CommanderMesh | null = null;
let spawned = false;
const remotes = new RemoteCommanders(() => selfId);
scene.add(remotes.group);
const followCam = new FollowCamera(camera);

// Block highlight
const highlight = new THREE.LineSegments(
  new THREE.EdgesGeometry(new THREE.BoxGeometry(1.004, 1.004, 1.004)),
  new THREE.LineBasicMaterial({ color: 0xfff2c8, transparent: true, opacity: 0.9 }),
);
highlight.visible = false;
scene.add(highlight);

// ---------- HUD ----------
const statusEl = $('status');
const overlayStatus = $('overlay-status');
const setStatus = (s: string) => { statusEl.textContent = s; overlayStatus.textContent = s; };
const playersEl = $('hud-players');
const renderPlayers = () => {
  const all = [...(selfInfo ? [{ ...selfInfo, name: `${selfInfo.name} (you)` }] : []), ...remotes.list()];
  playersEl.innerHTML = `<div class="dim">Commanders ${all.length}/4</div>` + all
    .map((p) => `<div class="player-row"><span class="dot" style="background:#${p.color.toString(16).padStart(6, '0')}"></span>${escapeHtml(p.name)}</div>`)
    .join('') + `<div id="hud-villagers"><div class="dim">Villagers ${villagers.count}</div><div>${villagers.summary()}</div></div>`;
};
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
$('copy-link').onclick = () => {
  void navigator.clipboard?.writeText(location.href);
  $('copy-link').textContent = 'Copied!';
  setTimeout(() => ($('copy-link').textContent = 'Copy invite link'), 1500);
};

let selected = 0;
const hotbar = $('hotbar');
hotbar.innerHTML = PLACEABLE.map((b, i) => {
  const c = `#${BLOCKS[b]!.top.toString(16).padStart(6, '0')}`;
  return `<div class="slot" data-i="${i}" title="${BLOCKS[b]!.name}"><span class="key">${i + 1}</span><div class="swatch" style="background:${c}"></div>${BLOCKS[b]!.name.split(' ')[0]}</div>`;
}).join('');
const selectSlot = (i: number) => {
  selected = (i + PLACEABLE.length) % PLACEABLE.length;
  hotbar.querySelectorAll('.slot').forEach((el, j) => el.classList.toggle('active', j === selected));
};
selectSlot(0);

const toastsEl = $('toasts');
const toastTimers = new WeakMap<HTMLElement, number>();
function toast(msg: string, kind: 'info' | 'warn' = 'info'): void {
  // Repeat of the newest message: refresh it instead of stacking duplicates.
  const lastEl = toastsEl.lastElementChild as HTMLElement | null;
  const el = lastEl && lastEl.textContent === msg ? lastEl : document.createElement('div');
  if (el !== lastEl) {
    el.className = `toast ${kind}`;
    el.textContent = msg;
    toastsEl.appendChild(el);
    while (toastsEl.children.length > 3) toastsEl.firstChild!.remove();
  }
  el.style.opacity = '1';
  clearTimeout(toastTimers.get(el));
  toastTimers.set(el, window.setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 400); }, 2600));
}
const stockpile: Stockpile = { wood: 0, stone: 0, iron: 0, mana: 0 };
const renderStockpile = (s: Stockpile) => {
  Object.assign(stockpile, s);
  townView.setStockpile(s);
  $('res-wood').textContent = String(s.wood);
  $('res-stone').textContent = String(s.stone);
  $('res-iron').textContent = String(s.iron);
  $('res-mana').textContent = String(s.mana);
};
const flashResource = (r: string) => {
  const el = $(`res-${r}`).parentElement!;
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 900);
};

// ---------- networking ----------
const net = new Connection(room, params.get('name'), {
  onMessage: (msg: ServerMessage) => {
    switch (msg.t) {
      case 'welcome':
        selfId = msg.id;
        selfInfo = { id: msg.id, name: msg.name, color: msg.color, chassis: msg.players.find((p) => p.id === msg.id)?.chassis ?? 'vanguard' };
        renderCombatHud();
        me.pos.set(...msg.spawn);
        meMesh = createCommanderMesh(msg.color);
        setChassis(meMesh, selfInfo.chassis);
        townTier = msg.town.chassisTier ?? 0;
        scene.add(meMesh.root);
        for (const p of msg.players) remotes.add(p);
        renderPlayers();
        for (const v of msg.villagers) villagers.add(v);
        { townView.setTown(msg.town); props.setTown(msg.town); }
        renderStockpile(msg.stockpile);
        for (const bp of msg.blueprints) blueprints.add(bp);
        townView.setItems(msg.items, []);
        townView.setMarks(msg.harvestMarks, []);
        orders = msg.orders;
        renderPlayers();
        setStatus(`Connected as ${msg.name} · loading terrain…`);
        break;
      case 'playerJoined':
        remotes.add(msg.player);
        renderPlayers();
        break;
      case 'playerLeft':
        remotes.remove(msg.id);
        beamTargets.delete(msg.id);
        beams.remove(msg.id);
        renderPlayers();
        break;
      case 'block': {
        const before = world.getBlock(msg.x, msg.y, msg.z);
        world.setBlock(msg.x, msg.y, msg.z, msg.b);
        blueprints.onBlockChanged(msg.x, msg.y, msg.z);
        blockFx(msg.x, msg.y, msg.z, before, msg.b, msg.by);
        break;
      }
      case 'stockpile':
        renderStockpile(msg.stockpile);
        break;
      case 'blueprintPlaced':
        blueprints.add(msg.blueprint);
        if (msg.blueprint.ownerId === selfId) toast(`Blueprint "${msg.blueprint.template.name}" placed. Channel your build-beam (E) to construct it.`);
        break;
      case 'blueprintCompleted': {
        const bp = blueprints.get(msg.id);
        blueprints.remove(msg.id);
        if (bp) {
          toast(`"${bp.template.name}" is complete! Scaffolding cleared.`);
          const d = bp.template.dimensions, o = bp.origin;
          particles.sparkles(o[0] + d.width / 2, o[1] + d.height, o[2] + d.depth / 2, 60, 0xffd45a, Math.max(d.width, d.depth) / 2);
          sfx.play('complete', { x: o[0], y: o[1], z: o[2] });
        }
        break;
      }
      case 'blueprintCancelled':
        blueprints.remove(msg.id);
        break;
      case 'beam':
        if (msg.id === null) beamTargets.delete(msg.by);
        else beamTargets.set(msg.by, msg.id);
        if (msg.by === selfId && msg.id === null) localBeam = null;
        break;
      case 'villagerSpawned':
        villagers.add(msg.villager);
        toast(`A new settler, ${msg.villager.name}, has arrived at the Hearth.`);
        renderPlayers();
        break;
      case 'villagerPromoted': {
        villagers.promote(msg.id, msg.job);
        const PROMO: Record<number, string> = {
          [Job.CARPENTER]: "picked up a Carpenter's Saw and is now a Carpenter!", [Job.FOOTMAN]: 'took up a Footman Sword and now guards the town!',
          [Job.MASON]: "took up a Mason's Chisel: the town can now build gates, reinforced stone and a Mason's Workbench!",
          [Job.RUNESMITH]: "took up a Runesmith's Hammer: the town can now build a Rune Forge!",
          [Job.KNIGHT]: 'donned Knight Plate!', [Job.ARCHER]: 'strung an Archer Bow!',
        };
        toast(`${msg.name} ${PROMO[msg.job] ?? `is now a ${JOB_NAMES[msg.job]}`}`);
        const u = villagers.units().find((x) => x.id === msg.id);
        if (u) { particles.sparkles(u.pos.x, u.pos.y + 0.5, u.pos.z, 36); sfx.play('fanfare', u.pos); }
        renderPlayers();
        break;
      }
      case 'villagerDied':
        villagers.remove(msg.id);
        toast(`${msg.name} was slain by raiders.`, 'warn');
        renderPlayers();
        break;
      case 'clock': {
        const wasNight = dayNight.night;
        dayNight.sync(msg.time, msg.dayLength, msg.day);
        if (!wasNight && msg.night && clockSynced) banner('Night falls…');
        if (wasNight && !msg.night && clockSynced) banner(`Dawn of day ${msg.day}`);
        clockSynced = true;
        break;
      }
      case 'bell':
        bellAlert = msg.alert;
        sfx.play('bell');
        $('bell-btn').classList.toggle('alert', msg.alert);
        $('bell-btn').innerHTML = msg.alert ? '🔔 Bell ringing · <span class="dim">G to stand down</span>' : '🔔 Ring Town Bell <span class="dim">G</span>';
        toast(msg.alert ? `${msg.by} rang the Town Bell! Villagers are sheltering at the Hearth.` : `${msg.by}: all clear, back to work.`, msg.alert ? 'warn' : 'info');
        break;
      case 'raid':
        banner(`Goblin raid! ${msg.count} raiders approach`, true);
        toast(bellAlert ? 'Raiders sighted! Defend the Hearth.' : 'Raiders sighted! Ring the Town Bell (G) to shelter your villagers.', 'warn');
        break;
      case 'raidOver':
        banner(msg.fled > 0 ? `Dawn: ${msg.fled} goblins fled` : `Raid repelled! ${msg.defeated} goblins defeated`);
        if (bellAlert) toast('The raid is over. Ring the bell again (G) to send everyone back to work.');
        break;
      case 'hits':
        for (const h of msg.hits) {
          const at = { x: h.x, y: h.y, z: h.z };
          if (h.amount === 0) {
            if (h.kind === 'c') { shockwave(h.x, h.y, h.z); sfx.play('bash', at); }
            else layer.float('Plunder!', 'info', h.x, h.y, h.z, 1100);
            continue;
          }
          if (h.from) { arrow(h.from, [h.x, h.y - 0.4, h.z]); sfx.play('arrow', at); }
          if (h.kind === 'g') {
            particles.debris(h.x - 0.5, h.y - 1, h.z - 0.5, 0x6b4a2c, h.killed ? 30 : 6);
            sfx.play(h.killed ? 'gateSlam' : 'thudWood', at);
            layer.float(String(h.amount), 'info', h.x, h.y, h.z);
            continue;
          }
          particles.hit(h.x, h.y - 0.4, h.z, h.kind === 'r' ? 0x9fe060 : 0xff5a3a);
          sfx.play(h.kind === 'c' && h.id === selfId ? 'hurt' : h.kind === 'r' ? 'clang' : 'hit', at, h.kind === 'r' ? 0.8 : 1);
          if (h.killed && h.kind === 'r') sfx.play('goblin', at);
          layer.float(h.killed && h.kind === 'r' ? `${h.amount} ✖` : String(h.amount), h.kind, h.x, h.y, h.z);
          if (h.kind === 'c' && h.id === selfId) hurtFlash = 1;
        }
        break;
      case 'downed':
        if (msg.id === selfId) { selfDowned = true; banner('Your chassis is down!', true); }
        else toast(`${msg.name} is down! Hold E beside them, or reforge them at the Hearth (${REVIVE.hearthStoneCost} stone).`, 'warn');
        break;
      case 'revived':
        particles.sparkles(msg.x, msg.y + 0.3, msg.z, 40, 0x7ff6ff);
        sfx.play('revive', msg);
        if (msg.id === selfId) {
          selfDowned = false;
          selfHp = selfMaxHp() * REVIVE.reviveHpFraction;
          toast(msg.hearth ? `Reforged at the Town Hearth by ${msg.by}.` : `${msg.by} brought you back online!`);
        } else toast(`${msg.name} is back in the fight (revived by ${msg.by}).`);
        break;
      case 'chassis':
        if (msg.id === selfId && selfInfo) {
          selfInfo.chassis = msg.chassis;
          if (meMesh) setChassis(meMesh, msg.chassis);
          particles.sparkles(me.pos.x, me.pos.y + 0.5, me.pos.z, 30, CHASSIS_INFO[msg.chassis].rune);
          renderCombatHud(); toast(`Chassis: ${CHASSIS_INFO[msg.chassis].name}. ${CHASSIS_INFO[msg.chassis].blurb}`); }
        else remotes.setChassis(msg.id, msg.chassis);
        break;
      case 'rally':
        if (msg.point) rallyPoint = msg.point;
        if (msg.by === selfId) {
          if (msg.point) toast(`${msg.following.length} Footm${msg.following.length === 1 ? 'an is' : 'en are'} moving to hold that point.`);
          else if (msg.following.length) { rallyPoint = null; toast(`${msg.following.length} Footm${msg.following.length === 1 ? 'an is' : 'en are'} following you. Press F again to release them.`); }
          else toast('Footmen released to patrol the town.');
        }
        break;
      case 'cooldown':
        if (msg.ability === 'warhorn') hornReadyAt = performance.now() + msg.readyIn;
        else cleaveReadyAt = performance.now() + msg.readyIn;
        break;
      case 'warhorn': {
        sfx.play('horn', msg);
        shockwave(msg.x, msg.y, msg.z);
        for (const id of msg.ids) { const u = villagers.units().find((x) => x.id === id); if (u) particles.sparkles(u.pos.x, u.pos.y + 1, u.pos.z, 10, 0xff9a40, 0.4); }
        if (msg.by === selfId) toast(msg.ids.length ? `Warhorn! ${msg.ids.length} soldier${msg.ids.length > 1 ? 's' : ''} fight harder for ${WARHORN.seconds}s.` : 'Warhorn sounded, but no soldiers were near.');
        break;
      }
      case 'saved':
        toast(msg.message, msg.ok ? 'info' : 'warn');
        break;
      case 'reload':
        toast(msg.message, 'warn');
        setTimeout(() => location.reload(), 900);
        break;
      case 'items':
        townView.setItems(msg.added, msg.removed);
        break;
      case 'harvestMarks':
        townView.setMarks(msg.added, msg.removed);
        break;
      case 'orders':
        orders = msg.orders;
        renderCraftPanel();
        break;
      case 'town':
        if ((msg.town.chassisTier ?? 0) > townTier) { particles.sparkles(me.pos.x, me.pos.y + 0.5, me.pos.z, 40, 0x7ff6ff); sfx.play('fanfare'); }
        townTier = msg.town.chassisTier ?? 0;
        { townView.setTown(msg.town); props.setTown(msg.town); }
        break;
      case 'notice':
        toast(msg.message, 'warn');
        if (msg.resource) flashResource(msg.resource);
        break;
      case 'correct':
        me.pos.set(msg.x, msg.y, msg.z);
        me.vel.set(0, 0, 0);
        break;
      case 'error':
        setStatus(msg.message);
        break;
    }
  },
  onChunk: (cx, cy, cz, data) => world.addChunk(cx, cy, cz, data),
  onChunkUnload: (cx, cy, cz) => world.removeChunk(cx, cy, cz),
  onEntities: (tick, entities) => {
    remotes.ingest(tick, entities);
    const mine = entities.find((e) => e.id === selfId);
    if (mine) {
      selfHp = mine.hp * selfMaxHp();
      selfDowned = mine.state === CommanderState.Downed;
    }
  },
  onVillagers: (tick, list) => villagers.ingest(tick, list),
  onClose: (reason) => {
    overlayDismissed = false;
    setStatus(`${reason}. Refresh to reconnect.`);
    $('overlay').classList.remove('hidden');
  },
});

// ---------- combat & defence HUD ----------
let selfHp: number = 140;
let hornReadyAt = 0;
let selfDowned = false;
let downedSince = 0;
let bellAlert = false;
let clockSynced = false;
let cleaveReadyAt = 0;
let nextStrikeAt = 0;
let hurtFlash = 0;
let reviving: { started: number; label: string } | null = null;
const bannerEl = $('banner');
let bannerTimer = 0;
function banner(text: string, danger = false): void {
  bannerEl.textContent = text;
  bannerEl.classList.toggle('danger', danger);
  bannerEl.classList.remove('hidden');
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(() => bannerEl.classList.add('hidden'), 3200);
}
function renderCombatHud(): void {
  const c = selfInfo?.chassis ?? 'vanguard';
  $('chassis-badge').textContent = CHASSIS_INFO[c].badge;
  $('chassis-name').textContent = `${CHASSIS_INFO[c].name}${townTier ? ` · tier ${townTier}` : ''} · V at the Hearth to swap`;
  $('chassis-name').title = CHASSIS_INFO[c].blurb;
  $('ab-cleave').classList.toggle('off', c !== 'vanguard');
  $('ab-horn').classList.toggle('off', c !== 'vanguard');
  $('chassis-badge').style.background = `#${CHASSIS_INFO[c].rune.toString(16).padStart(6, '0')}`;
}
/** The chassis bay: the Town Hearth or a Rune Forge, within reach. */
function atChassisBay(): boolean {
  const t = townView.town;
  if (!t) return false;
  const bays = [t.hearth, ...(t.stations ?? []).filter((s) => s.kind === 'forge').map((s) => s.at)];
  return bays.some((b) => Math.hypot(b[0] + 0.5 - me.pos.x, b[2] + 0.5 - me.pos.z) <= CHASSIS_SWAP_RANGE);
}
function warhorn(): void {
  if (selfDowned) return;
  if (selfInfo?.chassis !== 'vanguard') { toast('The Warhorn needs the Vanguard-Rig chassis.', 'warn'); return; }
  if (performance.now() < hornReadyAt) return;
  net.send({ t: 'warhorn' });
}
function cycleChassis(): void {
  if (!atChassisBay()) { toast('Swap chassis at the Town Hearth or a Rune Forge (V).', 'warn'); return; }
  const c = selfInfo?.chassis ?? 'vanguard';
  const next = CHASSIS_LIST[(CHASSIS_LIST.indexOf(c) + 1) % CHASSIS_LIST.length]! as ChassisId;
  net.send({ t: 'chassis', chassis: next });
}
$('bell-btn').onclick = () => net.send({ t: 'bell' });

/** Nearest raider within striking distance of the local Commander (preferring the one in front). */
function strikeTarget(maxDist = COMMANDER_STATS.range + 0.6): number | undefined {
  let best: number | undefined, bs = Infinity;
  const fx = Math.sin(me.yaw), fz = Math.cos(me.yaw);
  for (const u of villagers.units()) {
    if (u.job !== Job.RAIDER) continue;
    const dx = u.pos.x - me.pos.x, dz = u.pos.z - me.pos.z, d = Math.hypot(dx, dz);
    if (d > maxDist || Math.abs(u.pos.y - me.pos.y) > 2.2) continue;
    const score = d - (d > 0.5 ? (dx * fx + dz * fz) / d : 1) * 1.5;
    if (score < bs) { bs = score; best = u.id; }
  }
  return best;
}
function strike(): void {
  if (selfDowned || performance.now() < nextStrikeAt) return;
  nextStrikeAt = performance.now() + COMMANDER_STATS.cooldown * 1000;
  const target = strikeTarget();
  // Face the goblin you're hitting so the swing reads correctly.
  if (target !== undefined) {
    const u = villagers.units().find((u) => u.id === target);
    if (u) me.yaw = Math.atan2(u.pos.x - me.pos.x, u.pos.z - me.pos.z);
  }
  if (meMesh) meMesh.attackT = 0.35;
  net.send({ t: 'attack', ...(target !== undefined ? { target } : {}) });
}
function cleave(): void {
  if (selfDowned) return;
  if (selfInfo?.chassis !== 'vanguard') { toast('Cleave and Taunt need the Vanguard-Rig chassis (V to switch).', 'warn'); return; }
  if (performance.now() < cleaveReadyAt) return;
  if (meMesh) meMesh.attackT = 0.35;
  net.send({ t: 'cleave' });
}
/** What holding E would do right now: revive a downed ally beside you, or reforge one at the Hearth. */
function reviveContext(): { label: string } | null {
  if (selfDowned) return null;
  const downed = remotes.views().filter((r) => r.downed);
  if (downed.length === 0) return null;
  const near = downed.find((d) => Math.hypot(d.x - me.pos.x, d.z - me.pos.z) <= REVIVE.fieldRange && Math.abs(d.y - me.pos.y) < 2.5);
  if (near) return { label: `Reviving ${near.name}…` };
  const h = townView.town?.hearth;
  if (h && Math.hypot(h[0] + 0.5 - me.pos.x, h[2] + 0.5 - me.pos.z) <= REVIVE.hearthRange) {
    return { label: `Reforging ${downed[0]!.name} at the Hearth (${REVIVE.hearthStoneCost} stone)…` };
  }
  return null;
}

/** Particles and sound for a confirmed block change near us. */
function blockFx(x: number, y: number, z: number, before: number, after: number, by: number): void {
  const at = { x: x + 0.5, y: y + 0.5, z: z + 0.5 };
  if (Math.hypot(at.x - me.pos.x, at.z - me.pos.z) > 48) return;
  const info = BLOCKS[after === Block.AIR ? before : after];
  if (!info) return;
  if (after === Block.AIR && before !== Block.AIR) {
    if (by === selfId) return; // our own digs already played locally
    particles.debris(x, y, z, info.side, before === Block.LEAVES ? 4 : 12);
    sfx.play(before === Block.LOG ? 'chop' : before === Block.LEAVES ? 'whoosh' : isDiggable(before) && MINE_YIELD[before] !== undefined ? 'pick' : 'break', at, before === Block.LEAVES ? 0.3 : 1);
  } else if (isGate(after) && isGate(before)) {
    sfx.play('gateSlam', at, 0.6);
  } else if (after !== Block.AIR && after !== Block.WATER && by !== selfId) {
    particles.puff(x, y, z, info.top);
    sfx.play(after === Block.PLANKS || after === Block.LOG ? 'thudWood' : 'thudStone', at, by === 0 ? 0.5 : 0.8);
  }
}

// ---------- build mode ----------
const build = new BuildController(scene, blueprints, (m) => net.send(m), toast, () => selfInfo?.name ?? 'Commander');
build.onSaveTarget = () => (bpTarget !== null ? blueprints.get(bpTarget)?.template ?? null : null);
const modeLabel = $('mode-label');
let harvestMode = false;
/** M: mine designation (harvestMode + mine). */
let mineMode = false;
const renderMode = () => {
  modeLabel.textContent = mineMode ? 'Mine · drag a box into a hill (RMB unmarks)' : harvestMode ? 'Harvest · click a tree, drag over rock (RMB unmarks)'
    : !build.active ? 'Explore · B build · H harvest · M mine' : build.custom ? 'Build · Custom Plan' : 'Build · Blueprints';
  hotbar.style.display = build.active || harvestMode ? 'none' : 'flex';
};

// ---------- harvest designation (H) ----------
let harvestDrag: { start: THREE.Vector3; mark: boolean } | null = null;
const harvestBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)), new THREE.LineBasicMaterial({ color: 0xffb060 }));
harvestBox.visible = false;
scene.add(harvestBox);
function sendHarvest(a: THREE.Vector3, b: THREE.Vector3, mark: boolean, mine = mineMode): void {
  net.send({ t: 'harvest', min: [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.min(a.z, b.z)], max: [Math.max(a.x, b.x), Math.max(a.y, b.y), Math.max(a.z, b.z)], mark, mine });
}

// ---------- workbench crafting panel (F) ----------
let openBench: [number, number, number] | null = null;
let openKind: StationKind = 'workbench';
const craftPanel = $('craft-panel');
const ALL_RECIPES = Object.keys(RECIPES) as RecipeId[];
let RECIPE_IDS = ALL_RECIPES.filter((r) => RECIPES[r].station === 'workbench');
const RES_LABEL: Record<string, string> = { wood: 'Wood', stone: 'Stone', iron: 'Iron', mana: 'Mana' };
function openStation(at: [number, number, number]): void {
  const kind = stationOf(world.getBlock(...at)) ?? 'workbench';
  openBench = at;
  openKind = kind;
  RECIPE_IDS = ALL_RECIPES.filter((r) => RECIPES[r].station === kind);
  renderCraftPanel();
}
function queueRecipe(r: RecipeId): void {
  if (openBench) net.send({ t: 'craft', recipe: r, bench: openBench });
}
function renderCraftPanel(): void {
  craftPanel.classList.toggle('hidden', !openBench);
  if (!openBench) return;
  $('craft-title').textContent = STATION_NAME[openKind];
  $('craft-note').textContent = openKind === 'workbench' ? 'Orders are fulfilled by Carpenters (Workers can make the first saw).'
    : openKind === 'mason' ? "Orders are fulfilled by Masons." : 'Orders are fulfilled by Runesmiths. Gear goes to idle Footmen.';
  $('craft-recipes').innerHTML = RECIPE_IDS.map((id, i) => {
    const r = RECIPES[id];
    const cost = RESOURCE_LIST.filter((k) => r.cost[k]).map((k) => `${r.cost[k]} ${RES_LABEL[k]}`).join(' + ');
    return `<div class="recipe"><span><span class="dim">${i + 1}</span> ${escapeHtml(r.name)}<br><span class="cost">${cost}${r.blurb ? ` · ${escapeHtml(r.blurb)}` : ''}</span></span><button data-recipe="${id}">Queue</button></div>`;
  }).join('');
  const key = openBench.join(',');
  const mine = orders.filter((o) => o.bench.join(',') === key);
  $('craft-queue').innerHTML = mine.length === 0 ? '<div class="dim">No orders.</div>' : mine.map((o) =>
    `<div class="order ${o.status}"><span>${escapeHtml(RECIPES[o.recipe].name)}</span><span>${o.status === 'crafting' ? 'crafting…' : `<button data-cancel="${o.id}">✕</button>`}</span></div>`).join('');
}
craftPanel.addEventListener('click', (e) => {
  const el = e.target as HTMLElement;
  if (el.dataset.recipe) queueRecipe(el.dataset.recipe as RecipeId);
  if (el.dataset.cancel) net.send({ t: 'cancelOrder', id: Number(el.dataset.cancel) });
});
const hintEl = $('hint');
renderMode();

/** Blueprint this client is channelling its build-beam on (sent to the server on change). */
let localBeam: number | null = null;
function setLocalBeam(id: number | null): void {
  if (id === localBeam) return;
  localBeam = id;
  net.send({ t: 'beam', id });
}
/** Start the beam on the targeted blueprint, or the nearest one in range. */
function beamOnTargetOrNearest(): boolean {
  const id = bpTarget ?? blueprints.nearest(eye(), BEAM_RANGE);
  if (id === null) { toast('No blueprint within build-beam range.', 'warn'); return false; }
  setLocalBeam(id);
  return true;
}

// ---------- input ----------
const keys = new Set<string>();
const typing = (e: Event) => e.target instanceof HTMLInputElement;
addEventListener('keydown', (e) => {
  if (typing(e)) return;
  keys.add(e.code);
  if (e.code.startsWith('Digit') || e.code === 'Minus' || e.code === 'Equal') {
    const n = e.code === 'Minus' ? 11 : e.code === 'Equal' ? 12 : Number(e.code.slice(5)) || 10;
    if (openBench) { if (n >= 1 && n <= RECIPE_IDS.length) queueRecipe(RECIPE_IDS[n - 1]!); }
    else if (build.custom) { if (n === 1) build.setMaterial('WOOD_PLANK'); if (n === 2) build.setMaterial('COBBLE_STONE'); if (n === 3) build.setMaterial('ROOF_TILE'); }
    else if (build.active) { if (n >= 1) build.select(n - 1); }
    else if (n >= 1 && n <= PLACEABLE.length && !harvestMode) selectSlot(n - 1);
  }
  if (e.repeat) return;
  switch (e.code) {
    case 'KeyB': harvestMode = mineMode = false; build.toggle(); renderMode(); break;
    case 'KeyM':
      mineMode = !mineMode;
      harvestMode = mineMode;
      if (harvestMode && build.active) build.toggle();
      renderMode();
      break;
    case 'KeyH':
      harvestMode = !(harvestMode && !mineMode);
      mineMode = false;
      if (harvestMode && build.active) build.toggle();
      renderMode();
      break;
    case 'KeyF':
      if (openBench) openBench = null;
      else if (target && stationOf(world.getBlock(target.x, target.y, target.z))) openStation([target.x, target.y, target.z]);
      else net.send({ t: 'rally' });
      renderCraftPanel();
      break;
    case 'KeyQ': strike(); break;
    case 'KeyZ': cleave(); break;
    case 'KeyG': net.send({ t: 'bell' }); break;
    case 'KeyV': if (!build.active) cycleChassis(); break;
    case 'KeyT': warhorn(); break;
    case 'Slash': e.preventDefault(); openCommand(); break;
    case 'KeyC': if (build.active) { build.setCustom(!build.custom); renderMode(); } break;
    case 'KeyR': if (build.active && !build.custom) build.rotate(); break;
    case 'Enter': if (build.custom) build.confirmPlan(); break;
    case 'KeyE': {
      const rc = reviveContext();
      if (rc) { reviving = { started: performance.now(), label: rc.label }; net.send({ t: 'revive', active: true }); }
      else beamOnTargetOrNearest();
      break;
    }
    case 'KeyX': if (build.active && bpTarget !== null) net.send({ t: 'cancelBlueprint', id: bpTarget }); break;
  }
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', (e) => {
  keys.delete(e.code);
  if (e.code === 'KeyE') {
    setLocalBeam(null);
    if (reviving) { reviving = null; net.send({ t: 'revive', active: false }); }
  }
});
addEventListener('blur', () => {
  keys.clear();
  setLocalBeam(null);
  if (reviving) { reviving = null; net.send({ t: 'revive', active: false }); }
});
const locked = () => document.pointerLockElement === canvas;
let overlayDismissed = false;
$('play').onclick = () => { sfx.unlock(); void canvas.requestPointerLock(); };
addEventListener('pointerdown', () => sfx.unlock());
addEventListener('keydown', () => sfx.unlock(), { once: true });
canvas.addEventListener('click', (e) => {
  if (followCam.tactical > 0.5) { tacticalClick(e.clientX, e.clientY); return; }
  if (!locked()) void canvas.requestPointerLock();
});
/** Strategic map: clicking the ground sends this Commander's Footmen (or the garrison) to hold that spot. */
function tacticalClick(sx: number, sy: number): void {
  const ndc = new THREE.Vector3((sx / innerWidth) * 2 - 1, -(sy / innerHeight) * 2 + 1, 0.5).unproject(camera);
  const o = camera.position, dir = ndc.sub(o).normalize();
  const hit = raycastVoxels(world.getBlock, o.x, o.y, o.z, dir.x, dir.y, dir.z, 400, (id) => id !== Block.AIR && id !== Block.WATER);
  if (!hit) return;
  net.send({ t: 'rallyPoint', x: hit.x + 0.5, y: hit.y + 1, z: hit.z + 0.5 });
}
let rightDrag = false;
canvas.addEventListener('mousedown', (e) => { if (e.button === 2 && !locked()) rightDrag = true; });
addEventListener('mouseup', (e) => { if (e.button === 2) rightDrag = false; });
// The big card only shows before the first click (and after a disconnect); afterwards Esc just frees the mouse for the menus.
document.addEventListener('pointerlockchange', () => {
  if (locked()) overlayDismissed = true;
  $('overlay').classList.toggle('hidden', overlayDismissed);
});
addEventListener('mousemove', (e) => {
  if (locked()) followCam.rotate(e.movementX, e.movementY);
  else if (rightDrag && followCam.tactical > 0.5) followCam.rotate(e.movementX, 0);
});
// The wheel is the strategic zoom: from over-the-shoulder all the way up to a top-down map and back.
addEventListener('wheel', (e) => {
  if (e.target !== canvas && !(e.target as HTMLElement).closest?.('#screen-layer')) return; // let menus scroll
  const step = e.deltaMode === 1 ? e.deltaY * 0.04 : e.deltaY * 0.0011;
  followCam.zoomBy(Math.max(-0.2, Math.min(0.2, step)));
}, { passive: true });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  if (!locked()) return;
  if (harvestMode) {
    if (harvestTarget) harvestDrag = { start: harvestTarget.clone(), mark: e.button === 0 };
    return;
  }
  if (build.custom) {
    if (e.button === 0 && planAddCell) build.beginDrag(planAddCell, 'add');
    if (e.button === 2 && planRemoveCell) build.beginDrag(planRemoveCell, 'remove');
    return;
  }
  if (e.button === 0) {
    if (bpTarget !== null) setLocalBeam(bpTarget);
    else if (build.active) build.placeAtPreview();
    else if (strikeTarget(COMMANDER_STATS.range + 1.2) !== undefined) strike(); // goblins in reach: swing, don't dig
    else digTarget();
  } else if (e.button === 2 && !build.active) placeTarget();
});
addEventListener('mouseup', (e) => {
  if (harvestDrag) {
    sendHarvest(harvestDrag.start, harvestTarget ?? harvestDrag.start, harvestDrag.mark);
    harvestDrag = null;
    harvestBox.visible = false;
  }
  if (build.dragging) build.endDrag(e.button === 2 ? planRemoveCell : planAddCell);
  if (e.button === 0 && !keys.has('KeyE')) setLocalBeam(null);
});

const readInput = (): InputState => ({
  forward: (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0),
  right: (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0),
  jump: keys.has('Space'),
  sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
});

// ---------- dig / place (client predicts, server confirms or corrects) ----------
let target: VoxelHit | null = null;
/** Blueprint whose unbuilt hologram is under the crosshair. */
let bpTarget: number | null = null;
let planAddCell: THREE.Vector3 | null = null;
let harvestTarget: THREE.Vector3 | null = null;
let planRemoveCell: THREE.Vector3 | null = null;
const BP_MARK = 254;
const PLAN_MARK = 253;
const eye = () => new THREE.Vector3(me.pos.x, me.pos.y + PLAYER_EYE, me.pos.z);
const withinReach = (x: number, y: number, z: number) => eye().distanceTo(new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5)) <= REACH;

function updateTarget(): void {
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const o = camera.position;
  const max = o.distanceTo(eye()) + REACH;
  const hit = raycastVoxels(world.getBlock, o.x, o.y, o.z, dir.x, dir.y, dir.z, max, (id) => id !== Block.AIR && id !== Block.WATER);
  target = hit && withinReach(hit.x, hit.y, hit.z) ? hit : null;

  // Blueprint holograms and (in Custom Plan) plan voxels are also ray targets.
  const getMarked = (x: number, y: number, z: number) => {
    if (build.custom && build.hasPlanCell(x, y, z)) return PLAN_MARK;
    const b = world.getBlock(x, y, z);
    if ((b === Block.AIR || b === Block.WATER) && blueprints.unbuiltOwner(x, y, z) !== undefined) return BP_MARK;
    return b;
  };
  const far = o.distanceTo(eye()) + (build.active ? 40 : REACH + 4);
  const mhit = raycastVoxels(getMarked, o.x, o.y, o.z, dir.x, dir.y, dir.z, far, (id) => id !== Block.AIR && id !== Block.WATER);
  bpTarget = mhit && !build.custom && getMarked(mhit.x, mhit.y, mhit.z) === BP_MARK ? blueprints.unbuiltOwner(mhit.x, mhit.y, mhit.z) ?? null : null;
  if (bpTarget !== null && eye().distanceTo(new THREE.Vector3(mhit!.x + 0.5, mhit!.y + 0.5, mhit!.z + 0.5)) > BEAM_RANGE + 2) bpTarget = null;

  planAddCell = planRemoveCell = null;
  if (build.custom && mhit) {
    planAddCell = new THREE.Vector3(mhit.x + mhit.nx, mhit.y + mhit.ny, mhit.z + mhit.nz);
    if (getMarked(mhit.x, mhit.y, mhit.z) === PLAN_MARK) planRemoveCell = new THREE.Vector3(mhit.x, mhit.y, mhit.z);
  }
  if (build.dragging) build.updateDrag(build.custom && planRemoveCell && !planAddCell ? planRemoveCell : planAddCell);

  // Ghost preview rests on the terrain cell in front of the hit face.
  const previewCell = build.active && !build.custom && bpTarget === null && mhit && getMarked(mhit.x, mhit.y, mhit.z) !== BP_MARK
    ? new THREE.Vector3(mhit.x + mhit.nx, mhit.y + mhit.ny, mhit.z + mhit.nz) : null;
  build.updatePreview(previewCell, me.pos);

  // Harvest mode aims at any block within a longer range.
  harvestTarget = null;
  if (harvestMode) {
    const h = raycastVoxels(world.getBlock, o.x, o.y, o.z, dir.x, dir.y, dir.z, o.distanceTo(eye()) + 40, (id) => id !== Block.AIR && id !== Block.WATER);
    if (h) harvestTarget = new THREE.Vector3(h.x, h.y, h.z);
    if (harvestDrag && harvestTarget) {
      const min = harvestDrag.start.clone().min(harvestTarget), max = harvestDrag.start.clone().max(harvestTarget).addScalar(1);
      harvestBox.visible = true;
      harvestBox.position.copy(min).add(max).multiplyScalar(0.5);
      harvestBox.scale.copy(max).sub(min).addScalar(0.04);
      (harvestBox.material as THREE.LineBasicMaterial).color.setHex(harvestDrag.mark ? 0xffb060 : 0xff6a6a);
    }
  }
  const benchKind = !harvestMode && !build.active && target ? stationOf(world.getBlock(target.x, target.y, target.z)) : null;
  const benchTarget = !!benchKind;
  const harvestable = harvestTarget && HARVEST_YIELD[world.getBlock(harvestTarget.x, harvestTarget.y, harvestTarget.z)] !== undefined;
  const rc = !reviving ? reviveContext() : null;
  const hint = openBench ? '' : rc ? `Hold E: ${rc.label.replace('…', '').replace('Reviving', 'revive').replace('Reforging', 'reforge')}` : benchTarget ? `F: use the ${STATION_NAME[benchKind!]}` : mineMode ? 'Drag a box over the rock or hill to tunnel into' : harvestMode ? (harvestable ? 'Click to mark for harvest' : 'Aim at a tree or rock') : bayHint();
  hintEl.textContent = hint;
  hintEl.classList.toggle('hidden', !hint);
  if (openBench && Math.hypot(openBench[0] + 0.5 - me.pos.x, openBench[2] + 0.5 - me.pos.z) > 10) { openBench = null; renderCraftPanel(); }

  const showCell = harvestMode ? harvestTarget : build.custom ? planAddCell : build.active ? null : target ? new THREE.Vector3(target.x, target.y, target.z) : null;
  highlight.visible = !!showCell;
  if (showCell) highlight.position.set(showCell.x + 0.5, showCell.y + 0.5, showCell.z + 0.5);
}

function dig(x: number, y: number, z: number): boolean {
  if (!isDiggable(world.getBlock(x, y, z)) || !withinReach(x, y, z)) return false;
  const before = world.getBlock(x, y, z);
  world.setBlock(x, y, z, Block.AIR);
  net.send({ t: 'dig', x, y, z });
  particles.debris(x, y, z, BLOCKS[before]?.side ?? 0x888888);
  sfx.play(before === Block.LOG ? 'chop' : MINE_YIELD[before] !== undefined ? 'pick' : 'break');
  return true;
}

function place(x: number, y: number, z: number, b: number): boolean {
  if (!isReplaceable(world.getBlock(x, y, z)) || !withinReach(x, y, z) || commanderOverlapsCell(me.pos, x, y, z)) return false;
  const cost = BLOCK_COST[b];
  if (cost && stockpile[cost] <= 0) { toast(`Not enough ${cost}.`, 'warn'); flashResource(cost); return false; }
  world.setBlock(x, y, z, b);
  net.send({ t: 'place', x, y, z, b });
  particles.puff(x, y, z, BLOCKS[b]?.top ?? 0xffffff);
  sfx.play(b === Block.PLANKS || b === Block.LOG || b === Block.WORKBENCH ? 'thudWood' : 'thudStone');
  return true;
}

function bayHint(): string {
  if (build.active || !atChassisBay()) return '';
  return `V: swap chassis (${CHASSIS_INFO[(selfInfo?.chassis ?? 'vanguard') as ChassisId].name})`;
}
const digTarget = () => { if (target) dig(target.x, target.y, target.z); };
const placeTarget = () => {
  if (target) place(target.x + target.nx, target.y + target.ny, target.z + target.nz, PLACEABLE[selected]!);
};

// ---------- main loop ----------
let last = performance.now();
let poseTimer = 0;
let fpsFrames = 0, fpsTime = 0, fps = 0;
const coordsEl = $('coords');

let lastFrameTime = 0;
function frame(now: number): void {
  lastFrameTime = now;
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (selfId >= 0) {
    const ready = commanderChunkReady(me.pos, (cx, cy, cz) => world.isLoaded(cx, cy, cz));
    if (ready) {
      if (!spawned) { spawned = true; setStatus(`Connected as ${selfInfo?.name}`); }
      if (!selfDowned) me.update(dt, readInput(), followCam.yaw, world.getBlock);
      else { me.vel.set(0, 0, 0); me.state = CommanderState.Downed; }
    }
    if (meMesh) {
      meMesh.root.position.copy(me.pos);
      meMesh.root.rotation.y = me.yaw;
      meMesh.downed = selfDowned;
      animateCommander(meMesh, selfDowned ? 0 : Math.hypot(me.vel.x, me.vel.z), !me.onGround, dt);
    }
    poseTimer += dt * 1000;
    if (poseTimer >= TICK_MS) {
      poseTimer %= TICK_MS;
      net.sendPose(me.pos.x, me.pos.y, me.pos.z, me.yaw, me.state);
    }
  }

  followCam.update(dt, me.pos, world.getBlock);
  remotes.update(dt);
  villagers.update(dt, camera, now);
  townView.update(now);
  world.update(6, me.pos);
  blueprints.update();
  build.update();
  updateTarget();
  // Build-beams: local Commander (predicted) + everyone the server reports as channelling.
  const hand = (p: THREE.Vector3) => new THREE.Vector3(p.x, p.y + 1.15, p.z);
  if (localBeam !== null && !blueprints.get(localBeam)) localBeam = null;
  beams.set(selfId, localBeam !== null ? hand(me.pos) : null, localBeam !== null ? blueprints.nextCell(localBeam) : null, now);
  for (const r of remotes.positions()) {
    const id = beamTargets.get(r.id);
    beams.set(r.id, id !== undefined ? hand(new THREE.Vector3(r.x, r.y, r.z)) : null, id !== undefined ? blueprints.nextCell(id) : null, now);
  }

  dayNight.update(dt);
  dayNight.apply(scene, hemi, sun, SUN_OFFSET, followCam.extra, sky);
  sky.update(camera, now / 1000, dayNight.daylight, dayNight.cloud);
  townView.night = 1 - dayNight.daylight;
  props.update(now, townView.night, dt);
  sun.position.copy(me.pos).add(SUN_OFFSET);
  sun.target.position.copy(me.pos);
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const s = shockwaves[i]!, t = (now - s.born) / 450;
    if (t >= 1) { scene.remove(s.mesh); (s.mesh.material as THREE.Material).dispose(); shockwaves.splice(i, 1); continue; }
    s.mesh.scale.setScalar(0.5 + t * CLEAVE.radius);
    (s.mesh.material as THREE.MeshBasicMaterial).opacity = 0.9 * (1 - t);
  }
  particles.update(dt);
  for (let i = arrows.length - 1; i >= 0; i--) {
    if (now - arrows[i]!.born > 160) { scene.remove(arrows[i]!.line); arrows[i]!.line.geometry.dispose(); arrows.splice(i, 1); }
  }
  sfx.listener = { x: me.pos.x, y: me.pos.y, z: me.pos.z };
  sfx.hum(selfId, localBeam !== null);
  for (const r of remotes.positions()) sfx.hum(r.id, beamTargets.has(r.id), r);
  updateOverlay(now);
  updateCombatHud(now);

  renderer.render(scene, camera);

  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    fps = Math.round(fpsFrames / fpsTime);
    fpsFrames = 0;
    fpsTime = 0;
    coordsEl.textContent = `${me.pos.x.toFixed(1)}, ${me.pos.y.toFixed(1)}, ${me.pos.z.toFixed(1)} · ${fps} fps · ${world.chunkCount} chunks`;
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---------- "/" command box (/save, /load) ----------
const cmdBox = $<HTMLInputElement>('command');
function openCommand(): void {
  if (locked()) document.exitPointerLock();
  cmdBox.classList.remove('hidden');
  cmdBox.value = '/';
  cmdBox.focus();
}
cmdBox.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    const text = cmdBox.value.trim();
    if (text.length > 1) net.send({ t: 'command', text });
    cmdBox.classList.add('hidden');
    cmdBox.blur();
  } else if (e.key === 'Escape') { cmdBox.classList.add('hidden'); cmdBox.blur(); }
});

// ---------- overlay: health bars, beacons, strategic-map icons ----------
const JOB_CLASS: Record<number, string> = {
  [Job.WORKER]: 'worker', [Job.CARPENTER]: 'carpenter', [Job.FOOTMAN]: 'footman', [Job.RAIDER]: 'raider',
  [Job.MASON]: 'mason', [Job.RUNESMITH]: 'runesmith', [Job.KNIGHT]: 'footman knight', [Job.ARCHER]: 'footman archer',
};
const hex = (c: number) => `#${c.toString(16).padStart(6, '0')}`;
let wasTactical = false;
function updateOverlay(now: number): void {
  const tac = followCam.tactical;
  const ground = 1 - tac;
  layer.begin();
  // Health bars at ground level: raiders always, wounded allies, and hurt Commanders.
  if (ground > 0.05) {
    for (const u of villagers.units()) {
      const foe = u.job === Job.RAIDER;
      if (!foe && u.hp > 0.995) continue;
      if (camera.position.distanceTo(u.pos) > 40) continue;
      layer.healthBar(`hp${u.id}`, u.pos.x, u.pos.y + (foe ? 1.75 : 2.3), u.pos.z, u.hp, foe ? 'foe' : 'ally', ground);
    }
    for (const r of remotes.views()) if (r.hp < 0.995 && !r.downed) layer.healthBar(`chp${r.id}`, r.x, r.y + 2.75, r.z, r.hp, 'commander', ground);
  }
  // Distress beacons for downed Commanders (visible at every zoom level).
  for (const r of remotes.views()) {
    if (r.downed) layer.place(`sos${r.id}`, 'ov beacon', r.x, r.y + 1.2, r.z, `${escapeHtml(r.name)} DOWN`);
  }
  if (tac > 0.02) {
    for (const u of villagers.units()) layer.place(`u${u.id}`, `ov ico ${JOB_CLASS[u.job] ?? 'worker'}`, u.pos.x, u.pos.y + 1, u.pos.z, '<span></span>', tac);
    const cmds = [
      ...(selfInfo ? [{ id: selfId, name: 'You', color: selfInfo.color, chassis: selfInfo.chassis, x: me.pos.x, y: me.pos.y, z: me.pos.z, downed: selfDowned }] : []),
      ...remotes.views(),
    ];
    for (const c of cmds) {
      const badge = CHASSIS_INFO[c.chassis as ChassisId]?.badge ?? '?';
      layer.place(`c${c.id}`, 'ov ico cmd', c.x, c.y + 1, c.z, `<span style="background:${hex(c.color)}">${badge}</span><em>${escapeHtml(c.name)}${c.downed ? ' (down)' : ''}</em>`, tac);
    }
    const h = townView.town?.hearth;
    if (h) layer.place('hearth', 'ov ico hearth', h[0] + 0.5, h[1] + 1, h[2] + 0.5, '<span>🔥</span>', tac);
    for (const bp of blueprints.list()) {
      const t = blueprints.get(bp.id);
      if (!t) continue;
      const [ox, oy, oz] = t.origin;
      const d = t.template.dimensions;
      layer.place(`bp${bp.id}`, 'ov ico bp', ox + d.width / 2, oy + d.height, oz + d.depth / 2, `<span></span>${escapeHtml(t.template.name)}`, tac);
    }
    if (rallyPoint) layer.place('rally', 'ov ico rally', rallyPoint[0] + 0.5, rallyPoint[1] + 1, rallyPoint[2] + 0.5, '<span></span>🚩', tac);
  }
  layer.end(now);
  // Entering the strategic view frees the mouse so the map can be clicked; scrolling back in, a click re-captures it.
  const isTac = tac > 0.5;
  if (isTac !== wasTactical) {
    wasTactical = isTac;
    document.body.classList.toggle('tactical', isTac);
    $('tac-hint').classList.toggle('hidden', !isTac);
    if (isTac && locked()) { overlayDismissed = true; document.exitPointerLock(); }
  }
}

function updateCombatHud(now: number): void {
  const hp = Math.max(0, Math.round(selfHp));
  const max = selfMaxHp();
  $('hp-fill').style.width = `${(hp / max) * 100}%`;
  $('hp-text').textContent = selfDowned ? 'DOWNED' : `${hp} / ${max}`;
  $('hp-bar').classList.toggle('low', hp < max * 0.3);
  const cd = Math.max(0, cleaveReadyAt - now) / (CLEAVE.cooldown * 1000);
  $('cleave-cd').style.width = `${(1 - cd) * 100}%`;
  $('horn-cd').style.width = `${(1 - Math.max(0, hornReadyAt - now) / (WARHORN.cooldown * 1000)) * 100}%`;
  $('clock-icon').textContent = dayNight.night ? '☾' : '☀';
  $('clock-label').textContent = dayNight.label();
  // Downed screen with the recall countdown.
  if (selfDowned && !downedSince) downedSince = now;
  if (!selfDowned) downedSince = 0;
  $('downed').classList.toggle('hidden', !selfDowned);
  if (selfDowned) {
    const alone = remotes.views().length === 0 || remotes.views().every((r) => r.downed);
    const left = Math.max(0, REVIVE.soloSeconds - (now - downedSince) / 1000);
    $('downed-text').textContent = alone
      ? `The Town Hearth is recharging your Rune-Construct… ${left.toFixed(0)}s`
      : `A teammate can revive you by holding E beside your chassis, or reforge you at the Town Hearth for ${REVIVE.hearthStoneCost} stone.`;
  }
  // Local revive progress (the server decides; this mirrors its 3-second channel).
  if (reviving && !reviveContext()) { reviving = null; net.send({ t: 'revive', active: false }); }
  $('revive-bar').classList.toggle('hidden', !reviving);
  if (reviving) {
    $('revive-label').textContent = reviving.label;
    $('revive-fill').style.width = `${Math.min(100, ((now - reviving.started) / (REVIVE.seconds * 1000)) * 100)}%`;
  }
  if (hurtFlash > 0) {
    hurtFlash = Math.max(0, hurtFlash - 0.05);
    canvas.style.filter = hurtFlash > 0 ? `saturate(${1 + hurtFlash}) brightness(${1 + hurtFlash * 0.25}) sepia(${hurtFlash * 0.4})` : '';
  }
}

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- debug / test hooks (used by the automated two-client test) ----------
Object.assign(window, {
  hearthguard: {
    state: () => ({
      frameTime: lastFrameTime,
      selfId, room, spawned, pos: { x: me.pos.x, y: me.pos.y, z: me.pos.z }, onGround: me.onGround,
      chunks: world.chunkCount, pendingMeshes: world.pendingMeshes, fps, bytesIn: net.bytesIn, remotes: remotes.positions(),
    }),
    getBlock: (x: number, y: number, z: number) => world.getBlock(x, y, z),
    dig, place,
    setCamera: (yaw: number, pitch: number, distance = followCam.distance) => {
      followCam.yaw = yaw; followCam.pitch = pitch; followCam.distance = distance;
    },
    hideOverlay: () => $('overlay').classList.add('hidden'),
    isSolid,
    stockpile: () => ({ ...stockpile }),
    blueprints: () => blueprints.list(),
    scaffoldCount: () => blueprints.scaffoldCount,
    /** Scaffolding cells that are solid in the world (must always be 0: scaffolding is a non-solid overlay). */
    solidScaffoldCells: () => blueprints.scaffoldCells().filter(([x, y, z]) => isSolid(world.getBlock(x, y, z))).length,
    isScaffoldOrBlueprint: (x: number, y: number, z: number) => blueprints.isOccupied(x, y, z),
    isScaffold: (x: number, y: number, z: number) => blueprints.isScaffold(x, y, z),
    build: {
      state: () => ({ active: build.active, custom: build.custom, rotation: build.rotation, selected: build.selected,
        entries: build.entries().map((e) => ({ tab: e.tab, name: e.template.name, dims: e.template.dimensions })),
        plan: build.plan.size, previewOrigin: build.previewOrigin, previewValid: build.previewValid, library: build.library.length }),
      /** Aim the preview at a cell and place, exactly as a left click would. */
      placeAt: (x: number, y: number, z: number) => { build.updatePreview(new THREE.Vector3(x, y, z), me.pos); return build.placeAtPreview(); },
      addPlanBox: (a: number[], b: number[], type: 'WOOD_PLANK' | 'COBBLE_STONE') =>
        build.addPlanBox(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(b[0], b[1], b[2]), type),
      setName: (n: string) => { ($('bp-name') as HTMLInputElement).value = n; },
    },
    beam: (id: number | null) => setLocalBeam(id),
    villagers: () => villagers.list(),
    items: () => townView.itemList(),
    marks: () => townView.marks.size,
    town: () => townView.town,
    orders: () => orders,
    harvest: (a: number[], b: number[], mark = true) => sendHarvest(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(b[0], b[1], b[2]), mark),
    openBench: (x: number, y: number, z: number) => openStation([x, y, z]),
    mine: (a: number[], b: number[]) => sendHarvest(new THREE.Vector3(a[0], a[1], a[2]), new THREE.Vector3(b[0], b[1], b[2]), true, true),
    juice: () => ({ sounds: sfx.played, particles: particles.spawned, audio: sfx.ready }),
    chassisTier: () => townTier,
    command: (text: string) => net.send({ t: 'command', text }),
    craft: (r: RecipeId) => queueRecipe(r),
    pressKey: (code: string) => dispatchEvent(new KeyboardEvent('keydown', { code })),
    nearestBlueprint: () => blueprints.nearest(eye(), BEAM_RANGE),
    combat: () => ({ hp: selfHp, downed: selfDowned, chassis: selfInfo?.chassis, alert: bellAlert, time: dayNight.time, night: dayNight.night,
      daylight: dayNight.daylight, zoom: followCam.zoom, tactical: followCam.tactical, raiders: villagers.raiderCount, rallyPoint }),
    units: () => villagers.units().map((u) => ({ id: u.id, job: u.job, state: u.state, hp: u.hp, x: u.pos.x, y: u.pos.y, z: u.pos.z })),
    commanders: () => remotes.views(),
    send: (m: unknown) => net.send(m as never),
    zoom: (z: number) => { followCam.zoomTarget = z; },
    teleport: (x: number, y: number, z: number) => { me.pos.set(x, y, z); me.vel.set(0, 0, 0); },
    /** Top standable y at a column (solid below, two open cells above), or null. */
    groundAt: (x: number, z: number) => {
      for (let y = 60; y > 1; y--) if (isSolid(world.getBlock(x, y - 1, z)) && !isSolid(world.getBlock(x, y, z)) && !isSolid(world.getBlock(x, y + 1, z))) return y;
      return null;
    },
    tacticalClick: (x: number, y: number) => tacticalClick(x, y),
    project: (x: number, y: number, z: number) => layer.project(x, y, z),
  },
});
