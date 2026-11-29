// Gameplay: first-person walking with collision, rowing a boat, fishing (cast / wait / bite / hook / reel), interaction, HUD and touch controls.
import * as THREE from "three";
import { clamp, lerp, smoothstep, mulberry32 } from "./util.js";
import { makeBoat, makeOar } from "./boats.js";
import { patch, csmify } from "./materials.js";
import { createInventory } from "./inventory.js";
import { createFarm } from "./farm.js";
import { TERRAIN_BOUNDS } from "./terrain.js";

// Physical keys remain usable under an IME; the key fallback also supports synthetic
// keyboard events and browsers that do not provide KeyboardEvent.code.
function inputKey(e) {
  const code = e.code || "";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3).toLowerCase();
  if (/^Digit[1-4]$/.test(code)) return code.slice(5);
  if (code === "Space") return " ";
  if (code === "ShiftLeft" || code === "ShiftRight") return "shift";
  return (e.key || "").toLowerCase();
}
const inBounds = (x, z, r = 0) => Number.isFinite(x) && Number.isFinite(z) &&
  x >= TERRAIN_BOUNDS.minX + r && x <= TERRAIN_BOUNDS.maxX - r &&
  z >= TERRAIN_BOUNDS.minZ + r && z <= TERRAIN_BOUNDS.maxZ - r;
const WALK_RADIUS = 0.42;
const HULL_SAMPLES = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.6, 1], [0.6, -1], [-0.6, 1], [-0.6, -1]];


const WV = [[-0.62, -0.78, 62, 0.55], [-0.90, -0.43, 31, 0.5], [-0.25, -0.97, 17, 0.45], [-0.75, -0.66, 8.3, 0.4], [-0.45, -0.89, 3.6, 0.35]];
// the spectral ocean (ocean.js) when bound: boats and bobbers sample the very same wave field that is rendered
let OCEAN = null; export function bindOcean(o) { OCEAN = o; }
export function seaAt(W, x, z, t, sea, out = {}) {
  if (OCEAN) { OCEAN.sampleSurface(x, z, out); out.depth = Math.max(-W.H(x, z), 0); return out; }
  const depth = Math.max(-W.H(x, z), 0), damp = smoothstep(0.1, 2.5, depth) * (0.28 + 0.72 * smoothstep(55, 170, Math.hypot(x - 80, z - 125))); let y = 0, sx = 0, sz = 0;
  for (let i = 0; i < 5; i++) { const w = WV[i], l = Math.hypot(w[0], w[1]), dx = w[0] / l, dz = w[1] / l, k = 2 * Math.PI / w[2], c = Math.sqrt(9.81 / k), a = w[3] / k * sea * damp * (i < 2 ? 1 : 0.8), ph = k * (dx * x + dz * z - c * t); y += a * Math.sin(ph); sx += dx * a * k * Math.cos(ph); sz += dz * a * k * Math.cos(ph); }
  out.y = y; out.sx = sx; out.sz = sz; out.depth = depth; return out;
}

// season: relative bite weight per season [spring, summer, autumn, winter]; a weight under 0.25 in winter takes the species out of the winter catch
const FISH = [
  { id: "herring", n: "鯡魚", e: "Herring", len: [18, 30], w: 10, depth: [0.8, 40], night: 1, col: "#9fb4c4", season: [1.0, 1.2, 1.0, 0.0] },
  { id: "mackerel", n: "鯖魚", e: "Mackerel", len: [28, 44], w: 8, depth: [1.5, 40], night: 1, col: "#5d8aa8", season: [0.8, 1.8, 1.0, 0.0] },
  { id: "plaice", n: "比目魚", e: "Plaice", len: [24, 50], w: 7, depth: [0.8, 8], night: 1, col: "#b08968", season: [1.3, 1.0, 1.0, 0.6] },
  { id: "bass", n: "海鱸", e: "Sea bass", len: [38, 80], w: 5, depth: [1.5, 20], night: 1.1, col: "#8d9aa3", season: [1.3, 1.3, 0.9, 0.2] },
  { id: "cod", n: "鱈魚", e: "Cod", len: [50, 110], w: 4, depth: [6, 40], night: 1, col: "#a39a6a", season: [0.9, 0.6, 1.2, 1.6] },
  { id: "eel", n: "鰻魚", e: "Eel", len: [50, 95], w: 3, depth: [0.8, 30], night: 2.5, col: "#4c5448", season: [1, 1, 1.2, 0.6] },
  { id: "salmon", n: "鮭魚", e: "Salmon", len: [60, 100], w: 1.6, depth: [3, 40], night: 0.8, col: "#d49a8a", season: [0.6, 1.2, 3.0, 0.2] },
  { id: "tuna", n: "黑鮪魚", e: "Bluefin tuna", len: [110, 200], w: 0.5, depth: [12, 60], night: 0.6, col: "#2d4a6b", season: [0.5, 2.0, 0.8, 0.1] },
];

export function createGame(ctx) {
  const { W, camera, scene, townMat: baseMat, csm, TOWN, PLACED, weather, ambience, sky, renderer, canvas, getTime } = ctx;
  const townMat = ctx.boatMat || baseMat;
  const el = id => document.getElementById(id);
  const ui = { clock: el("clock"), wx: el("wx"), where: el("where"), hint: el("hint"), catchBox: el("catch"), log: el("log"), tension: el("tension"), prog: el("prog"), fps: el("fps") };
  const keys = new Set(), G = { mode: "walk", yaw: 0.6, pitch: -0.05, bob: 0, stepDist: 0, hour: 17.4, dayCount: 0, yd0: 9.0, tspeed: 1 / 60, locked: false, started: false, paused: false, inv: { coins: 0, items: {} }, farm: { plots: [], seedSel: null, site: null }, dex: {}, tool: "hoe", water: 0 };
  const YEAR = 32, SEASONS = ["春", "夏", "秋", "冬"];
  const calendar = (at = G.dayCount + G.hour / 24) => {
    const yd = ((G.yd0 + at) % YEAR + YEAR) % YEAR, season = Math.floor(yd / (YEAR / 4));
    return { yd, season, seasonName: SEASONS[season], dayOfYear: (80 + yd / YEAR * 365) % 365, seasonT: (yd % (YEAR / 4)) / (YEAR / 4), day: Math.floor(at) + 1 };
  };
  const P = { x: 60, z: 40, y: 3, vx: 0, vz: 0 };
  const rnd = mulberry32(Date.now() & 0xffffff);
  const litMat = (params, key) => csmify(csm, patch(new THREE.MeshStandardMaterial(params), null, key));
  const toast = m => { const t = el("toast"); if (!t) return; t.textContent = m; t.classList.add("on"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("on"), 2400); };

  // -------------------------------------------------------------------------------- colliders
  const cell = 16, grid = new Map(), cellKey = (i, j) => i + "," + j;
  const nearby = (x, z) => grid.get(cellKey(Math.floor(x / cell), Math.floor(z / cell)));
  const addObb = b => {
    const r = Math.hypot(b.hw, b.hd) + WALK_RADIUS;
    for (let i = Math.floor((b.x - r) / cell); i <= Math.floor((b.x + r) / cell); i++) for (let j = Math.floor((b.z - r) / cell); j <= Math.floor((b.z + r) / cell); j++) {
      const k = cellKey(i, j); (grid.get(k) || grid.set(k, []).get(k)).push(b);
    }
  };
  for (const b of W.buildings) addObb(b);
  // Landmark colliders include the actual city/castle wall runs and their gate gaps.
  // Do not add an approximate second wall from the old polygon.
  for (const c of TOWN.lm.colliders) addObb(c);
  for (const t of PLACED.trees) addObb({ x: t.x, z: t.z, ax: 1, az: 0, hw: 0.4, hd: 0.4, tree: true });
  function overlap(px, pz, b, r) {
    const dx = px - b.x, dz = pz - b.z, lx = dx * b.ax + dz * b.az, lz = -dx * b.az + dz * b.ax;
    const ex = Math.max(Math.abs(lx) - b.hw, 0), ez = Math.max(Math.abs(lz) - b.hd, 0);
    return Math.hypot(ex, ez) < r - 1e-5;
  }
  function pushOut(px, pz, r) {
    let x = px, z = pz;
    for (let pass = 0; pass < 3; pass++) {
      const list = nearby(x, z);
      if (!list) break;
      let changed = false;
      for (const b of list) {
        const dx = x - b.x, dz = z - b.z, lx = dx * b.ax + dz * b.az, lz = -dx * b.az + dz * b.ax;
        const ex = Math.max(Math.abs(lx) - b.hw, 0), ez = Math.max(Math.abs(lz) - b.hd, 0), d = Math.hypot(ex, ez);
        if (d >= r - 1e-5) continue;
        let nx, nz, push;
        if (d > 1e-6) { nx = ex * Math.sign(lx) / d; nz = ez * Math.sign(lz) / d; push = r - d; }
        else if (b.hw - Math.abs(lx) < b.hd - Math.abs(lz)) { nx = Math.sign(lx) || 1; nz = 0; push = r + b.hw - Math.abs(lx); }
        else { nx = 0; nz = Math.sign(lz) || 1; push = r + b.hd - Math.abs(lz); }
        x += (nx * b.ax - nz * b.az) * push; z += (nx * b.az + nz * b.ax) * push; changed = true;
      }
      if (!changed) break;
    }
    return [x, z];
  }
  const piers = TOWN.hb.piers, decks = piers.concat(TOWN.hb.decks || []);
  const onPier = (x, z, pad = 0) => { for (const p of decks) { const dx = x - p.x, dz = z - p.z, u = dx * p.dx + dz * p.dz, v = -dx * p.dz + dz * p.dx; if (u > -1.5 - pad && u < p.len + pad && Math.abs(v) < p.wid / 2 + pad) return p; } return null; };
  const groundY = (x, z) => { const p = onPier(x, z); return p ? Math.max(p.y, W.H(x, z)) : W.H(x, z); };
  const canStand = (x, z) => inBounds(x, z, WALK_RADIUS) &&
    !(W.H(x, z) < -0.3 && !onPier(x, z)) &&
    !nearby(x, z)?.some(b => overlap(x, z, b, WALK_RADIUS));

  // Prefer nearby dry, collision-free decks/shore instead of teleporting into
  // a wall or a building when leaving a boat or recovering an invalid save.
  function landingNear(cx, cz, minR = 2, maxR = 9) {
    let best = null, bd = Infinity;
    for (let r = minR; r <= maxR; r += 1.5) for (let a = 0; a < 24; a++) {
      const x = cx + Math.cos(a * Math.PI / 12) * r, z = cz + Math.sin(a * Math.PI / 12) * r, deck = onPier(x, z);
      if ((!deck && W.H(x, z) <= 0.4) || groundY(x, z) <= 0.35 || !canStand(x, z)) continue;
      const score = r - (deck ? 1.5 : 0);
      if (score < bd) { best = [x, z]; bd = score; }
    }
    return best;
  }

  // -------------------------------------------------------------------------------- boats
  const boats = [];
  let rowCount = 0;
  function registerBoat(b) {
    if (b.kind === "row") { b.id = "row-" + rowCount++; b.home = { x: b.x, z: b.z, yaw: b.yaw }; }
    boats.push(b);
  }
  const seaState = { y: 0, sx: 0, sz: 0, depth: 0 };
  function placeBoat(kind, pier, along, side, yaw0) {
    const b = makeBoat(kind, townMat); scene.add(b);
    const off = pier.wid / 2 + (kind === "cog" ? 4.4 : kind === "fish" ? 2.9 : 2.3), px = pier.x + pier.dx * along - pier.dz * off * side, pz = pier.z + pier.dz * along + pier.dx * off * side;
    const o = { obj: b, kind, x: px, z: pz, yaw: Math.atan2(pier.dz, pier.dx) + (yaw0 || 0), vx: 0, vz: 0, om: 0, stroke: 0, phase: 0, info: b.userData.info, oars: [] };
    if (kind === "row") for (const s of [-1, 1]) { const oar = makeOar(townMat); b.add(oar); o.oars.push({ m: oar, s }); }
    registerBoat(o); return o;
  }
  const pa = piers[0] || { x: 90, z: 70, dx: 0.6, dz: 0.8, len: 24, wid: 3.2, y: 1.3 };
  const myBoat = placeBoat("row", pa, pa.len * 0.55, 1, 0);
  if (piers[1]) { placeBoat("fish", piers[1], piers[1].len * 0.6, 1, 0); placeBoat("row", piers[1], piers[1].len * 0.25, -1, 0.1); }
  if (piers[2]) { placeBoat("fish", piers[2], piers[2].len * 0.5, -1, 0); placeBoat("cog", piers[2], piers[2].len * 0.85, 1, 0); }
  if (piers[3]) { placeBoat("fish", piers[3], piers[3].len * 0.7, 1, 0.05); placeBoat("cog", piers[3], piers[3].len * 0.8, -1, 0); }   // a second cog on the far pier

  // more boats moored along the inner face of the southern mole, plus rowing boats hauled up on the beach
  {
    const mole = (TOWN.hb.decks || []).slice(piers.length), cen = W.harbour.centre;
    for (const [frac, kind] of [[0.22, "fish"], [0.4, "fish"], [0.56, "row"], [0.7, "fish"]]) {
      const d = mole[Math.floor(mole.length * 0.6 * frac * 1.4)]; if (!d) continue;
      const mx = d.x + d.dx * d.len * 0.5, mz = d.z + d.dz * d.len * 0.5; let nx = -d.dz, nz = d.dx; if ((cen[0] - mx) * nx + (cen[1] - mz) * nz < 0) { nx = -nx; nz = -nz; }
      const off = d.wid / 2 + (kind === "fish" ? 3.2 : 2.5), b = makeBoat(kind, townMat); scene.add(b);
      const o = { obj: b, kind, x: mx + nx * off, z: mz + nz * off, yaw: Math.atan2(d.dz, d.dx), vx: 0, vz: 0, om: 0, stroke: 0, phase: 0, info: b.userData.info, oars: [] };
      if (kind === "row") for (const s of [-1, 1]) { const oar = makeOar(townMat); b.add(oar); o.oars.push({ m: oar, s }); }
      registerBoat(o);
    }
    for (const bp of TOWN.hb.beached || []) { const b = makeBoat("row", townMat); b.position.set(bp.x, W.H(bp.x, bp.z) + 0.28, bp.z); b.rotation.y = -bp.yaw; b.rotateZ(0.12); scene.add(b); }
  }
  let lastBoat = myBoat;
  function boatWater(px, pz) { return inBounds(px, pz) && W.H(px, pz) < -0.45 && !onPier(px, pz, 0.1); }
  function boatFits(b, x, z, yaw) {
    const c = Math.cos(yaw), s = Math.sin(yaw), halfL = b.info.length * 0.5, halfB = b.info.beam * 0.5;
    for (const [u, v] of HULL_SAMPLES) {
      if (!boatWater(x + c * u * halfL - s * v * halfB, z + s * u * halfL + c * v * halfB)) return false;
    }
    return true;
  }
  // one cog cruises slowly around the bay (a fixed route over open water, not the player's boat); it never blocks the harbour
  const cruiser = boats.find(b => b.kind === "cog" && b !== myBoat);
  const CRUISE = { x: 150, z: 130, r: 70, w: 0.012 };   // route centre / radius (m) / angular speed (rad/s)
  let cruiseA = 0;
  function cruiseStep(dt) {
    if (!cruiser) return; cruiseA += dt * CRUISE.w;
    const nx = CRUISE.x + Math.cos(cruiseA) * CRUISE.r, nz = CRUISE.z + Math.sin(cruiseA) * CRUISE.r;
    if (!boatWater(nx, nz) || W.coastS(nx, nz) < 6) return;   // keep off the shore and the moles
    cruiser.yaw = Math.atan2(Math.cos(cruiseA), -Math.sin(cruiseA)); cruiser.x = nx; cruiser.z = nz; cruiser.vx = cruiser.vz = cruiser.om = 0;
  }
  function updateBoats(dt, time, sea) {
    cruiseStep(dt);
    for (const b of boats) {
      const player = b === G.boat && G.mode === "boat";
      if (b === cruiser) { const sc = seaAt(W, b.x, b.z, time, sea, seaState); b.obj.position.set(b.x, sc.y * 0.5 + 0.3, b.z); b.obj.rotation.set(0, 0, 0); b.obj.rotation.y = -b.yaw; continue; }
      if (player) {
        const fwd = (keys.has("w") || keys.has("arrowup") ? 1 : 0) - (keys.has("s") || keys.has("arrowdown") ? 1 : 0);
        const turn = clamp((keys.has("d") || keys.has("arrowright") ? 1 : 0) - (keys.has("a") || keys.has("arrowleft") ? 1 : 0) + ctx.touch.mx + ctx.touch.turn, -1, 1);
        const f = clamp(fwd - ctx.touch.my, -1, 1); b.stroke += dt * (Math.abs(f) > 0.1 ? 1 / 1.5 : 0); if (Math.abs(f) > 0.1 && Math.floor(b.stroke * 2) !== Math.floor((b.stroke - dt / 1.5) * 2)) ambience.tick("splash");
        const pulse = Math.max(0, Math.sin(b.stroke * Math.PI * 2)) ** 1.5, thrust = Math.sign(f) * (Math.abs(f) > 0.1 ? 1 : 0) * (0.5 + 2.8 * pulse), cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
        b.vx += cy * thrust * dt; b.vz += sy * thrust * dt; b.om += turn * 1.1 * dt * 1.6;
        if (Math.abs(f) < 0.1 && Math.abs(turn) > 0.1) { b.vx += cy * 0.4 * dt; b.vz += sy * 0.4 * dt; }
      }
      const sp = Math.hypot(b.vx, b.vz), drag = 0.9 + sp * 0.45; b.vx -= b.vx * drag * dt; b.vz -= b.vz * drag * dt; b.om -= b.om * 2.2 * dt;
      // sideways slip damping
      const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw), lat = -b.vx * sy + b.vz * cy; b.vx -= -sy * lat * 3.0 * dt; b.vz -= cy * lat * 3.0 * dt;
      if (sp > 0.001 || Math.abs(b.om) > 0.001) {
        const nx = b.x + b.vx * dt, nz = b.z + b.vz * dt, ny = b.yaw + b.om * dt;
        if (boatFits(b, nx, nz, ny)) { b.x = nx; b.z = nz; b.yaw = ny; }
        else { b.vx *= -0.3; b.vz *= -0.3; b.om *= -0.3; }
      }
      const s = seaAt(W, b.x, b.z, time, sea, seaState); const mooredBob = b.kind === "cog" ? 0.5 : 1;
      b.obj.position.set(b.x, s.y * mooredBob + (b.kind === "row" ? 0.12 : b.kind === "fish" ? 0.18 : 0.3), b.z);
      const slopeF = (s.sx * Math.cos(b.yaw) + s.sz * Math.sin(b.yaw)), slopeS = (-s.sx * Math.sin(b.yaw) + s.sz * Math.cos(b.yaw));
      b.obj.rotation.set(0, 0, 0); b.obj.rotation.y = -b.yaw; b.obj.rotateZ(Math.atan(slopeF) * 0.7 * mooredBob); b.obj.rotateX(-Math.atan(slopeS) * 0.7 * mooredBob);
      if (b.kind === "row") for (const o of b.oars) {
        const sw = player ? Math.sin(b.stroke * Math.PI * 2) : 0, lock = b.info.oarLocks[o.s < 0 ? 0 : 1];
        o.m.position.set(lock[0], lock[1], lock[2]);
        o.m.rotation.set(0, -o.s * Math.PI / 2 + sw * 0.55 * o.s, player ? (sw > 0 ? -0.35 : 0.1) : 0.12, "YXZ");
      }
    }
  }
  // -------------------------------------------------------------------------------- rod, line, bobber
  const rodMat = litMat({ color: 0x2a1c10, roughness: 0.55 }, "rod"), redMat = litMat({ color: 0xd8321e, roughness: 0.4 }, "bobR"), whiteMat = litMat({ color: 0xeeeeee, roughness: 0.4 }, "bobW");
  const rod = new THREE.Group(); camera.add(rod); scene.add(camera);
  { const g = new THREE.CylinderGeometry(0.006, 0.014, 1.5, 6); g.translate(0, 0.75, 0); g.rotateX(-Math.PI / 2 * 0.0); const m = new THREE.Mesh(g, rodMat); m.rotation.x = Math.PI / 2 * 0.0; rod.add(m); m.rotation.set(-1.15, 0, -0.25); m.position.set(0.0, 0, 0); rod.position.set(0.26, -0.3, -0.45); rod.visible = false; rod.userData.tip = new THREE.Vector3(); }
  const bobber = new THREE.Group(); { const a = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), redMat), b = new THREE.Mesh(new THREE.SphereGeometry(0.045, 12, 8, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), whiteMat); bobber.add(a, b); const st = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.14, 4), rodMat); st.position.y = 0.08; bobber.add(st); bobber.visible = false; scene.add(bobber); }
  const lineGeo = new THREE.BufferGeometry().setFromPoints(Array.from({ length: 14 }, () => new THREE.Vector3())), line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xe9e6dc, transparent: true, opacity: 0.55 })); line.frustumCulled = false; line.visible = false; scene.add(line);
  const F = { state: "off", t: 0, charge: 0, bx: 0, bz: 0, vx: 0, vz: 0, by: 0, flight: 0, wait: 0, fish: null, prog: 0, tens: 0.5, pull: 0, caught: [], last: null };
  const tipWorld = new THREE.Vector3();
  function rodTip() { rod.updateWorldMatrix(true, true); return rod.children[0].localToWorld(tipWorld.set(0, 1.5, 0)); }
  function hint(msg) { if (msg) { ui.hint.textContent = msg; ui.hint.classList.add("on"); } else ui.hint.classList.remove("on"); }
  function pickFish(depth, night, o = {}) {   // o overrides season / hour / rain for odds tests
    const s = o.season ?? calendar().season, h = o.hour ?? G.hour, dusk = (h > 4.5 && h < 8.5) || (h > 16 && h < 21), rainy = o.rainy ?? (weather.key === "rain" || weather.key === "storm");
    const cand = FISH.filter(f => depth >= f.depth[0] && depth <= f.depth[1] && !(s === 3 && f.season[3] < 0.25));
    const wOf = f => f.w * (night ? f.night : 1) * f.season[s] * (dusk && (f.id === "herring" || f.id === "mackerel") ? 1.3 : 1) * (rainy && f.id === "eel" ? 1.5 : 1);
    const w = cand.map(wOf), tot = w.reduce((a, b) => a + b, 0);
    if (!(tot > 0)) return null;
    let r = rnd() * tot;
    for (let i = 0; i < cand.length; i++) { r -= w[i]; if (r < 0) return cand[i]; }
    return null;
  }
  function showCatch(f, len) {
    el("cn").textContent = f.n + "  ·  " + f.e; el("cl").textContent = "體長 " + len.toFixed(0) + " cm　重量 " + (len ** 3 * 0.000009 * (f.e === "Eel" ? 0.5 : 1)).toFixed(1) + " kg"; el("cx").textContent = "第 " + Math.max(F.caught.length, Object.values(G.dex).reduce((n, d) => Math.min(Number.MAX_SAFE_INTEGER, n + d.count), 0)) + " 條 · " + (len > f.len[1] * 0.9 ? "大物！" : "漂亮的一條");
    el("cs").innerHTML = `<g fill="${f.col}"><path d="M14 23 C45 3 105 3 148 23 C105 43 45 43 14 23Z"/><path d="M148 23 L186 5 L178 23 L186 41Z"/></g><circle cx="42" cy="19" r="3" fill="#111"/><path d="M60 8 C90 -2 110 6 118 14 C95 12 78 12 60 8Z" fill="${f.col}" opacity=".8"/>`;
    ui.catchBox.classList.add("on"); clearTimeout(showCatch.t); showCatch.t = setTimeout(() => ui.catchBox.classList.remove("on"), 5500);
    updateCatchLog();
  }
  function updateCatchLog() {
    const rows = F.caught.slice(-4).reverse(), nodes = [];
    rows.forEach((c, i) => { if (i) nodes.push(document.createElement("br")); nodes.push(document.createTextNode(c.n + " " + c.len.toFixed(0) + "cm")); });
    ui.log.replaceChildren(...nodes);
  }
  function cast() {
    const dir = new THREE.Vector3(); camera.getWorldDirection(dir); const power = 6 + 16 * F.charge; const h = Math.hypot(dir.x, dir.z) || 1;
    const t0 = rodTip(); F.bx = t0.x; F.bz = t0.z; F.by = t0.y; F.vx = dir.x / h * power * 0.9; F.vz = dir.z / h * power * 0.9; F.vy = 4.5 + Math.max(0, dir.y) * 6 + F.charge * 3; F.state = "flight"; bobber.visible = true; line.visible = true; F.t = 0;
  }
  function reelIn(fail) {
    F.state = "ready"; F.fish = null; F.charge = 0; F.t = 0; F.bite = 0; F.prog = 0;
    bobber.visible = false; line.visible = false; ui.tension.style.display = ui.prog.style.display = "none"; if (fail) hint(fail);
  }
  let pointerDown = false, pointerWas = false, actionDown = false, actionPressed = false, actionReleased = false;
  function recordAction() {
    const down = pointerDown || keys.has(" ") || ctx.touch.act;
    if (down && !actionDown) actionPressed = true;
    if (!down && actionDown) actionReleased = true;
    actionDown = down;
  }
  function updateFishing(dt, time, sea) {
    const tip = rod.visible ? rodTip() : null;
    const down = pointerDown || keys.has(" ") || ctx.touch.act;
    const pressed = actionPressed || (down && !pointerWas), released = actionReleased || (!down && pointerWas);
    pointerWas = actionDown = down; actionPressed = actionReleased = false;
    if (F.state === "off") return;
    if (F.state === "ready") {
      hint("按住滑鼠左鍵／空白蓄力，放開拋竿");
      if (pressed) { F.state = "charge"; F.charge = 0; if (released && !down) cast(); }
    }
    else if (F.state === "charge") { F.charge = Math.min(1, F.charge + dt * 0.9); hint("蓄力 " + Math.round(F.charge * 100) + "%　放開拋竿"); if (released && !down) cast(); }
    else if (F.state === "flight") {
      F.vy -= 9.8 * dt; F.bx += F.vx * dt; F.bz += F.vz * dt; F.by += F.vy * dt; F.vx *= 1 - 0.2 * dt; F.vz *= 1 - 0.2 * dt;
      const s = seaAt(W, F.bx, F.bz, time, sea, seaState), gy = Math.max(W.H(F.bx, F.bz), onPier(F.bx, F.bz) ? onPier(F.bx, F.bz).y : -99);
      if (F.by < s.y + 0.04 && W.H(F.bx, F.bz) < -0.5 && !onPier(F.bx, F.bz)) { F.state = "wait"; F.t = 0; F.wait = 3 + rnd() * 7 * (weather.key === "rain" ? 0.7 : 1); F.depth = s.depth; ambience.tick("splash"); }
      else if (F.by < gy || F.t > 4) { reelIn("沒有落在水裡，再試一次"); }
      F.t += dt;
    } else if (F.state === "wait") {
      F.t += dt; hint(F.t < F.wait ? "等待魚上鉤…（點擊收線）" : "有魚！快點擊！"); if (pressed && F.t < F.wait) reelIn("太早收線了");
      if (F.state === "wait" && F.t >= F.wait && !F.fish) {
        const night = sky.state.nightness > 0.5; F.fish = pickFish(F.depth, night);
        if (!F.fish) { reelIn("這片水域目前沒有適合的魚，換個位置試試"); return; }
        F.len = lerp(F.fish.len[0], F.fish.len[1], Math.pow(rnd(), 1.6)); F.bite = 0; ambience.tick("splash");
      }
      if (F.fish) { F.bite += dt; if (pressed) { F.state = "reel"; F.prog = 0.15; F.tens = 0.5; F.pull = 0; F.fishPos = 0; } else if (F.bite > 1.6) { F.fish = null; reelIn("魚跑掉了"); } }
    } else if (F.state === "reel") {
      const strength = (F.len / 100) * 0.9 + 0.35; F.pull = lerp(F.pull, (Math.sin(time * (1.6 + strength)) * 0.5 + 0.5 + Math.sin(time * 5.1 + 1.0) * 0.25) * strength, 0.05);
      const reeling = down ? 1 : 0; F.tens = clamp(F.tens + (F.pull * 0.9 + reeling * 0.55 - 0.45) * dt * 1.5, 0, 1);
      const good = F.tens > 0.3 && F.tens < 0.72; F.prog += (good ? (reeling ? 0.22 : 0.0) : -0.12) * dt * (1.2 - strength * 0.3); F.prog = clamp(F.prog, 0, 1);
      ui.tension.style.display = ui.prog.style.display = "block"; ui.tension.lastElementChild.style.left = (F.tens * 100) + "%"; ui.prog.firstElementChild.style.width = (F.prog * 100) + "%";
      hint(F.tens > 0.72 ? "線太緊了，放鬆！" : F.tens < 0.3 ? "線太鬆，快收！" : "保持綠區，按住收線");
      if (F.tens >= 0.999 || F.prog <= 0) { F.fish = null; reelIn("線斷了／魚脫鉤了"); }
      else if (F.prog >= 1) {
        const f = F.fish, len = F.len;
        F.caught.push({ n: f.n, id: f.id, len }); if (F.caught.length > 300) F.caught.shift();
        const dx = G.dex[f.id] || (G.dex[f.id] = { count: 0, max: 0 }); dx.count = Math.min(Number.MAX_SAFE_INTEGER, dx.count + 1); dx.max = Math.max(dx.max, len);
        reelIn(); showCatch(f, len); ambience.tick("splash"); hint("");
        if (INV.add("fish_" + f.id, 1) === 0) toast("魚籠已滿，已放生這條魚（圖鑑仍有紀錄）");
      }
      const k = F.prog; F.bx = lerp(F.bx, tip.x, dt * 0.35 * k); F.bz = lerp(F.bz, tip.z, dt * 0.35 * k);
    }
    // bobber on water + line
    if (F.state === "wait" || F.state === "reel") {
      const s = seaAt(W, F.bx, F.bz, time, sea, seaState); let dip = 0; if (F.fish && F.state === "wait") dip = -0.06 - Math.abs(Math.sin(time * 30)) * 0.03; if (F.state === "reel") dip = Math.sin(time * 14) * 0.03;
      bobber.position.set(F.bx, s.y + 0.02 + dip, F.bz); bobber.rotation.set(s.sz * 0.5, 0, -s.sx * 0.5);
    } else if (F.state === "flight") bobber.position.set(F.bx, F.by, F.bz);
    if (line.visible && tip) {
      const p = lineGeo.attributes.position, a = tip, b = bobber.position, slack = F.state === "reel" ? 0.1 : F.state === "wait" ? 0.45 : 0.9;
      for (let i = 0; i < 14; i++) { const t = i / 13; p.setXYZ(i, lerp(a.x, b.x, t), lerp(a.y, b.y, t) - Math.sin(Math.PI * t) * slack * (F.state === "flight" ? 0.3 : 1) * Math.min(1, Math.hypot(b.x - a.x, b.z - a.z) / 8 + 0.2), lerp(a.z, b.z, t)); } p.needsUpdate = true;
    }
  }
  // inventory / market and farm
  const INV = createInventory({ G, toast, onPause: resetInput });
  const FARM = createFarm({ W, scene, csm, G, inv: INV, toast, calendar, wellPos: ctx.TOWN && ctx.TOWN.lm && ctx.TOWN.lm.well ? { x: ctx.TOWN.lm.well.x, z: ctx.TOWN.lm.well.z } : null });
  function toggleRod() {
    if (G.mode === "walk" || G.mode === "boat") { rod.visible = !rod.visible; if (!rod.visible) { reelIn(); F.state = "off"; hint(""); } else { F.state = "ready"; tip("rod"); } }
  }

  // -------------------------------------------------------------------------------- input
  const touch = { mx: 0, my: 0, lx: 0, ly: 0, act: false, turn: 0, active: false };
  ctx.touch = touch;
  // just-in-time tips: each shows once (remembered in localStorage), as a short toast, the first time the situation arises
  const TIPS = (() => {
    try { const parsed = JSON.parse(localStorage.getItem("aldric.tips") || "{}"); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {}; }
    catch (_) { return {}; }
  })();
  const TIP_TEXT = { move: "", look: "", rod: "按住左鍵／「釣魚」鈕蓄力，放開拋竿；有魚時快速點擊，並讓張力維持在綠區", farm: "農地：先翻土，再播種、澆水，等作物成熟後收成（E／互動鈕；長按切換工具）", boat: "靠近船按 E 上船；用 WASD 划槳，靠岸或碼頭再按 E 下船", bag: "按 I 開背包：賣魚、賣作物、買種子", save: "遊戲每 30 秒自動存檔；也可在選單手動存檔或匯出檔案" };
  function tip(id, msg) { if (TIPS[id]) return; TIPS[id] = 1; try { localStorage.setItem("aldric.tips", JSON.stringify(TIPS)); } catch (e) { /* private mode */ } const t = msg || TIP_TEXT[id]; if (!t) return; const n = document.getElementById("toast"); n.textContent = t; n.classList.add("on"); clearTimeout(tip.t); tip.t = setTimeout(() => n.classList.remove("on"), 5500); }
  ctx.tip = tip;
  const isTouch = matchMedia("(pointer:coarse)").matches || "ontouchstart" in window; if (isTouch) document.body.classList.add("touch");
  const active = () => G.started && !G.paused;
  let mouseId = null, actId = null, useId = null, useTimer = null;
  function clearStick() {
    touch.stickId = null; touch.mx = touch.my = touch.turn = 0;
    const st = el("stick"); st.firstElementChild.style.transform = ""; st.style.left = st.style.top = st.style.bottom = "";
  }
  function resetInput() {
    keys.clear(); G.sprint = false; P.vx = P.vz = 0;
    pointerDown = pointerWas = actionDown = actionPressed = actionReleased = false;
    mouseId = actId = useId = null; touch.lookId = null; touch.act = false; clearStick();
    clearTimeout(useTimer); useTimer = null;
    if (F.state === "charge") reelIn();
  }
  function capture(node, id) { try { node.setPointerCapture?.(id); } catch (_) { /* pointer already ended */ } }
  function editable(e) { return !!e.target?.closest?.("input, textarea, select, [contenteditable]:not([contenteditable=false])"); }
  addEventListener("keydown", e => {
    if (!G.started || e.ctrlKey || e.metaKey || e.altKey || editable(e)) return;
    const k = inputKey(e);
    if (k === "escape" && INV.isOpen()) {
      if (!e.repeat) INV.close();
      e.preventDefault(); e.stopImmediatePropagation(); return;
    }
    if (k === "i") { if (!e.repeat) INV.toggle(); return; }
    if (!active() || (k === " " && e.target?.closest?.("button, [role=button]"))) return;
    if (k === " " || k.startsWith("arrow")) e.preventDefault();
    // Continuous movement uses held keys. Discrete interactions fire only on a new press.
    if (k === "w" || k === "a" || k === "s" || k === "d" || k.startsWith("arrow") || k === "shift" || k === " ") {
      keys.add(k); if (k === "shift") G.sprint = true; recordAction(); return;
    }
    if (e.repeat || keys.has(k)) return; keys.add(k);
    if (k === "e") interact(); if (k === "f") toggleRod(); if (k === "t") cycleTime(); if (k === "r") cycleWeather(); if (k === "m") { ambience.setMuted(!ambience.muted); }
    if (k === "g") FARM.cycleSeed();
    if (k >= "1" && k <= "4") FARM.setTool(["hoe", "seed", "bucket", "sickle"][+k - 1]);
    if (k === "q") ctx.cycleQuality?.(); if (k === "p") ctx.photo?.();
  });
  addEventListener("keyup", e => { const k = inputKey(e); keys.delete(k); if (k === "shift") G.sprint = false; recordAction(); });
  canvas.addEventListener("pointerdown", e => {
    if (!active()) return;
    if (e.pointerType === "mouse") {
      if (e.button !== 0 || mouseId != null) return;
      mouseId = e.pointerId; pointerDown = true; recordAction();
      // If lock is denied, a held drag still permits mouse-look; later clicks can retry.
      if (document.pointerLockElement !== canvas) {
        try { const pending = canvas.requestPointerLock?.(); pending?.catch?.(() => {}); } catch (_) { /* browser denied lock */ }
      }
    } else if (e.clientX < innerWidth * 0.45 && e.clientY > innerHeight * 0.3 && touch.stickId == null) {
      const st = el("stick"); st.style.left = Math.max(8, e.clientX - 60) + "px"; st.style.top = Math.max(8, e.clientY - 60) + "px"; st.style.bottom = "auto";
      touch.stickId = e.pointerId; capture(canvas, e.pointerId); tip("move", "");
    } else if (touch.lookId == null) { touch.lookId = e.pointerId; touch.lx = e.clientX; touch.ly = e.clientY; capture(canvas, e.pointerId); tip("look", ""); }
  });
  function endPointer(e, canceled) {
    const id = e.pointerId, actionPointer = id === mouseId || id === actId;
    if (id === mouseId) { mouseId = null; pointerDown = false; if (canceled && F.state === "charge") reelIn(); recordAction(); }
    if (id === touch.lookId) touch.lookId = null;
    if (id === touch.stickId) clearStick();
    if (id === actId) { actId = null; touch.act = false; if (canceled && F.state === "charge") reelIn(); recordAction(); }
    if (id === useId) {
      useId = null; const tap = useTimer !== null; clearTimeout(useTimer); useTimer = null;
      if (tap && !canceled && active()) interact();
    }
    if (canceled && actionPointer) { actionPressed = false; actionReleased = false; pointerWas = actionDown; }
  }
  addEventListener("pointerup", e => endPointer(e, false));
  addEventListener("pointercancel", e => endPointer(e, true));
  addEventListener("lostpointercapture", e => endPointer(e, true));
  addEventListener("pointermove", e => {
    if (!active()) return;
    if (e.pointerType === "mouse") {
      if (document.pointerLockElement === canvas || (pointerDown && e.pointerId === mouseId)) {
        G.yaw -= e.movementX * 0.0022; G.pitch = clamp(G.pitch - e.movementY * 0.0022, -1.4, 1.3);
      }
    } else if (e.pointerId === touch.lookId) {
      G.yaw -= (e.clientX - touch.lx) * 0.005; G.pitch = clamp(G.pitch - (e.clientY - touch.ly) * 0.005, -1.4, 1.3);
      touch.lx = e.clientX; touch.ly = e.clientY;
    } else if (e.pointerId === touch.stickId) {
      const r = el("stick").getBoundingClientRect(), dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2), l = Math.hypot(dx, dy), m = Math.min(1, l / 52);
      touch.mx = dx / (l || 1) * m; touch.my = dy / (l || 1) * m;
      el("stick").firstElementChild.style.transform = `translate(${touch.mx * 44}px,${touch.my * 44}px)`;
    }
  });
  el("stick").addEventListener("pointerdown", e => {
    e.stopPropagation(); if (!active() || touch.stickId != null) return; touch.stickId = e.pointerId; capture(el("stick"), e.pointerId);
  });
  el("bAct").addEventListener("pointerdown", e => {
    e.stopPropagation(); if (!active() || actId != null) return;
    if (F.state === "off") toggleRod(); actId = e.pointerId; touch.act = true; capture(el("bAct"), e.pointerId); recordAction();
  });
  // A cancelled long-press must not switch tools or act after a pause/background transition.
  const tools = ["hoe", "seed", "bucket", "sickle"];
  el("bUse").addEventListener("pointerdown", e => {
    e.stopPropagation(); if (!active() || useId != null) return;
    useId = e.pointerId; capture(el("bUse"), e.pointerId);
    useTimer = setTimeout(() => { useTimer = null; if (active() && useId != null) FARM.setTool(tools[(tools.indexOf(G.tool) + 1) % tools.length]); }, 500);
  });
  el("bInv").addEventListener("pointerdown", e => { e.stopPropagation(); if (G.started) INV.toggle(); });
  el("bSeed").addEventListener("pointerdown", e => { e.stopPropagation(); if (active()) FARM.cycleSeed(); });
  el("bWx").addEventListener("pointerdown", e => { e.stopPropagation(); if (active()) cycleWeather(); });
  el("bTm").addEventListener("pointerdown", e => { e.stopPropagation(); if (active()) cycleTime(); });
  document.addEventListener("pointerlockchange", () => {
    const wasLocked = G.locked; G.locked = document.pointerLockElement === canvas;
    if (wasLocked && !G.locked) resetInput();
  });
  addEventListener("blur", resetInput);
  addEventListener("pagehide", resetInput);
  document.addEventListener("visibilitychange", () => { if (document.hidden) resetInput(); });
  function cycleWeather() { const n = weather.next(); ui.wx.textContent = n; }
  function cycleTime() { const h = G.hour, order = [6.2, 12, 17.6, 22.5], nx = order.find(o => o > h + 0.05); if (nx === undefined) { G.hour = order[0]; G.dayCount++; } else G.hour = nx; }
  function nearBoat() { let best = null, bd = 1e9; for (const b of boats) { if (b.kind !== "row") continue; const d = Math.hypot(b.x - P.x, b.z - P.z); if (d < bd) { bd = d; best = b; } } return bd < 5 ? best : null; }
  function interact() {
    if (G.mode === "walk" && FARM.use(P.x, P.z)) return;
    if (G.mode === "walk") {
      const b = nearBoat();
      if (b) { G.boat = lastBoat = b; G.mode = "boat"; G.yaw = Math.atan2(-Math.cos(b.yaw), -Math.sin(b.yaw)); G.pitch = -0.12; P.x = b.x; P.z = b.z; P.vx = P.vz = 0; if (F.state !== "off") reelIn(); resetInput(); hint("划船：W/S 前進後退，A/D 轉向；E 靠岸下船"); }
    } else if (G.mode === "boat") {
      const b = G.boat, best = landingNear(b.x, b.z);
      if (best) {
        P.x = best[0]; P.z = best[1]; P.y = groundY(P.x, P.z); P.vx = P.vz = 0; G.mode = "walk"; G.boat = null;
        if (F.state !== "off") reelIn(); resetInput(); b.vx = b.vz = b.om = 0;
      } else hint("靠近安全的碼頭或岸邊才能下船");
    }
  }

  // -------------------------------------------------------------------------------- per-frame
  let lastHour = Math.floor(G.hour), hintT = 0;
  const boatCamera = new THREE.Vector3();
  function update(dt, time, sea) {
    if (!G.started) { updateBoats(dt, time, sea); return; }   // boats must sit on the water (and bob) during the intro / still shots too, not at the world origin
    if (G.paused) return;
    G.hour += dt * G.tspeed;
    if (G.hour >= 24) { G.dayCount += Math.floor(G.hour / 24); G.hour %= 24; }
    const hh = Math.floor(G.hour); if (hh !== lastHour) { lastHour = hh; ambience.bell(1); }
    // Update the actual hull before placing the seat camera; this also ensures
    // the snapshot's player coordinates and selected boat are from the same frame.
    const boatYaw = G.mode === "boat" ? G.boat.yaw : null;
    updateBoats(dt, time, sea);
    if (boatYaw !== null) G.yaw -= G.boat.yaw - boatYaw;
    const mx = ((keys.has("d") || keys.has("arrowright") ? 1 : 0) - (keys.has("a") || keys.has("arrowleft") ? 1 : 0)) + touch.mx, mz = ((keys.has("s") || keys.has("arrowdown") ? 1 : 0) - (keys.has("w") || keys.has("arrowup") ? 1 : 0)) + touch.my;
    if (G.mode === "walk") {
      const sp = (G.sprint ? 7.2 : 4.1) * (F.state === "charge" ? 0.5 : 1) * (F.state === "reel" ? 0.0 : 1), cy = Math.cos(G.yaw), sy = Math.sin(G.yaw);
      const l = Math.hypot(mx, mz);
      const nx = l > 0.01 ? (mx * cy + mz * sy) / Math.max(1, l) : 0, nz = l > 0.01 ? (-mx * sy + mz * cy) / Math.max(1, l) : 0;
      P.vx = lerp(P.vx, nx * sp, 1 - Math.exp(-dt * 10)); P.vz = lerp(P.vz, nz * sp, 1 - Math.exp(-dt * 10));
      let tx = P.x + P.vx * dt, tz = P.z + P.vz * dt;
      if (!inBounds(tx, tz, WALK_RADIUS)) tip("boundary", "已到目前開放探索的邊界");
      [tx, tz] = pushOut(tx, tz, WALK_RADIUS);
      if (!canStand(tx, tz)) { tx = P.x; tz = P.z; P.vx = P.vz = 0; }
      const onP = onPier(tx, tz);
      const moved = Math.hypot(tx - P.x, tz - P.z); P.x = tx; P.z = tz; P.y = lerp(P.y, groundY(P.x, P.z), 1 - Math.exp(-dt * 18));
      G.stepDist += moved; if (G.stepDist > (G.sprint ? 2.2 : 1.6)) { G.stepDist = 0; const m = onP ? "wood" : W.grid.maskRoad[0] !== undefined && roadAt(P.x, P.z) ? "cobble" : "grass"; ambience.tick(m); }
      G.bob += moved * 3.4; const bobY = Math.sin(G.bob) * 0.035 * Math.min(1, dt > 0 ? moved / dt / 3 : 0);
      camera.position.set(P.x, P.y + 1.68 + bobY, P.z);
    } else if (G.mode === "boat") {
      const b = G.boat, s = b.info.seat; b.obj.localToWorld(boatCamera.set(s[0], s[1] + 1.05, s[2])); camera.position.copy(boatCamera); P.x = b.x; P.z = b.z;
    }
    camera.rotation.order = "YXZ"; camera.rotation.set(G.pitch, G.yaw, 0);
    updateFishing(dt, time, sea); FARM.update(dt, weather.key);
    if (F.state === "off" && G.mode === "walk") {
      const b = nearBoat();
      if ((hintT -= dt) < 0) { hintT = 0.25; const fh = !b && G.mode === "walk" && FARM.hintFor(P.x, P.z); if (b) tip("boat"); else if (fh) tip("farm"); hint(b ? "按 E 上船" : fh || ""); }
    }
    const h = G.hour, hhh = Math.floor(h), mm = Math.floor((h - hhh) * 60); ui.wx.textContent = weather.target.name; { const cal = calendar(); ui.clock.textContent = cal.seasonName + "・第" + cal.day + "日 " + String(hhh).padStart(2, "0") + ":" + String(mm).padStart(2, "0"); }
    const d = Math.hypot(P.x + 24, P.z + 6); ui.where.textContent = G.mode === "boat" ? "海灣" : onPier(P.x, P.z) ? "碼頭" : W.coastS(P.x, P.z) > -30 ? "港口" : Math.hypot(P.x - W.square.x, P.z - W.square.z) < 35 ? "市集廣場" : d < 135 ? "城內" : "城外";
    document.body.classList.toggle("tool-cross", !!rod.visible);
    ui.where.textContent += "　· 工具：" + { hoe: "鋤頭", seed: "種子袋", bucket: "水桶" + (G.water ? "(" + G.water + ")" : ""), sickle: "鐮刀" }[G.tool || "hoe"];
  }
  const roadAt = (x, z) => W.roadDistAt(x, z) < 0.3;
  function collect() {
    const b = G.boat || lastBoat;
    return { v: 1, clock: { hour: G.hour, dayCount: G.dayCount }, weather: weather.key, player: { x: P.x, z: P.z, yaw: G.yaw, pitch: G.pitch, mode: G.mode }, boat: { id: b.id, x: b.x, z: b.z, yaw: b.yaw }, inv: G.inv, farm: G.farm, dex: G.dex, tool: G.tool, water: G.water, fish: F.caught.slice(-300) };
  }
  function safeWalkPosition(x, z) {
    if (canStand(x, z)) return [x, z];
    // The raw construction default (60,40) was already inside a stone house.
    // The actual mainline spawn is at the first pier head, verified for seed 7.
    const spawn = [pa.x - pa.dx * 3.5, pa.z - pa.dz * 3.5];
    const cx = clamp(Number.isFinite(x) ? x : spawn[0], TERRAIN_BOUNDS.minX, TERRAIN_BOUNDS.maxX), cz = clamp(Number.isFinite(z) ? z : spawn[1], TERRAIN_BOUNDS.minZ, TERRAIN_BOUNDS.maxZ);
    return landingNear(cx, cz, 0, 12) ||
      landingNear(spawn[0], spawn[1], 0, 18) ||
      landingNear(W.square.x, W.square.z, 0, 18) || spawn;
  }
  function restore(s) {
    resetInput();
    G.hour = s.clock.hour; G.dayCount = s.clock.dayCount; lastHour = Math.floor(G.hour);
    G.inv = s.inv; G.farm = s.farm; G.dex = s.dex || {}; G.tool = s.tool || "hoe"; G.water = s.water || 0; F.caught = (s.fish || []).slice(-300);
    weather.set(s.weather); Object.assign(weather.s, weather.target);
    FARM.restore(weather.key); INV.refresh();
    for (const b of boats) if (b.kind === "row") { Object.assign(b, b.home); b.vx = b.vz = b.om = b.stroke = 0; }
    // A missing ID is a legacy v1 save. An explicit unknown ID is not legacy:
    // don't move an unrelated vessel to its coordinates.
    const savedBoat = s.boat?.id ? boats.find(b => b.kind === "row" && s.boat.id === b.id) : myBoat;
    lastBoat = savedBoat || myBoat;
    const validBoat = savedBoat && s.boat && boatFits(savedBoat, s.boat.x, s.boat.z, s.boat.yaw);
    if (validBoat) { savedBoat.x = s.boat.x; savedBoat.z = s.boat.z; savedBoat.yaw = s.boat.yaw; }
    reelIn(); F.state = "off"; rod.visible = false; hint(""); ui.catchBox.classList.remove("on"); updateCatchLog();
    G.yaw = s.player.yaw; G.pitch = clamp(s.player.pitch, -1.4, 1.3);
    G.mode = s.player.mode === "boat" && validBoat ? "boat" : "walk"; G.boat = G.mode === "boat" ? savedBoat : null;
    if (G.boat) { P.x = G.boat.x; P.z = G.boat.z; }
    else [P.x, P.z] = safeWalkPosition(s.player.x, s.player.z);
    P.y = groundY(P.x, P.z); P.vx = P.vz = 0; G.stepDist = G.bob = 0;
  }
  ctx.touch = ctx.touch || { mx: 0, my: 0, turn: 0, act: false };
  updateBoats(0.0001, 0, 0.3);   // place every boat once at creation
  return { canStand, update, calendar, collect, restore, G, P, boats, keys, F, toggleRod, groundY, onPier, interact, seaAt, inv: INV, farm: FARM, pickFish, FISH, resetInput, mode: () => G.mode, setStarted: v => { G.started = v; if (!v) resetInput(); } };
}
