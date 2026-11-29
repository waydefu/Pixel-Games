import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createGame, bindOcean } from '../../src/harbour/game.js';
import { validate } from '../../src/harbour/save.js';
import { TERRAIN_BOUNDS } from '../../src/harbour/terrain.js';
import { buildWorld } from '../../src/harbour/world.js';
import { buildLandmarks, buildHarbour } from '../../src/harbour/landmarks.js';
import { buildHarbourWorks } from '../../src/harbour/harbour.js';
import { Chunks } from '../../src/harbour/town.js';

// Exercise real createGame, hull transforms, farm/inventory and event handlers
// without claiming a simulated DOM is a real browser/GPU/device.
class Events {
  handlers = new Map();
  addEventListener(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
  }
  emit(type, data = {}) {
    const event = {
      target: this, preventDefault() { this.defaultPrevented = true; },
      stopPropagation() {}, stopImmediatePropagation() { this.stopped = true; },
      ...data,
    };
    for (const fn of this.handlers.get(type) || []) { fn(event); if (event.stopped) break; }
    return event;
  }
}
class Element extends Events {
  style = {};
  dataset = {};
  innerHTML = '';
  textContent = '';
  children = [];
  classes = new Set();
  classList = {
    add: c => this.classes.add(c), remove: c => this.classes.delete(c),
    toggle: (c, on) => on ? this.classes.add(c) : this.classes.delete(c),
  };
  firstElementChild = { style: {} };
  lastElementChild = { style: {} };
  contains() { return false; }
  closest() { return null; }
  querySelectorAll() { return []; }
  querySelector() { return this.closeButton ||= new Element(); }
  focus() { globalThis.document.activeElement = this; }
  replaceChildren(...nodes) { this.children = nodes; }
  setPointerCapture() {}
  getBoundingClientRect() { return { left: 40, top: 300, width: 120, height: 120 }; }
}

function rig(t, {colliders = [], world, town} = {}) {
  const windowEvents = new Events(), doc = new Events(), nodes = new Map(), storage = new Map(), canvas = new Element();
  const el = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  doc.getElementById = el; doc.createElement = name => ({ name }); doc.createTextNode = value => ({ value: String(value) });
  doc.body = new Element(); doc.hidden = false; doc.activeElement = canvas;
  doc.exitPointerLock = () => { doc.pointerLockElement = null; doc.emit('pointerlockchange'); };
  const entries = {
    window: windowEvents, document: doc, addEventListener: windowEvents.addEventListener.bind(windowEvents),
    localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v) },
    matchMedia: () => ({ matches: false }), innerWidth: 800, innerHeight: 600,
  };
  const old = new Map(Object.keys(entries).map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  for (const [k, v] of Object.entries(entries)) Object.defineProperty(globalThis, k, { configurable: true, writable: true, value: v });
  // Game toast/catch hide timers must not artificially keep this Node test process alive.
  const nativeTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (...args) => { const timer = nativeTimeout(...args); timer.unref(); return timer; };
  t.after(() => {
    globalThis.setTimeout = nativeTimeout;
    for (const [k, desc] of old) { if (desc) Object.defineProperty(globalThis, k, desc); else delete globalThis[k]; }
    bindOcean(null);
  });
  const piers = [25, 50].map(z => ({ x: 20, z, dx: 1, dz: 0, len: 24, wid: 3.2, y: 1.3 }));
  const W = world || {
    buildings: [{ x: 70, z: -50, ax: 1, az: 0, hw: 2, hd: 3 }],
    wall: { pts: [{ x: -20, z: -20 }, { x: -20, z: -5 }, { x: 5, z: -5 }, { x: 5, z: -20 }], gates: [] },
    harbour: { centre: [70, 70] }, H: (_x, z) => z >= 10 ? -5 : 2, coastS: (_x, z) => z - 10,
    normal: () => [0, 1, 0], roadDistAt: () => 20, inSquare: () => false,
    square: { x: -10, z: -10, rot: 0 }, grid: { maskRoad: [] },
  };
  const TOWN = town || { hb: { piers, decks: [], beached: [] }, lm: { colliders } };
  const weather = { key: 'clear', target: { name: '晴' }, s: {}, next() { this.key = 'rain'; return '雨'; }, set(key) { this.key = key; } };
  const ambience = { tick() {}, bell() {}, muted: false, setMuted(muted) { this.muted = muted; } };
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), townMat = new THREE.MeshBasicMaterial();
  const ctx = { W, camera, scene, TOWN, PLACED: { trees: [] }, townMat, csm: { setupMaterial() {} }, weather, ambience, sky: { state: { nightness: 0 } }, canvas };
  bindOcean(null);
  const game = createGame(ctx); game.setStarted(true);
  Object.assign(game.P, { x: 40, z: -40, y: 2 });
  let time = 0;
  const frame = (dt = 0.05) => { time += dt; game.update(dt, time, 0.3); };
  const key = (code, key, type = 'keydown', extra = {}) => windowEvents.emit(type, { code, key, ...extra });
  const pointer = (target, type, pointerId, extra = {}) => target.emit(type, { pointerId, pointerType: 'touch', button: 0, clientX: 100, clientY: 360, ...extra });
  return { game, ctx, el, frame, key, pointer, canvas, doc, windowEvents, nativeTimeout };
}

test('physical WASD works with IME; repeats do not retrigger discrete controls; blur clears movement', t => {
  const { game, key, frame, windowEvents } = rig(t);
  const { x, z } = game.P;
  key('KeyW', 'Process');
  assert.equal(game.keys.has('w'), true);
  frame();
  assert.ok(Math.hypot(game.P.x - x, game.P.z - z) > 0.02);
  key('KeyF', 'Process');
  assert.equal(game.F.state, 'ready');
  key('KeyF', 'Process', 'keydown', { repeat: true });
  assert.equal(game.F.state, 'ready');
  key('KeyF', 'Process', 'keyup');
  key('KeyF', 'Process');
  assert.equal(game.F.state, 'off');
  key('ShiftLeft', 'Shift');
  assert.equal(game.G.sprint, true);
  windowEvents.emit('blur');
  assert.equal(game.keys.size, 0);
  assert.equal(game.G.sprint, false);
  const at = [game.P.x, game.P.z];
  frame();
  assert.deepEqual([game.P.x, game.P.z], at);
});

test('opening inventory cancels a charged action and Escape closes it without opening a second modal', t => {
  const { game, key, frame } = rig(t);
  game.toggleRod(); key('Space', ' '); frame();
  assert.equal(game.F.state, 'charge');
  key('KeyI', 'i');
  assert.equal(game.inv.isOpen(), true);
  assert.equal(game.G.paused, true);
  assert.equal(game.F.state, 'ready');
  assert.equal(game.keys.size, 0);
  const e = key('Escape', 'Escape');
  assert.equal(e.stopped, true);
  assert.equal(game.inv.isOpen(), false);
  assert.equal(game.G.paused, false);
  frame();
  assert.equal(game.F.state, 'ready', 'no accidental cast on resume');
});

test('floating joystick and action pointer cancellation do not leave movement or held rod input', t => {
  const { game, ctx, el, pointer, canvas, windowEvents, frame } = rig(t);
  pointer(canvas, 'pointerdown', 7);
  pointer(windowEvents, 'pointermove', 7, { clientX: 140, clientY: 300 });
  assert.ok(Math.abs(ctx.touch.mx) + Math.abs(ctx.touch.my) > 0);
  pointer(windowEvents, 'pointercancel', 7);
  assert.deepEqual([ctx.touch.mx, ctx.touch.my], [0, 0]);
  pointer(el('bAct'), 'pointerdown', 8); frame();
  assert.equal(game.F.state, 'charge');
  pointer(windowEvents, 'pointercancel', 8);
  assert.equal(ctx.touch.act, false);
  frame();
  assert.equal(game.F.state, 'ready');
});

test('short fishing tap between frames still launches, while rod switching clears stale hooked fish', t => {
  const { game, key, frame } = rig(t);
  game.toggleRod();
  key('Space', ' '); key('Space', ' ', 'keyup');
  frame();
  assert.equal(game.F.state, 'flight');
  game.F.state = 'wait'; game.F.fish = game.FISH[0]; game.F.bite = 0.7;
  game.toggleRod();
  game.toggleRod();
  assert.equal(game.F.state, 'ready');
  assert.equal(game.F.fish, null);
  assert.equal(game.F.bite, 0);
  assert.equal(game.pickFish(0.6, false), null);
  assert.equal(game.pickFish(100, true), null);
  for (let i = 0; i < 50; i++) {
    const f = game.pickFish(2, false, { season: 3 });
    assert.ok(f && f.season[3] >= 0.25 && f.depth[0] <= 2 && f.depth[1] >= 2);
  }
});

test('fish catch adds inventory and gets counted; full stack explicitly releases catch without HTML injection', t => {
  const { game, key, frame, el } = rig(t);
  game.toggleRod(); const fish = game.FISH[0];
  const readyToCatch = () => Object.assign(game.F, { state: 'reel', fish, len: 25, prog: 0.999, tens: 0.5, pull: 0, bx: 40, bz: 25 });
  readyToCatch(); key('Space', ' '); frame(0.1);
  assert.equal(game.inv.count('fish_herring'), 1);
  assert.equal(game.G.dex.herring.count, 1);
  assert.equal(game.F.fish, null);
  game.inv.add('fish_herring', 199);
  readyToCatch(); frame(0.1);
  assert.equal(game.inv.count('fish_herring'), 200);
  assert.equal(game.G.dex.herring.count, 2);
  assert.match(el('toast').textContent, /放生/);
  assert.deepEqual(el('log').children, [{ value:'鯡魚 25cm' }, {name:'br'}, {value:'鯡魚 25cm'}]);
});

test('a secondary rowing boat is steered by keyboard and touch and its own identity survives save/restore', t => {
  const { game, ctx, frame, key } = rig(t);
  const secondary = game.boats.find(b => b.id === 'row-1');
  assert.ok(secondary);
  // Start on its pier, rather than on land inside the hull.
  Object.assign(game.P, { x: secondary.x, z: 50, y: 1.3 });
  game.interact();
  assert.equal(game.G.boat, secondary);
  assert.equal(game.mode(), 'boat');
  const initial = { x: secondary.x, z: secondary.z, yaw: secondary.yaw };
  key('KeyW', 'w');
  ctx.touch.mx = 0.7;
  for (let i = 0; i < 14; i++) frame();
  key('KeyW', 'w', 'keyup'); ctx.touch.mx = 0;
  assert.ok(Math.hypot(secondary.x - initial.x, secondary.z - initial.z) > 0.03);
  assert.ok(secondary.yaw > initial.yaw);
  const saved = validate(structuredClone(game.collect()));
  assert.equal(saved.boat.id, 'row-1');
  assert.equal(saved.player.x, saved.boat.x);
  assert.equal(saved.player.z, saved.boat.z);
  assert.equal(game.boats.find(b => b.id === 'row-0').x, game.boats.find(b => b.id === 'row-0').home.x);
  // Alter live pose, load old snapshot, and verify the selected hull, not a different boat, is restored.
  secondary.x += 2;
  game.restore(saved); frame();
  assert.equal(game.G.boat.id, 'row-1');
  assert.ok(Math.abs(secondary.x - saved.boat.x) < 1e-6);
  const camera = ctx.camera.position;
  const seat = secondary.obj.localToWorld(new THREE.Vector3(secondary.info.seat[0], secondary.info.seat[1] + 1.05, secondary.info.seat[2]));
  assert.ok(camera.distanceTo(seat) < 1e-6);
});

test('disembarkation avoids colliders; inside/center OBBs and out-of-terrain saves relocate safely', t => {
  const block = { x: 27, z: 50, ax: 1, az: 0, hw: 1.7, hd: 0.9 };
  const { game, frame } = rig(t, { colliders:[block] });
  const secondary = game.boats.find(b => b.id === 'row-1');
  Object.assign(game.P, { x: secondary.x, z: 50, y: 1.3 });
  game.interact(); assert.equal(game.mode(), 'boat');
  game.interact();
  assert.equal(game.mode(), 'walk');
  assert.equal(game.canStand(game.P.x, game.P.z), true);
  assert.equal(game.canStand(70, -50), false);
  assert.equal(game.canStand(TERRAIN_BOUNDS.maxX + 1, -40), false);
  const snapshot = structuredClone(game.collect());
  for (const [x, z] of [[70, -50], [TERRAIN_BOUNDS.maxX + 50, -40]]) {
    Object.assign(snapshot.player, { x, z, mode:'walk' });
    game.restore(snapshot); frame(0);
    assert.equal(game.canStand(game.P.x, game.P.z), true);
    assert.ok(Number.isFinite(game.P.y));
  }
});

test('calendar offset and midnight retain a consistent day and season', t => {
  const { game, frame } = rig(t);
  game.G.yd0 = -0.25;
  assert.equal(game.calendar(0).season, 3);
  assert.equal(game.calendar(0.25).season, 0);
  game.G.dayCount = 7; game.G.hour = 23.99; game.G.tspeed = 1; frame(0.05);
  assert.equal(game.G.dayCount, 8);
  assert.equal(game.calendar().day, 9);
  assert.ok(game.G.hour >= 0 && game.G.hour < 24);
});


test('unknown boat ID falls back to a walkable shore without moving a different boat; legacy v1 still restores primary hull', t => {
  const { game } = rig(t);
  const primary = game.boats.find(b => b.id === 'row-0');
  const snapshot = structuredClone(game.collect());
  const pos = { x: 100, z: 35, yaw: 0.2 };
  snapshot.player = { ...snapshot.player, x:pos.x, z:pos.z, mode:'boat' };
  snapshot.boat = { ...pos, id:'row-9999' };
  game.restore(validate(snapshot));
  assert.equal(game.mode(), 'walk');
  assert.equal(game.canStand(game.P.x, game.P.z), true);
  assert.equal(primary.x, primary.home.x);
  snapshot.boat = pos; // v1 prior to stable rowboat registration
  game.restore(validate(snapshot));
  assert.equal(game.mode(), 'boat');
  assert.equal(game.G.boat, primary);
  assert.equal(primary.x, pos.x);
});

test('pointer-lock rejection allows drag look; lost capture clears a joystick; cancelled hold cannot switch a farm tool', async t => {
  const { game, canvas, pointer, el, windowEvents, ctx, nativeTimeout } = rig(t);
  canvas.requestPointerLock = () => Promise.reject(new Error('denied'));
  const yaw = game.G.yaw;
  pointer(canvas, 'pointerdown', 1, { pointerType:'mouse' });
  pointer(windowEvents, 'pointermove', 1, { pointerType:'mouse', movementX:100, movementY:0 });
  assert.notEqual(game.G.yaw, yaw);
  pointer(windowEvents, 'pointerup', 1, { pointerType:'mouse' });
  pointer(canvas, 'pointerdown', 2);
  pointer(windowEvents, 'pointermove', 2, { clientX:140, clientY:300 });
  pointer(windowEvents, 'lostpointercapture', 2);
  assert.equal(ctx.touch.stickId, null);
  assert.deepEqual([ctx.touch.mx, ctx.touch.my], [0, 0]);
  pointer(el('bUse'), 'pointerdown', 3);
  pointer(windowEvents, 'pointercancel', 3);
  await new Promise(resolve => nativeTimeout(resolve, 550));
  assert.equal(game.G.tool, 'hoe');
});

test('seed-7 generated walls and each real harbour rowing berth are traversed with actual gameplay geometry', t => {
  const world = buildWorld(7), chunks = new Chunks(128);
  const lm = buildLandmarks(world, chunks, 1), hb = buildHarbour(world, chunks);
  const works = buildHarbourWorks(world, chunks, world.quayPts);
  hb.decks = works.decks; hb.beached = works.beached;
  lm.colliders.push(...works.colliders, ...hb.colliders);
  const { game, frame, key } = rig(t, {world, town:{ lm, hb }});
  for (const c of lm.colliders.filter(c => c.kind === 'curtain-wall' || c.kind === 'castle-wall')) assert.equal(game.canStand(c.x, c.z), false);
  const p = hb.piers[0];
  assert.equal(game.canStand(p.x - p.dx*3.5, p.z - p.dz*3.5), true, 'shipping start position');
  for (const b of game.boats.filter(b => b.kind === 'row')) {
    let embark = null;
    for (let a=0; !embark && a<64; a++) for (let r=2; r<5; r+=0.25) {
      const x = b.x + Math.cos(a/64 * Math.PI*2)*r, z = b.z+Math.sin(a/64 * Math.PI*2)*r;
      if (game.canStand(x,z) && game.onPier(x,z)) { embark = [x,z]; break; }
    }
    assert.ok(embark, b.id + ' accessible from an actual deck');
    [game.P.x, game.P.z] = embark; game.P.y=game.groundY(...embark);
    game.interact(); assert.equal(game.G.boat, b);
    const {x,z}=b;
    key('KeyW','w'); for(let i=0;i<10;i++) frame(0.05); key('KeyW','w','keyup');
    assert.ok(Math.hypot(b.x-x,b.z-z)>0.03, b.id + ' moves from generated berth');
    const saved = validate(structuredClone(game.collect()));
    game.restore(saved); frame(0);
    assert.equal(game.G.boat?.id,b.id,b.id + ' valid save pose survives restore');
    game.interact();
    assert.equal(game.mode(),'walk');
    assert.equal(game.canStand(game.P.x,game.P.z),true);
  }
});
