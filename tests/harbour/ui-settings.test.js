import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { isTierName, loadSettings, saveSettings, TIERS, TIER_ORDER, initialRenderScale } from '../../src/harbour/settings.js';
import { prepareQualityChange, resetProgress } from '../../src/harbour/menu.js';

const originals = Object.fromEntries(['localStorage', 'sessionStorage'].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
afterEach(() => {
  for (const [key, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
});
const state = () => ({ v: 1, clock: { hour: 12, dayCount: 1 }, player: { x: 40, z: 20, yaw: 1, pitch: 0, mode: 'walk' }, inv: { coins: 22, items: { fish_cod: 1 } } });

function storage(name, fail = () => false) {
  const data = new Map();
  const check = (op, key) => { if (fail(op, key)) throw new Error('storage blocked'); };
  const value = {
    getItem(key) { check('get', key); return data.get(key) ?? null; },
    setItem(key, value) { check('set', key); data.set(key, String(value)); },
    removeItem(key) { check('remove', key); data.delete(key); },
  };
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return { data, value };
}

test('quality-tier URL and storage allowlist rejects all inherited property names', () => {
  assert.deepEqual(TIER_ORDER.map(isTierName), [true, true, true, true]);
  for (const invalid of ['constructor', '__proto__', 'toString', 'hasOwnProperty', null, undefined, 3, ['high']]) {
    assert.equal(isTierName(invalid), false);
  }
  assert.deepEqual([TIERS.low.minSide, TIERS.low.maxSide], [720, 1080]);
  assert.deepEqual(TIER_ORDER.slice(1).map(v => [TIERS[v].minSide, TIERS[v].maxSide]), [[1080, 1440], [1080, 1440], [1080, 1440]]);
});

test('adaptive quality begins at the documented floor instead of wasting slow boot frames at the ceiling', () => {
  assert.equal(initialRenderScale(true, false, 720, 1080), 2 / 3);
  assert.equal(initialRenderScale(true, false, 720, 720), 1);
  assert.equal(initialRenderScale(true, false, 1080, 1440), .75);
  assert.equal(initialRenderScale(false, false, 720, 1080), 1, 'manual quality keeps the full resolution');
  assert.equal(initialRenderScale(true, true, 720, 1080), 1, 'fixed perf measurements cannot silently reduce the capture');
});

test('malformed and inherited settings are normalized without injecting unknown fields', () => {
  const { data } = storage('localStorage');
  const key = 'aldric.settings.v1';
  for (const value of ['not JSON', 'null', 'true', '[]', '{"tier":"constructor","auto":"false"}', '{"tier":"__proto__","auto":null}']) {
    data.set(key, value);
    assert.deepEqual(loadSettings(), { tier: 'high', auto: true });
  }
  data.set(key, '{"tier":"med","auto":false,"extra":"unknown","__proto__":{"hazard":true}}');
  assert.deepEqual(loadSettings(), { tier: 'med', auto: false });
  data.set(key, '{"tier":"med","auto":"false"}');
  assert.deepEqual(loadSettings(), { tier: 'med', auto: true });
  data.set(key, '{"tier":"unknown","auto":false}');
  assert.deepEqual(loadSettings(), { tier: 'high', auto: false });
  assert.equal(saveSettings({ tier: 'low', auto: false, unknown: 1 }), true);
  assert.deepEqual(JSON.parse(data.get(key)), { tier: 'low', auto: false });
});

test('blocked settings storage has explicit failure instead of false success', () => {
  storage('localStorage', () => true);
  assert.deepEqual(loadSettings(), { tier: 'high', auto: true });
  assert.equal(saveSettings({ tier: 'ultra', auto: false }), false);
});

test('quality change stores the exact current game and resume token before choosing a new preset', () => {
  const { data: local } = storage('localStorage');
  const { data: session } = storage('sessionStorage');
  const settings = { tier: 'low', auto: false };
  assert.equal(prepareQualityChange(settings, 'med', state), null);
  assert.equal(JSON.parse(local.get('aldric.save')).player.x, 40);
  assert.deepEqual(JSON.parse(local.get('aldric.settings.v1')), { tier: 'med', auto: false });
  assert.equal(session.get('aldric.resume'), '1');
  assert.equal(settings.tier, 'med');
});

test('blocked save cannot select a tier or set the resume token', () => {
  const { data: local } = storage('localStorage', (op, key) => op === 'set' && key === 'aldric.save');
  const { data: session } = storage('sessionStorage');
  const settings = { tier: 'low', auto: true };
  assert.match(prepareQualityChange(settings, 'med', state), /儲存失敗/);
  assert.equal(settings.tier, 'low');
  assert.equal(local.has('aldric.settings.v1'), false);
  assert.equal(session.has('aldric.resume'), false);
});

test('blocked settings and blocked session marker preserve the current tier and valid game progress', () => {
  const settings = { tier: 'low', auto: true };
  const { data: local } = storage('localStorage', (op, key) => op === 'set' && key === 'aldric.settings.v1');
  const { data: session } = storage('sessionStorage');
  assert.match(prepareQualityChange(settings, 'med', state), /無法儲存畫質設定/);
  assert.equal(settings.tier, 'low');
  assert.equal(session.has('aldric.resume'), false);
  assert.equal(JSON.parse(local.get('aldric.save')).player.z, 20);
  storage('localStorage');
  storage('sessionStorage', () => true);
  assert.match(prepareQualityChange(settings, 'ultra', state), /無法設定自動繼續/);
  assert.equal(settings.tier, 'low');
  assert.equal(localStorage.getItem('aldric.settings.v1'), null);
  assert.equal(JSON.parse(localStorage.getItem('aldric.save')).player.z, 20);
});

test('reset prevents pagehide autosave from resurrecting cleared progress; failed reset preserves play', () => {
  const { data: local } = storage('localStorage');
  const { data: session } = storage('sessionStorage');
  local.set('aldric.save', JSON.stringify(state()));
  local.set('aldric.save.bak', JSON.stringify(state()));
  session.set('aldric.resume', '1');
  session.set('aldric.contextResume', '1');
  const game = { G: { started: true }, setStarted(v) { this.G.started = v; } };
  assert.equal(resetProgress(game), true);
  assert.equal(game.G.started, false); // main autosave guard reads G.started
  for (const key of ['aldric.save', 'aldric.save.bak']) assert.equal(local.has(key), false);
  assert.equal(session.has('aldric.resume'), false);
  assert.equal(session.has('aldric.contextResume'), false);
  storage('localStorage', () => true);
  game.G.started = true;
  assert.equal(resetProgress(game), false);
  assert.equal(game.G.started, true);
});
