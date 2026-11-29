import { TIERS } from '../../src/harbour/settings.js';
import { summarize } from './metrics.mjs';

export const SCENES = Object.freeze({
  town: { cam: 0, description: 'Overlook of the harbour town' },
  street: { cam: 1, description: 'Street-level view' },
  coast: { cam: 2, description: 'Long coastal view' },
  harbour: { cam: 3, description: 'Harbour-level view' },
});

export function protocol(env = process.env) {
  function integer(key, fallback, min, max) {
    const raw = env[key] ?? fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) throw Error(`${key} must be an integer between ${min} and ${max}`);
    return n;
  }
  const tier = env.PERF_QUALITY ?? 'high';
  if (!Object.hasOwn(TIERS, tier)) throw Error('PERF_QUALITY must be low, med, high or ultra');
  const { minSide, maxSide } = TIERS[tier];
  const scene = env.PERF_SCENE ?? 'harbour';
  if (scene !== 'all' && !Object.hasOwn(SCENES, scene)) throw Error('PERF_SCENE must be town, street, coast, harbour or all');
  const sceneIds = scene === 'all' ? Object.keys(SCENES) : [scene];
  const viewport = { width: integer('PERF_WIDTH', 1280, 320, 3840), height: integer('PERF_HEIGHT', 720, 320, 3840) };
  return {
    tier, sceneIds, viewport,
    shortSide: integer('PERF_SHORT_SIDE', minSide, minSide, maxSide),
    warmupMs: integer('PERF_WARMUP_MS', 5000, 0, 120000),
    sampleMs: integer('PERF_SAMPLE_MS', 15000, 1000, 120000),
    repetitions: integer('PERF_REPETITIONS', 1, 1, 10),
    headless: env.PERF_HEADLESS !== '0', software: env.PERF_SOFTWARE === '1',
    screenshot: env.PERF_SCREENSHOT === '1',
  };
}

export function classifyCapture(capture, expected, errors = []) {
  const { samples, start, end, elapsedMs, interrupted, gpu } = capture;
  const summary = summarize(samples.map(s => s.frameMs));
  const reasons = [...errors];
  if (interrupted || start.hidden || end.hidden || start.contextLost || end.contextLost || start.paused || end.paused) reasons.push('Page hidden, paused or context interrupted');
  if (start.tier !== expected.tier || end.tier !== expected.tier || start.weather !== 'clear' || end.weather !== 'clear') reasons.push('Tier or weather differed from protocol');
  for (const key of ['bufferWidth','bufferHeight','sceneWidth','sceneHeight','renderScale']) {
    if (!Number.isFinite(start[key]) || start[key] <= 0 || start[key] !== end[key] || samples.some(s => s[key] !== start[key])) reasons.push(`Invalid or changed ${key}`);
  }
  const viewportMatches = s => s.dpr === 1 && s.viewport?.[0] === expected.viewport.width && s.viewport?.[1] === expected.viewport.height;
  if (!viewportMatches(start) || !viewportMatches(end) || samples.some(s => !viewportMatches(s))) reasons.push('Viewport or DPR differed from protocol');
  if (Math.abs(Math.min(start.sceneWidth,start.sceneHeight) - expected.shortSide) > 1) reasons.push('Scene short side differs from protocol');
  const drawn = s => Number.isFinite(s.sceneCalls) && s.sceneCalls > 0 && Number.isFinite(s.sceneTriangles) && s.sceneTriangles > 0;
  if (!drawn(start) || !drawn(end) || samples.some(s => !drawn(s))) reasons.push('Scene render pass has no positive draw/triangle evidence');
  const gpuIdentified = Boolean(gpu?.renderer && gpu?.unmasked);
  const knownGPU = /adreno|immortalis|mali|powervr|nvidia|geforce|quadro|radeon|intel.*(?:uhd|iris|arc|graphics)|apple (?:m\d|gpu)|xclipse/i;
  const emulatedGPU = /swiftshader|llvmpipe|lavapipe|software|softpipe|warp|microsoft basic render|gdi generic|\bswr\b|virtual|virtualbox|vmware|virtio/i;
  const hardware = gpuIdentified && !expected.software && knownGPU.test(gpu.renderer) && !emulatedGPU.test(gpu.renderer);
  // Functional-only software runs prove a live renderer and report raw timing, not a hardware benchmark.
  const minimumSamples = hardware ? Math.max(2, Math.floor(expected.sampleMs / 1000)) : 2;
  if (!Number.isFinite(elapsedMs) || elapsedMs < expected.sampleMs || summary.count < minimumSamples || !Number.isInteger(start.frame) || !Number.isInteger(end.frame) || end.frame <= start.frame || samples.some((s,i) => !Number.isFinite(s.frameMs) || s.frameMs <= 0 || !Number.isInteger(s.renderedFrame) || s.renderedFrame <= start.frame || s.renderedFrame > end.frame || (i > 0 && s.renderedFrame !== samples[i-1].renderedFrame+1))) reasons.push('Not enough distinct rendered frames');
  return { summary, reasons, status: reasons.length ? 'INVALID' : hardware ? 'HARDWARE_OBSERVATION' : 'FUNCTIONAL_ONLY', hardwareComparable: !reasons.length && hardware };
}
