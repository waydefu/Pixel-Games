import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as THREE from 'three';
import { Post } from '../../src/harbour/post.js';
import { disposeSceneMeshes } from '../../src/harbour/materials.js';
import { initialRenderScale } from '../../src/harbour/settings.js';

const main = readFileSync(new URL('../../src/harbour/main.js', import.meta.url), 'utf8');

// Rendering call contracts, not a WebGL implementation or performance result.
test('bloom upsampling preserves the finer mip and restores autoClear', () => {
  const calls = [], values = new Map();
  let target = null, face = 0, mip = 0;
  const r = { autoClear: true, getRenderTarget: () => target, getActiveCubeFace: () => face, getActiveMipmapLevel: () => mip,
    setRenderTarget(t, f = 0, m = 0) { target = t; face = f; mip = m; }, render(scene) {
    const mat = scene.children[0].material;
    calls.push({ mat, target, autoClear: this.autoClear });
    if (this.autoClear) values.set(target, 0);
    if (mat === post.down) values.set(target, 1);
    if (mat === post.up) {
      const source = post.bloomRT.find(t => t.texture === mat.uniforms.uTex.value);
      values.set(target, values.get(target) + values.get(source));
    }
  } };
  const post = new Post(r, { bloom: true });
  post.setSize(1440, 1080);
  post.finish(1 / 60, 10);
  assert.equal(calls.filter(c => c.mat === post.down && c.autoClear).length, 6);
  assert.equal(calls.filter(c => c.mat === post.up && !c.autoClear).length, 5);
  assert.equal(values.get(post.bloomRT[0]), 6, 'all mip contributions reach the composite');
  assert.equal(r.autoClear, true);
  assert.equal(target, null);
  const previous = {};
  r.setRenderTarget(previous, 3, 2); r.render = () => { throw new Error('injected pass failure'); };
  assert.throws(() => post.pass(post.up, post.bloomRT[0], true), /injected/);
  assert.equal(r.autoClear, true);
  assert.equal(target, previous); assert.equal(face, 3); assert.equal(mip, 2);
  post.dispose();
});

test('post resize preserves target identity, exact tier floor and avoids no-op GPU allocation', () => {
  const post = new Post({}, { bloom: true, msaa: 4 });
  post.setSize(2003, 1145, 1080 / 1145);
  assert.equal(post.sceneRT.height, 1080);
  const targets = [post.sceneRT, ...post.bloomRT, ...post.expRT];
  let disposed = 0;
  targets.forEach(t => t.addEventListener('dispose', () => { disposed++; }));
  post.setSize(2003, 1145, 1080 / 1145);
  assert.equal(disposed, 0);
  post.setSize(1080, 1920);
  assert.deepEqual([post.sceneRT, ...post.bloomRT, ...post.expRT], targets);
  assert.equal(post.sceneRT.width, 1080);
  assert.equal(post.sceneRT.height, 1920);
  assert.equal(disposed, 7, 'only scene + six changed bloom buffers reallocate');
  post.dispose(); post.dispose();
  assert.equal(disposed, 7 + targets.length, 'dispose releases every current owner once');
});

test('no-bloom tier renders exposure and composite without allocating a bloom pyramid', () => {
  const calls = [];
  let target;
  const r = { autoClear: true, getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget(t) { target = t; }, render(scene) { calls.push([scene.children[0].material, target]); } };
  const post = new Post(r, { bloom: false, msaa: 0 });
  post.setSize(1280, 720);
  assert.equal(post.bloomRT.length, 0);
  post.finish(0, 0);
  assert.deepEqual(calls.map(c => c[0]), [post.expo, post.comp]);
  assert.equal(post.expo.uniforms.uSmall.value, post.sceneRT.texture);
  assert.equal(post.comp.uniforms.uBloomK.value, 0);
  post.dispose();
});

test('frame driver admits one pending RAF, cancels on hidden and resets time on resume', () => {
  const driverSource = main.match(/function createFrameDriver\([\s\S]*?\n\}(?=\n\n\/\/ A restored)/)[0];
  const create = runInNewContext(`(${driverSource})`);
  const callbacks = new Map(), cancelled = [], resumed = [], frames = [];
  let hidden = false, id = 0;
  const driver = create(cb => { callbacks.set(++id, cb); return id; }, n => cancelled.push(n), () => hidden, now => resumed.push(now));
  const frame = now => { frames.push(now); driver.schedule(frame); };
  driver.schedule(frame); driver.schedule(frame);
  assert.equal(callbacks.size, 1);
  callbacks.get(1)(10); callbacks.get(2)(26);
  assert.deepEqual(resumed, [10]); assert.deepEqual(frames, [10, 26]);
  hidden = true; driver.stop(); driver.schedule(frame);
  assert.deepEqual(cancelled, [3]); assert.equal(callbacks.size, 3);
  // Even a stale callback that already entered the host queue cannot restart.
  callbacks.get(3)(900); assert.deepEqual(frames, [10, 26]);
  hidden = false; driver.schedule(frame); driver.schedule(frame); callbacks.get(4)(1000);
  assert.deepEqual(resumed, [10, 1000]); assert.deepEqual(frames, [10, 26, 1000]);
  hidden = true; callbacks.get(5)(1020); // visibility flipped before the event listener
  assert.equal(callbacks.size, 5);
  hidden = false; driver.schedule(frame); callbacks.get(6)(2000);
  assert.deepEqual(resumed, [10, 1000, 2000]);
});

test('resize updates CSM frustums only for aspect change, preserves tier floor, and does no GL work after loss', () => {
  const resizeSource = main.match(/const resize = (\(\) => \{[\s\S]*?\n  \});\n  addEventListener\("resize"/)[1];
  let w = 300, h = 150, pr = 1, drawingChanges = 0, projectionChanges = 0, shadowChanges = 0, postSizes = [];
  const domElement = { width: 300, height: 150 };
  const state = { contextLost: false, redraw: false, innerWidth: 393, innerHeight: 851, devicePixelRatio: 3, MINSIDE: 1080, MAXSIDE: 1440,
    renderScale: 1, minScale: 1, firstSizing: true, SET: {auto: true}, Q: { has: () => false }, initialRenderScale,
    viewport: new THREE.Vector2(), clamp: THREE.MathUtils.clamp,
    renderer: { domElement, getPixelRatio: () => pr, getSize: v => v.set(w, h), setDrawingBufferSize(a, b, c) { w = a; h = b; pr = c; drawingChanges++; domElement.width = Math.floor(a * c); domElement.height = Math.floor(b * c); } },
    camera: { aspect: 1, updateProjectionMatrix() { projectionChanges++; } }, csm: { updateFrustums() { shadowChanges++; } },
    post: { setSize: (...args) => postSizes.push(args) } };
  const resize = runInNewContext(`(${resizeSource})`, state);
  resize();
  assert.equal(domElement.width, 1179); assert.equal(shadowChanges, 1);
  assert.equal(state.renderScale, 1080 / 1179, 'adaptive rendering begins at the legal floor');
  resize();
  assert.equal(drawingChanges, 1); assert.equal(shadowChanges, 1);
  // Adapt renderScale alone, not the canvas drawing buffer or CSM geometry.
  state.renderScale = 0.4; resize();
  assert.equal(drawingChanges, 1); assert.equal(projectionChanges, 1);
  assert.equal(state.renderScale, 1080 / 1179);
  state.innerWidth = 851; state.innerHeight = 393; resize();
  assert.equal(domElement.height, 1179); assert.equal(shadowChanges, 2);
  state.contextLost = true; state.innerWidth = 120; resize();
  assert.equal(drawingChanges, 2); assert.equal(postSizes.length, 4);
});

test('context recovery exposes export on failed save and only uses resume flag after successful save', () => {
  const recoverySource = main.match(/function showContextRecovery\([\s\S]*?\n\}(?=\n\nasync function boot)/)[0];
  const elements = [];
  const document = { activeElement: null, body: null, createElement(tag) {
    const el = { tag, children: [], style: {}, append(...nodes) { this.children.push(...nodes); }, setAttribute() {}, addEventListener() {}, focus() { document.activeElement = this; } };
    elements.push(el); return el;
  } };
  document.body = document.createElement('body');
  let exports = 0, exported = false, reloads = 0;
  const writes = [];
  const recover = runInNewContext(`(${recoverySource})`, { document, $: () => null, SAVE: { exportSave(state) { assert.equal(state, 'snapshot'); exports++; return exported; } },
    location: { reload() { reloads++; } }, sessionStorage: { setItem(...args) { writes.push(args); } } });
  recover({ active: true, saved: false, collect: () => 'snapshot' });
  const backup = elements.find(e => e.textContent === '匯出目前進度');
  const message = elements.find(e => e.tag === 'p');
  assert.equal(document.activeElement, backup);
  backup.onclick(); assert.match(message.textContent, /匯出失敗/);
  exported = true; backup.onclick(); assert.match(message.textContent, /確認備份/);
  elements.find(e => e.textContent === '重新載入').onclick();
  assert.deepEqual(writes, []); assert.equal(exports, 2); assert.equal(reloads, 1);
  recover({ active: true, saved: true });
  elements.find(e => e.textContent === '重新載入並繼續').onclick();
  assert.deepEqual(writes, [['aldric.contextResume', '1']]); assert.equal(reloads, 2);
});

test('scene teardown deduplicates shared resources and respects BatchedMesh ownership', () => {
  const scene = new THREE.Scene();
  const shared = new THREE.BoxGeometry(), mat = new THREE.MeshBasicMaterial(), depth = new THREE.MeshDepthMaterial();
  const a = new THREE.Mesh(shared, mat), b = new THREE.InstancedMesh(shared, mat, 2);
  a.customDepthMaterial = depth; b.customDepthMaterial = depth;
  const batch = new THREE.BatchedMesh(1, 24, 36, mat);
  const gid = batch.addGeometry(shared); batch.addInstance(gid);
  scene.add(a, b, batch);
  const resources = [shared, mat, depth, batch.geometry, b, batch];
  const counts = new Map();
  resources.forEach(r => r.addEventListener('dispose', () => counts.set(r, (counts.get(r) || 0) + 1)));
  disposeSceneMeshes(scene, [mat]);
  assert.deepEqual(resources.map(r => counts.get(r)), [1, 1, 1, 1, 1, 1]);
});
