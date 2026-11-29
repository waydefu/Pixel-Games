import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { buildWorld, GRID } from '../../src/harbour/world.js';
import { Chunks } from '../../src/harbour/town.js';
import { buildLandmarks, buildHarbour } from '../../src/harbour/landmarks.js';
import { buildHarbourWorks } from '../../src/harbour/harbour.js';
import { TERRAIN_BOUNDS } from '../../src/harbour/terrain.js';
import { HRECT } from '../../src/harbour/water.js';
import { findFarmSite } from '../../src/harbour/farm.js';
import { placePlants } from '../../src/harbour/plants.js';
import { buildEcology } from '../../src/harbour/ecology.js';
import { wallGeo } from '../../src/harbour/geo.js';
import { mulberry32 } from '../../src/harbour/util.js';

const W = buildWorld(7);
// The collision and pier tests exercise the actual landmark/harbour builders.
// Do not retain several hundred ordinary-house meshes just to inspect their
// footprints: those are independently checked against the road raster below.
const chunks = new Chunks(128);
const lm = buildLandmarks(W, chunks, 0), hb = buildHarbour(W, chunks);
const works = buildHarbourWorks(W, chunks, W.quayPts);
lm.colliders.push(...works.colliders, ...hb.colliders);
const town = { lm, hb };
chunks.map.clear();
const solids = [...W.buildings, ...town.lm.colliders];
const near = (value, expected, eps = 1e-7) => assert.ok(Math.abs(value - expected) <= eps, `${value} differs from ${expected}`);
const hits = (b, x, z, r = 0.42) => {
  const dx = x - b.x, dz = z - b.z, lx = dx * b.ax + dz * b.az, lz = -dx * b.az + dz * b.ax;
  return Math.hypot(Math.max(Math.abs(lx) - b.hw, 0), Math.max(Math.abs(lz) - b.hd, 0)) < r;
};
const pointFree = (x, z, list = solids) => !list.some(b => hits(b, x, z));
const local = (b, x, z) => [b.x + b.ax * x - b.az * z, b.z + b.az * x + b.ax * z];

test('seeded ring road is a finite dry route, not the legacy NaN placeholder', () => {
  const ring = W.roads.find(r => r.id === 'ring');
  assert.ok(ring && ring.length > 900 && ring.dense.length > 200);
  const WG = wallGeo(W);
  for (const road of W.roads) {
    assert.ok(road.length > 0, `${road.id} has length`);
    assert.ok(road.dense.length >= 2);
    let previous = -1;
    for (const p of road.dense) {
      assert.ok([p.x, p.z, p.s, p.h, p.tx, p.tz].every(Number.isFinite), `${road.id} has finite samples`);
      assert.ok(p.s >= previous); previous = p.s;
      near(Math.hypot(p.tx, p.tz), 1, 1e-6);
      if (road === ring) assert.ok(W.coastS(p.x, p.z) < -3.5 && WG.sd(p.x, p.z) < 0);
    }
    near(road.length, road.dense.at(-1).s);
  }
});

test('the entire ordinary-building footprint clears the road raster and its entrance frame is orthonormal', () => {
  const { n, cell, x0, z0 } = GRID;
  assert.ok(W.buildings.length > 300, 'the city retains its ordinary buildings');
  for (const b of W.buildings) {
    assert.equal(W.roadOverlapsLot(b), false);
    near(b.ax * b.front.nx + b.az * b.front.nz, 0, 1e-6);
    near(Math.hypot(b.front.nx, b.front.nz), 1, 1e-6);
    // Independently scan the raster centers in the full AABB and project to lot space.
    const R = Math.hypot(b.hw, b.hd);
    for (let j = Math.max(0, Math.floor((b.z - R - z0) / cell)); j <= Math.min(n - 1, Math.floor((b.z + R - z0) / cell)); j++) {
      for (let i = Math.max(0, Math.floor((b.x - R - x0) / cell)); i <= Math.min(n - 1, Math.floor((b.x + R - x0) / cell)); i++) {
        const dx = x0 + (i + .5) * cell - b.x, dz = z0 + (j + .5) * cell - b.z;
        if (Math.abs(dx * b.ax + dz * b.az) <= b.hw && Math.abs(-dx * b.az + dz * b.ax) <= b.hd) assert.ok(W.grid.roadD[j * n + i] >= 0, `road runs through ${b.kind} at ${b.x},${b.z}`);
      }
    }
  }
});

test('legacy seed 7 spawn, tavern, church, farm and piers retain their existing coordinates; regeneration is deterministic', () => {
  near(W.H(60, 40), 2.706359597405259);
  near(W.landmarks.tavern.x, 73.45276115257299); near(W.landmarks.tavern.z, 8.079296477548251);
  near(W.landmarks.church.x, -52); near(W.landmarks.church.z, -62);
  near(W.landmarks.nikolai.x, 112.78696220408148); near(W.landmarks.nikolai.z, 31.469824035229436);
  const farm = findFarmSite(W);
  near(farm.x, -149.84342515930007); near(farm.z, 185.83624817964204);
  const piers = [[12.311136209990906, 160.11365255952853, 25.957945534028113], [31.539569473665566, 124.27873790847042, 35.69533572997898], [48.12812901386497, 89.82335758255162, 35.96701366826892], [74.40606902861532, 61.965632346786386, 29.921820792369545]];
  assert.equal(town.hb.piers.length, piers.length);
  for (const [i, p] of town.hb.piers.entries()) { near(p.x, piers[i][0]); near(p.z, piers[i][1]); near(p.len, piers[i][2]); }
  // The formal game boot places the player 3.5 m landward of pier 0.
  const start = town.hb.piers[0], sx = start.x - start.dx * 3.5, sz = start.z - start.dz * 3.5;
  assert.ok(W.H(sx, sz) >= -.3 && pointFree(sx, sz), 'initial harbour approach remains walkable');
  const again = buildWorld(7);
  const identity = b => [b.x, b.z, b.ax, b.az, b.seed, b.kind];
  assert.deepEqual(again.buildings.map(identity), W.buildings.map(identity));
  assert.deepEqual(again.roads.map(r => r.dense), W.roads.map(r => r.dense));
});

test('rendered solid curtain/castle wall spans have OBBs; real gate corridors and castle breach remain open', () => {
  const curtain = town.lm.colliders.filter(b => b.kind === 'curtain-wall');
  const castle = town.lm.colliders.filter(b => b.kind === 'castle-wall');
  assert.ok(curtain.length >= W.wall.pts.length - W.wall.gates.length);
  assert.equal(castle.length, 9);
  for (const b of [...curtain, ...castle]) {
    near(Math.hypot(b.ax, b.az), 1);
    assert.ok(b.hw > 0);
    near(b.hd, b.kind === 'curtain-wall' ? 1.1 : 1.3);
    assert.ok(hits(b, b.x, b.z));
  }
  // The old approximate collider omitted the closing edge.
  const a = W.wall.pts.at(-1), b = W.wall.pts[0];
  assert.ok(curtain.some(c => hits(c, (a.x + b.x) / 2, (a.z + b.z) / 2)));
  assert.equal(W.wall.gates.length, 5);
  for (const g of W.wall.gates) for (let s = -8; s <= 8; s += .5) {
    const x = g.x + g.tx * s, z = g.z + g.tz * s;
    assert.ok(pointFree(x, z), `${g.road.id} gate is obstructed at ${s} m`);
    assert.ok(W.H(x, z) > -.3, 'walkable ground at gate');
  }
  const east = W.wall.gates.find(g => g.road.id === 'east');
  const link = W.roads.find(r => r.id === 'east-gate-link');
  assert.ok(east.approachRoad === link && link.length > 15);
  for (const [i, p] of link.dense.entries()) if (i > 0) {
    const q = link.dense[i - 1], n = Math.ceil(Math.hypot(p.x - q.x, p.z - q.z) / .25);
    for (let j = 0; j <= n; j++) assert.ok(pointFree(q.x + (p.x-q.x)*j/n, q.z + (p.z-q.z)*j/n), 'east link centreline remains passable');
  }
  const rnd = mulberry32(991), { x: cx, z: cz } = W.landmarkSites.CASTLE;
  const ring = Array.from({length:10}, (_, i) => { const a = i / 10 * Math.PI * 2 + .3, r = 27 * (1 + (rnd() - .5) * .14); return [cx + Math.cos(a) * r, cz + Math.sin(a) * r]; });
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length], x = (a[0]+b[0])/2, z = (a[1]+b[1])/2;
    assert.equal(pointFree(x, z), i === 3, `castle edge ${i} collision agrees with the rendered breach`);
  }
});

test('church nave, asymmetric tower, porch and garden fence use actual solid footprints', () => {
  const church = town.lm.colliders.filter(b => b.kind === 'church');
  const niko = W.landmarks.nikolai;
  assert.ok(!pointFree(...local(niko, -19, 0), church), 'westward tower should collide');
  assert.ok(pointFree(...local(niko, 17, 0), church), 'air beyond shorter choir has no phantom rectangle');
  assert.ok(!pointFree(...local(niko, -1.5, 8.1), church), 'south porch should collide');
  const rail = town.lm.colliders.filter(b => b.kind === 'garden-rail');
  assert.equal(rail.length, W.gardens.length * 6);
  for (const b of rail) assert.ok(hits(b, b.x, b.z));
  for (const g of W.gardens) assert.ok(pointFree(...local(g, -g.hw / 2, -g.hd), rail), 'garden gate remains open');
});

test('terrain bounds are inside baked height coverage; grass aligns height texel endpoints and stays on terrain', () => {
  assert.deepEqual(TERRAIN_BOUNDS, { minX: -512, minZ: -512, maxX: 512, maxZ: 512 });
  assert.ok(TERRAIN_BOUNDS.minX >= HRECT.x0 && TERRAIN_BOUNDS.maxX <= HRECT.x0 + HRECT.size);
  assert.ok(TERRAIN_BOUNDS.minZ >= HRECT.z0 && TERRAIN_BOUNDS.maxZ <= HRECT.z0 + HRECT.size);
  const shader = readFileSync(new URL('../../src/harbour/plants.js', import.meta.url), 'utf8');
  assert.match(shader, /huv_ = \(huv_ \* \(htSize_ - 1\.0\) \+ 0\.5\) \/ htSize_/);
  assert.match(shader, /keep_ \*= step\(uTerrainBounds.x, gp_.x\).*step\(gp_.y, uTerrainBounds.w\)/);
});

test('flower beds and understory are grounded at their final scattered position', () => {
  const plants = placePlants(W, { quality: .4 });
  assert.ok(plants.beds.length > 0);
  for (const p of plants.beds) near(p.y, W.H(p.x, p.z) - .02);
  const ecology = buildEcology(new THREE.Scene(), W, plants, { csm: { setupMaterial() {} }, quality: .4 });
  for (const [kind, offset] of [['fern', -.02], ['log', .05], ['mush', 0]]) {
    const p = ecology.samples[kind]; assert.ok(p, `${kind} sample exists`);
    near(p.y, W.H(p.x, p.z) + offset);
  }
});
