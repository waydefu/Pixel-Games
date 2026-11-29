// Save system: versioned, normalized JSON in localStorage with a rolling backup; export/import is offline.
// Schema v1 keeps its existing keys. Optional fields may be absent in earlier v1 saves; never downgrade a future version.
import { CROP_IDS, FISH_PRICE, STACK_CAP, COIN_CAP, getItemInfo } from "./inventory.js";
export const SAVE_VERSION = 1;
const KEY = "aldric.save", BAK = "aldric.save.bak";
const num = v => typeof v === "number" && Number.isFinite(v);
const record = v => v !== null && typeof v === "object" && !Array.isArray(v);
// A million days is >45 years of uninterrupted real-time play; keep fractional-hour arithmetic precise.
const MAX_GAME_DAYS = 1_000_000;
const safeCount = v => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(v)));
const positiveMod = (v, n) => ((v % n) + n) % n;
// Reject coordinates that cannot be represented usefully by the rendered world. Legacy outlying saves remain readable;
// game.restore is responsible for choosing a playable spawn when terrain/colliders have changed.
const coord = v => num(v) && Math.abs(v) <= 1e6;
const position = p => record(p) && coord(p.x) && coord(p.z);
const angle = v => num(v) ? positiveMod(v + Math.PI, 2 * Math.PI) - Math.PI : 0;

export function validate(s) {
  if (!record(s) || s.v !== SAVE_VERSION) return null;
  if (!record(s.clock) || !num(s.clock.hour) || !num(s.clock.dayCount) || !position(s.player)) return null;
  const o = {
    v: SAVE_VERSION,
    clock: { hour: positiveMod(s.clock.hour, 24), dayCount: Math.min(MAX_GAME_DAYS, safeCount(s.clock.dayCount)) },
    player: { x: s.player.x, z: s.player.z, yaw: angle(s.player.yaw), pitch: num(s.player.pitch) ? Math.min(1.3, Math.max(-1.4, s.player.pitch)) : 0, mode: s.player.mode === "boat" ? "boat" : "walk" },
    weather: ["clear", "cloudy", "rain", "storm"].includes(s.weather) ? s.weather : "clear",
    boat: position(s.boat) ? { x: s.boat.x, z: s.boat.z, yaw: angle(s.boat.yaw) } : null,
    inv: validInv(s.inv),
    farm: validFarm(s.farm),
    fish: validFish(s.fish),
    tool: ["hoe", "seed", "bucket", "sickle"].includes(s.tool) ? s.tool : "hoe",
    water: num(s.water) ? Math.min(3, Math.max(0, Math.floor(s.water))) : 0,
    dex: {},
  };
  // Older v1 saves address the first rowing boat implicitly. New saves may specify its deterministic row-order ID.
  if (o.boat && typeof s.boat.id === "string" && /^row-\d{1,4}$/.test(s.boat.id)) o.boat.id = s.boat.id;
  if (num(s.savedAt) && s.savedAt >= 0 && s.savedAt <= 8.64e15) o.savedAt = Math.floor(s.savedAt);
  if (record(s.dex)) for (const id of Object.keys(FISH_PRICE)) {
    const d = s.dex[id];
    if (record(d) && num(d.count) && num(d.max) && d.count >= 1 && d.max > 0) o.dex[id] = { count: safeCount(d.count), max: Math.min(200, d.max) };
  }
  return o;
}
// Inventory: known item IDs only, a nonnegative safe integer coin balance, and at most STACK_CAP per stack.
function validInv(v) {
  const out = { coins: 0, items: {} };
  if (!record(v)) return out;
  if (num(v.coins)) out.coins = Math.min(COIN_CAP, safeCount(v.coins));
  if (record(v.items)) for (const id of Object.keys(v.items).sort()) {
    const n = v.items[id];
    if (getItemInfo(id) && num(n) && n >= 1) out.items[id] = Math.min(STACK_CAP, Math.floor(n));
  }
  return out;
}
// Farm: retain at most one plot per cell (first valid record wins); dependent state cannot describe a crop on untilled soil.
function validFarm(f) {
  const out = { plots: [], seedSel: null, site: null };
  if (!record(f)) return out;
  if (position(f.site) && Math.abs(f.site.x) <= 505 && Math.abs(f.site.z) <= 505) out.site = { x: f.site.x, z: f.site.z };
  if (CROP_IDS.includes(f.seedSel)) out.seedSel = f.seedSel;
  const cells = new Set();
  if (Array.isArray(f.plots)) for (const p of f.plots) {
    if (!record(p) || !Number.isInteger(p.i) || !Number.isInteger(p.j) || p.i < 0 || p.i > 5 || p.j < 0 || p.j > 5) continue;
    const key = p.i * 6 + p.j;
    if (cells.has(key)) continue;
    const crop = CROP_IDS.includes(p.crop) ? p.crop : null, tilled = p.tilled === true;
    if (!tilled && !crop) continue;
    cells.add(key);
    out.plots.push({ i: p.i, j: p.j, tilled: tilled || !!crop, crop, watered: !!crop && p.watered === true, progress: crop && num(p.progress) ? Math.min(1, Math.max(0, p.progress)) : 0 });
  }
  out.plots.sort((a, b) => a.i * 6 + a.j - (b.i * 6 + b.j));
  return out;
}
// Catch logs must be reconstructed from canonical fish data; imported display strings never reach HTML markup.
function validFish(f) {
  if (!Array.isArray(f)) return [];
  const ids = Object.keys(FISH_PRICE), out = [];
  for (let i = f.length - 1; i >= 0 && out.length < 300; i--) {
    const d = f[i];
    if (!record(d) || !num(d.len) || d.len <= 0) continue;
    // Old v1 name-only entries are restored by their original localized name.
    const id = typeof d.id === "string" && Object.hasOwn(FISH_PRICE, d.id) ? d.id : ids.find(id => FISH_PRICE[id].n === d.n);
    if (id) out.push({ id, n: FISH_PRICE[id].n, len: Math.min(200, d.len) });
  }
  return out.reverse();
}
const parse = txt => { try { return validate(JSON.parse(txt)); } catch (e) { return null; } };
const isFuture = txt => { try { const s = JSON.parse(txt); return record(s) && Number.isInteger(s.v) && s.v > SAVE_VERSION; } catch (_) { return false; } };
const read = key => { try { return parse(localStorage.getItem(key)); } catch (e) { return null; } };
const snapshotContent = ({ savedAt, ...content }) => JSON.stringify(content);
function snapshot(state) {
  if (!record(state) || (state.v !== undefined && state.v !== SAVE_VERSION)) return null;
  return validate({ ...state, v: SAVE_VERSION, savedAt: Date.now() });
}
export function readSave() { return read(KEY) || read(BAK); }
export function hasSave() { return !!readSave(); }
export function writeSave(state) {
  try {
    // Validate and serialize first: an invalid live state must not replace either known-good save slot.
    const next = snapshot(state); if (!next) return false;
    const data = JSON.stringify(next);
    const prev = localStorage.getItem(KEY), backup = localStorage.getItem(BAK);
    if (isFuture(prev) || isFuture(backup)) return false;
    const previous = parse(prev);
    // visibilitychange and pagehide may save the same frame twice. Keep the last distinct restore point.
    if (previous && snapshotContent(previous) !== snapshotContent(next)) localStorage.setItem(BAK, prev);
    localStorage.setItem(KEY, data); return true;
  } catch (e) { return false; }
}
export function clearSave() {
  // Remove the backup first; if that fails, retain the primary instead of reporting a successful reset.
  try { localStorage.removeItem(BAK); localStorage.removeItem(KEY); return true; } catch (e) { return false; }
}
export function exportSave(state) {
  let a, url;
  try {
    const next = snapshot(state); if (!next) return false;
    const blob = new Blob([JSON.stringify(next, null, 1)], { type: "application/json" });
    a = document.createElement("a"); url = URL.createObjectURL(blob); a.href = url; a.download = "saint-aldric-save.json";
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
    return true;
  } catch (_) {
    if (url) URL.revokeObjectURL(url);
    a?.remove(); return false;
  }
}
export function importSave(file) {
  return new Promise((res, rej) => {
    if (!file || file.size > 2e6) return rej(new Error("檔案太大或不存在"));
    const fr = new FileReader(); fr.onerror = fr.onabort = () => rej(new Error("讀取失敗")); fr.onload = () => { const s = parse(String(fr.result)); s ? res(s) : rej(new Error("不是有效的存檔")); }; fr.readAsText(file);
  });
}
