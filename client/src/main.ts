import * as THREE from 'three';
import {
  BLOCKS, Block, PLACEABLE, PLAYER_EYE, REACH, TICK_MS, commanderOverlapsCell, isDiggable, isReplaceable, isSolid,
  raycastVoxels, sanitizeRoom, type PlayerInfo, type ServerMessage, type VoxelHit,
} from '@hearthguard/shared';
import { animateCommander, createCommanderMesh, type CommanderMesh } from './commander';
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
const SKY = 0xa8d8f0;
const canvas = $<HTMLCanvasElement>('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: params.has('debug') });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(SKY);
scene.fog = new THREE.Fog(SKY, 55, 100);
const camera = new THREE.PerspectiveCamera(65, innerWidth / innerHeight, 0.1, 400);

// Warm late-afternoon sun + sky/ground hemisphere fill.
const hemi = new THREE.HemisphereLight(0xd6ecff, 0xb48c62, 1.35);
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
scene.add(sun, sun.target);
const SUN_OFFSET = new THREE.Vector3(-34, 62, -46);

const world = new ClientWorld();
scene.add(world.group);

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
    .join('');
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

// ---------- networking ----------
const net = new Connection(room, params.get('name'), {
  onMessage: (msg: ServerMessage) => {
    switch (msg.t) {
      case 'welcome':
        selfId = msg.id;
        selfInfo = { id: msg.id, name: msg.name, color: msg.color };
        me.pos.set(...msg.spawn);
        meMesh = createCommanderMesh(msg.color);
        scene.add(meMesh.root);
        for (const p of msg.players) remotes.add(p);
        renderPlayers();
        setStatus(`Connected as ${msg.name} · loading terrain…`);
        break;
      case 'playerJoined':
        remotes.add(msg.player);
        renderPlayers();
        break;
      case 'playerLeft':
        remotes.remove(msg.id);
        renderPlayers();
        break;
      case 'block':
        world.setBlock(msg.x, msg.y, msg.z, msg.b);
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
  onEntities: (tick, entities) => remotes.ingest(tick, entities),
  onClose: (reason) => {
    setStatus(`${reason}. Refresh to reconnect.`);
    $('overlay').classList.remove('hidden');
  },
});

// ---------- input ----------
const keys = new Set<string>();
addEventListener('keydown', (e) => {
  keys.add(e.code);
  if (e.code.startsWith('Digit')) {
    const n = Number(e.code.slice(5));
    if (n >= 1 && n <= PLACEABLE.length) selectSlot(n - 1);
  }
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
const locked = () => document.pointerLockElement === canvas;
$('play').onclick = () => void canvas.requestPointerLock();
canvas.addEventListener('click', () => { if (!locked()) void canvas.requestPointerLock(); });
document.addEventListener('pointerlockchange', () => $('overlay').classList.toggle('hidden', locked()));
addEventListener('mousemove', (e) => { if (locked()) followCam.rotate(e.movementX, e.movementY); });
addEventListener('wheel', (e) => selectSlot(selected + Math.sign(e.deltaY)), { passive: true });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('mousedown', (e) => {
  if (!locked()) return;
  if (e.button === 0) digTarget();
  else if (e.button === 2) placeTarget();
});

const readInput = (): InputState => ({
  forward: (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0),
  right: (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0),
  jump: keys.has('Space'),
  sprint: keys.has('ShiftLeft') || keys.has('ShiftRight'),
});

// ---------- dig / place (client predicts, server confirms or corrects) ----------
let target: VoxelHit | null = null;
const eye = () => new THREE.Vector3(me.pos.x, me.pos.y + PLAYER_EYE, me.pos.z);
const withinReach = (x: number, y: number, z: number) => eye().distanceTo(new THREE.Vector3(x + 0.5, y + 0.5, z + 0.5)) <= REACH;

function updateTarget(): void {
  const dir = new THREE.Vector3();
  camera.getWorldDirection(dir);
  const o = camera.position;
  const max = o.distanceTo(eye()) + REACH;
  const hit = raycastVoxels(world.getBlock, o.x, o.y, o.z, dir.x, dir.y, dir.z, max, (id) => id !== Block.AIR && id !== Block.WATER);
  target = hit && withinReach(hit.x, hit.y, hit.z) ? hit : null;
  highlight.visible = !!target;
  if (target) highlight.position.set(target.x + 0.5, target.y + 0.5, target.z + 0.5);
}

function dig(x: number, y: number, z: number): boolean {
  if (!isDiggable(world.getBlock(x, y, z)) || !withinReach(x, y, z)) return false;
  world.setBlock(x, y, z, Block.AIR);
  net.send({ t: 'dig', x, y, z });
  return true;
}

function place(x: number, y: number, z: number, b: number): boolean {
  if (!isReplaceable(world.getBlock(x, y, z)) || !withinReach(x, y, z) || commanderOverlapsCell(me.pos, x, y, z)) return false;
  world.setBlock(x, y, z, b);
  net.send({ t: 'place', x, y, z, b });
  return true;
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

function frame(now: number): void {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;

  if (selfId >= 0) {
    const ready = commanderChunkReady(me.pos, (cx, cy, cz) => world.isLoaded(cx, cy, cz));
    if (ready) {
      if (!spawned) { spawned = true; setStatus(`Connected as ${selfInfo?.name}`); }
      me.update(dt, readInput(), followCam.yaw, world.getBlock);
    }
    if (meMesh) {
      meMesh.root.position.copy(me.pos);
      meMesh.root.rotation.y = me.yaw;
      animateCommander(meMesh, Math.hypot(me.vel.x, me.vel.z), !me.onGround, dt);
    }
    poseTimer += dt * 1000;
    if (poseTimer >= TICK_MS) {
      poseTimer %= TICK_MS;
      net.sendPose(me.pos.x, me.pos.y, me.pos.z, me.yaw, me.state);
    }
  }

  const camRot = (keys.has('KeyQ') ? 1 : 0) - (keys.has('KeyE') ? 1 : 0);
  if (camRot) followCam.rotate(-camRot * 600 * dt, 0);
  followCam.update(dt, me.pos, world.getBlock);
  remotes.update(dt);
  world.update(6, me.pos);
  updateTarget();

  sun.position.copy(me.pos).add(SUN_OFFSET);
  sun.target.position.copy(me.pos);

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

addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------- debug / test hooks (used by the automated two-client test) ----------
Object.assign(window, {
  hearthguard: {
    state: () => ({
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
  },
});
