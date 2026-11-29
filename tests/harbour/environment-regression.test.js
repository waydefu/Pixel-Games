import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as THREE from "three";
import { CHOP, OCEAN_TIERS, SpectralOcean } from "../../src/harbour/ocean.js";
import { HRECT, makeWater } from "../../src/harbour/water.js";
import { Sky, sunPosition } from "../../src/harbour/sky.js";
import { Ambience, Weather, WX } from "../../src/harbour/weather.js";

const near = (actual, expected, tolerance = 1e-5) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

// Independent direct inverse transform. Both H0(k) and H0(-k) have complex
// components, so a wrong conjugation sign contaminates the height and/or
// mixes displacement axes, unlike a purely real or symmetric test spectrum.
test("FFT height and packed horizontal axes agree with a complex direct DFT", () => {
  const ocean = new SpectralOcean("low");
  const c = ocean.cascades[0], n = c.n, N = c.N;
  c.h0r.fill(0); c.h0i.fill(0);
  const coeffs = [[5, 8, 0.31, 0.42], [n - 5, n - 8, 0.13, -0.17], [0, 3, 0.24, -0.29], [n / 2, 0, 0.16, 0.22]];
  for (const [x, z, r, i] of coeffs) { c.h0r[z * n + x] = r; c.h0i[z * n + x] = i; }
  for (const time of [0, 1.13, 19.88]) {
    c.update(time);
    for (const [x, z] of [[0, 0], [2, 29], [n - 1, 0], [n - 1, n - 1]]) {
      let h = 0, dx = 0, dz = 0, im = 0;
      for (let k = 0; k < N; k++) {
        const p = c.conj[k], a = c.h0r[k], b = c.h0i[k], ar = c.h0r[p], ai = c.h0i[p];
        if (!(a || b || ar || ai)) continue;
        // Multiply individually: h0(k)*exp(+iωt) + conjugate(h0(-k))*exp(-iωt).
        const wt = c.om[k] * time, cs = Math.cos(wt), sn = Math.sin(wt);
        const real = (a * cs - b * sn) + (ar * cs - ai * sn);
        const imag = (a * sn + b * cs) + (-ar * sn - ai * cs);
        const theta = 2 * Math.PI * ((k % n) * x + Math.floor(k / n) * z) / n;
        h += real * Math.cos(theta) - imag * Math.sin(theta);
        const imaginarySpatial = real * Math.sin(theta) + imag * Math.cos(theta);
        im += imaginarySpatial; dx -= c.fx[k] * imaginarySpatial; dz -= c.fz[k] * imaginarySpatial;
      }
      const offset = 4 * (z * n + x);
      near(im, 0); near(c.im[offset / 4] * N, 0);
      near(c.out[offset], h); near(c.out[offset + 1], dx); near(c.out[offset + 2], dz);
    }
  }
  ocean.dispose();
});

test("all spectral tiers retain finite calibrated wave fields, periodic sampling and calm-water damping", () => {
  for (const tier of Object.keys(OCEAN_TIERS)) {
    const ocean = new SpectralOcean(tier, { damp: (x, z) => x < 0 ? 0 : 1 });
    try {
      for (const c of ocean.cascades) {
        let sum = 0;
        for (let i = 0; i < c.N; i++) sum += c.band === "chop" ? (c.out[i * 4 + 1] ** 2 + c.out[i * 4 + 2] ** 2) / 2 : c.out[i * 4] ** 2;
        near(Math.sqrt(sum / c.N), c.targetRms, 5e-6);
      }
      for (const sea of [0.45, 1.2]) {
        ocean.update(17, sea);
        for (const c of ocean.cascades) {
          assert.ok(c.out.every(Number.isFinite), tier);
          for (const ch of [0, 1, 2, 3]) near(c.sample(13.7, -27.1, ch), c.sample(13.7 + c.L, -27.1 - c.L, ch));
          for (let i = 3; i < c.out.length; i += 4) assert.ok(c.out[i] >= 0 && c.out[i] <= 1);
        }
        near(ocean.heightAt(-100, 0), 0);
        const out = ocean.sampleSurface(50, 50, {});
        assert.ok(Object.values(out).every(Number.isFinite));
      }
    } finally { ocean.dispose(); }
  }
});

test("sun direction is periodic across local-day boundaries, including lunar orbit hours", () => {
  for (const day of [80, 172, 355]) for (const hour of [1, 5, 9, 12, 17, 21, 23.5]) {
    const original = sunPosition(hour, day);
    for (const shiftedHour of [hour - 48, hour - 24, hour + 24, hour + 48]) {
      const shifted = sunPosition(shiftedHour, day);
      near(shifted.el, original.el, 1e-9);
      near(shifted.dir.distanceTo(original.dir), 0, 1e-8);
    }
  }
});

function fakeRenderer() {
  const previous = {}, target = { value: previous, layer: 3, mip: 2 };
  const renderer = {
    autoClear: false, xr: { enabled: true },
    getRenderTarget: () => target.value, getActiveCubeFace: () => target.layer, getActiveMipmapLevel: () => target.mip,
    setRenderTarget(next, layer = 0, mip = 0) { Object.assign(target, { value: next, layer, mip }); },
    render() {},
  };
  return { renderer, previous, target };
}

test("sky LUT render restores render target, array/cube face and mip even on failure", () => {
  const fake = fakeRenderer(), sky = new Sky(fake.renderer);
  fake.renderer.render = () => { throw Error("fault injection"); };
  assert.throws(() => sky.renderQuad(sky.skyViewMat, sky.skyRT), /fault injection/);
  assert.deepEqual(fake.target, { value: fake.previous, layer: 3, mip: 2 });
});

test("sky capture failure restores GPU state and keeps previously published environment", () => {
  const fake = fakeRenderer(), sky = new Sky(fake.renderer), prior = new THREE.WebGLRenderTarget(1, 1);
  sky.envRT = prior;
  const before = sky.cubeRT.texture.mipmapsAutoUpdate;
  sky.cubeCam.update = renderer => {
    renderer.xr.enabled = false;
    renderer.autoClear = true;
    renderer.setRenderTarget(sky.cubeRT, 4, 0);
    sky.cubeRT.texture.mipmapsAutoUpdate = !before;
    throw new Error("failed capture");
  };
  assert.throws(() => sky.captureEnv(new THREE.Vector3(15, 20, 30)), /failed capture/);
  assert.equal(sky.envRT, prior);
  assert.deepEqual(fake.target, { value: fake.previous, layer: 3, mip: 2 });
  assert.equal(fake.renderer.autoClear, false);
  assert.equal(fake.renderer.xr.enabled, true);
  assert.equal(sky.cubeRT.texture.mipmapsAutoUpdate, before);
});

test("moon phase controls both rendered lunar phase and light intensity", () => {
  const fake = fakeRenderer(), sky = new Sky(fake.renderer), cam = new THREE.PerspectiveCamera();
  sky.update(2, 0, 0, 0, cam, 29.53);
  const full = sky.uniforms.uMoonPhase.value;
  sky.update(2, 0, 0, 0, cam, 29.53 * 1.5);
  const newPhase = sky.uniforms.uMoonPhase.value;
  near(full, 0);
  near(newPhase, Math.PI);
  near(sky.state.moonIntensity, 0);
});

test("weather ignores invalid query/save keys and invalid frame deltas", () => {
  const scene = new THREE.Scene(), wx = new Weather(scene, []), cam = new THREE.PerspectiveCamera();
  for (const invalid of ["?", "constructor", "__proto__", null, undefined]) {
    assert.equal(wx.set(invalid), false);
    assert.equal(wx.key, "clear");
    assert.equal(wx.target, WX.clear);
  }
  wx.manual("storm");
  const autoT = wx.autoT;
  for (const invalidDt of [Infinity, NaN, -10]) {
    const old = { ...wx.s };
    wx.tickAuto(invalidDt, 1);
    const next = wx.update(invalidDt, cam, 0, 0.5);
    assert.deepEqual(wx.s, old);
    assert.equal(wx.autoT, autoT);
    assert.ok(Object.entries(next).every(([key, value]) => key === "name" || Number.isFinite(value)));
  }
  const weather = wx.update(10, cam, 2, 0.5);
  assert.ok(weather.rain > 0 && weather.rain < WX.storm.rain);
  assert.equal(wx.rain.visible, true);
});

test("weather and sky disposal detach and release owned scene resources once", () => {
  const scene = new THREE.Scene(), wx = new Weather(scene, []), sky = new Sky(fakeRenderer().renderer);
  scene.add(sky.dome);
  const owned = [wx.rain.geometry, wx.rain.material, sky.transRT, sky.skyRT, sky.quadGeo, sky.transMat, sky.skyViewMat,
    sky.domeGeo, sky.domeMat, sky.capMat, sky.cubeRT];
  const seen = new Map();
  for (const resource of owned) resource.addEventListener("dispose", () => seen.set(resource, (seen.get(resource) ?? 0) + 1));
  wx.dispose(); wx.dispose(); sky.dispose(); sky.dispose();
  assert.equal(scene.children.length, 0);
  assert.ok(owned.every(resource => seen.get(resource) === 1));
});

test("blocked audio contexts do not abort gameplay", () => {
  const savedWindow = globalThis.window;
  try {
    globalThis.window = { AudioContext: class { constructor() { throw new Error("audio unavailable"); } } };
    const a = new Ambience();
    assert.doesNotThrow(() => a.start());
    assert.equal(a.ok, false);
    assert.doesNotThrow(() => a.dispose());
  } finally { if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow; }
});

test("portable descending GLSL ramps and square operations avoid undefined built-in inputs", () => {
  const read = name => readFileSync(new URL(`../../src/harbour/${name}.js`, import.meta.url), "utf8");
  for (const name of ["sky", "water", "weather", "terrainmat", "textures"]) {
    const shader = read(name).split("`").filter((part, index) => index % 2 === 1).join("\n");
    for (const match of shader.matchAll(/\bsmoothstep\(\s*(-?\d+(?:\.\d*)?)\s*,\s*(-?\d+(?:\.\d*)?)\s*,/g)) {
      assert.ok(+match[1] < +match[2], `${name}: ${match[0]}`);
    }
  }
  assert.doesNotMatch(read("sky"), /pow\(dot\(d, axis\)/);
  assert.doesNotMatch(read("textures"), /pow\(\(fract\(uv.y \+ 0\.5\) - 0\.5\)/);
  assert.doesNotMatch(read("terrainmat"), /smoothstep\(1\.7 \+/);
});

test("height sampling maps baked world endpoints to texture texel centres in both water paths", () => {
  const savedLocation = globalThis.location;
  try {
    const t = new THREE.DataTexture(new Uint16Array(1), 1, 1, THREE.RedFormat, THREE.HalfFloatType);
    const o = new SpectralOcean("low");
    for (const gerstner of [false, true]) {
      globalThis.location = { search: gerstner ? "?gerstner=1" : "" };
      const { mat, mesh } = makeWater({}, t, o);
      const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <begin_vertex>\n#include <project_vertex>", fragmentShader: "#include <common>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <opaque_fragment>\n#include <fog_fragment>" };
      mat.onBeforeCompile(shader);
      assert.match(shader.vertexShader, /textureSize\(uHeight, 0\)/);
      assert.match(shader.vertexShader, /uv = \(uv \* \(n - 1\.0\) \+ 0\.5\) \/ n;/);
      assert.match(shader.vertexShader, /uv\.x < 0\.0.*uv\.x > 1\.0/);
      mat.dispose(); mesh.geometry.dispose();
    }
    o.dispose(); t.dispose();
    assert.equal(HRECT.res - 1, HRECT.size);
    assert.equal(CHOP, 0.5);
  } finally { if (savedLocation === undefined) delete globalThis.location; else globalThis.location = savedLocation; }
});

test("packed ocean surface probes preserve every bilinear displacement sample", () => {
  for (const tier of Object.keys(OCEAN_TIERS)) {
    const ocean = new SpectralOcean(tier, { damp: (x, z) => Math.max(0, Math.min((x + z + 100) / 200, 1)) });
    try {
      ocean.update(3.5, 1.2);
      const expectedRest = (x, z) => {
        const d = ocean.damp(x, z) * ocean.sea;
        return [0, 1, 2].map(ch => ocean.cascades.reduce((sum, c) => sum + c.sample(x, z, ch), 0) * d * (ch ? CHOP : 1));
      };
      const reusable = [0, 0, 0];
      for (const [x, z] of [[-0.12, 99], [2.75, -40], [-99, 150], [250, 214], [-400, -200]]) {
        assert.equal(ocean.rest(x, z, reusable), reusable, "callers can supply reusable coordinate storage");
        expectedRest(x, z).forEach((value, ch) => near(reusable[ch], value, 1e-10));
        let X = x, Z = z;
        for (let i = 0; i < 2; i++) { const [, dx, dz] = expectedRest(X, Z); X = x - dx; Z = z - dz; }
        near(ocean.heightAt(x, z), expectedRest(X, Z)[0], 1e-10);
      }
    } finally { ocean.dispose(); }
  }
});

test("audio partial initialization closes once; hide/show transitions tolerate rejected promises", async () => {
  const savedWindow = globalThis.window;
  try {
    let closes = 0;
    globalThis.window = { AudioContext: class {
      state = "running";
      createBuffer() { throw new Error("buffer unavailable"); }
      close() { closes++; this.state = "closed"; return Promise.reject(Error("already unavailable")); }
    } };
    const partial = new Ambience();
    assert.equal(partial.start(), false);
    assert.equal(partial.ok, false);
    assert.equal(partial.c, null);
    partial.dispose();
    assert.equal(closes, 1);

    const a = new Ambience(), actions = [];
    a.c = {
      state: "running",
      suspend() { actions.push("suspend"); return Promise.reject(Error("denied")); },
      resume() { actions.push("resume"); return Promise.reject(Error("denied")); },
      close() { actions.push("close"); return Promise.resolve(); },
    };
    // Deliberately do not update state: the suspend request may still be
    // pending when visibility is restored.
    const task = a.suspend(), task2 = a.resume();
    await Promise.all([task, task2]);
    await a.dispose();
    a.dispose();
    assert.deepEqual(actions, ["suspend", "resume", "close"]);
  } finally { if (savedWindow === undefined) delete globalThis.window; else globalThis.window = savedWindow; }
});
