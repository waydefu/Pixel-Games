// In-game menu: quality, auto adjust, save/export/import/reset, controls, and modal keyboard focus.
import { TIERS, TIER_ORDER, isTierName, saveSettings } from "./settings.js";
import { exportSave, importSave, writeSave, readSave, clearSave } from "./save.js";
import { FISH_PRICE } from "./inventory.js";

const RESUME_KEY = "aldric.resume";
const STORAGE_ERROR = "儲存失敗（瀏覽器可能封鎖了本機儲存，請改用匯出檔案）";
const focusable = 'button:not(:disabled), input:not([hidden]):not(:disabled)';

// Changing quality requires an actual saved game and resume flag. Never abandon
// the current session (or claim the new tier persisted) when storage is blocked.
export function prepareQualityChange(settings, nextTier, collect) {
  if (!isTierName(nextTier)) return "無法套用未知畫質";
  if (!writeSave(collect())) return STORAGE_ERROR;
  try { sessionStorage.setItem(RESUME_KEY, "1"); }
  catch (e) { return "進度已儲存，但瀏覽器無法設定自動繼續，尚未切換畫質"; }
  if (!saveSettings({ ...settings, tier: nextTier })) {
    try { sessionStorage.removeItem(RESUME_KEY); } catch (e) { /* a valid save is still available */ }
    return "進度已儲存，但無法儲存畫質設定，尚未切換畫質";
  }
  settings.tier = nextTier;
  return null;
}

// pagehide autosave must not recreate a save that the player just erased.
export function resetProgress(game) {
  if (!clearSave()) return false;
  game.setStarted(false);
  try { sessionStorage.removeItem(RESUME_KEY); sessionStorage.removeItem("aldric.contextResume"); } catch (e) { /* ignore */ }
  return true;
}

function tierNotes(name) {
  const q = TIERS[name], shadow = { none: "植被不投影", near: "植被只在近處投影", all: "植被全部投影" };
  return `${q.label}：${q.msaa ? "MSAA ×" + q.msaa : "無 MSAA"}、陰影 ${q.casc} 級、${q.bloom ? "泛光" : "無泛光"}、${q.ao ? "環境光遮蔽" : "無環境光遮蔽"}、${shadow[q.vegShadow]}、海洋 ${q.oceanCascades} 級波、草地網格 ${q.grass}×${q.grass}。內部短邊 ${q.minSide}–${q.maxSide}px。${q.reflect ? "平面反射尚未實作。" : ""}`;
}

export function createMenu({ settings, tierName, game, collect, restore, getRes, onToast }) {
  const root = document.getElementById("menu"), btn = document.getElementById("menuBtn");
  let open = false;
  let tab = "gfx";
  let previousFocus = null, importVersion = 0, importBusy = false;
  const ago = t => { if (!t) return "尚無存檔"; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? "剛剛" : m < 60 ? m + " 分鐘前" : new Date(t).toLocaleString(); };
  const pageGfx = () => `
    <div class="seg" id="tiers" role="group" aria-label="畫質檔位">${TIER_ORDER.map(t => `<button type="button" data-t="${t}" aria-pressed="${t === tierName}" class="${t === tierName ? "on" : ""}">${TIERS[t].label}</button>`).join("")}</div>
    <label class="row"><input type="checkbox" id="auto" ${settings.auto ? "checked" : ""}> 自動調整內部短邊解析度（${TIERS[tierName].minSide}～${TIERS[tierName].maxSide}px）</label>
    <p class="dim" id="res">${getRes()}</p>
    <p class="dim">${tierNotes(tierName)}</p>
    <p class="dim">切換畫質會先自動存檔，再重新載入並回到原處。無法儲存時會保留目前遊戲。</p>`;
  const pageSave = () => { const sv = readSave(); return `
    <p class="dim">上次存檔：<b id="saveTime">${ago(sv && sv.savedAt)}</b>（每 30 秒自動存檔）</p>
    <div class="grid"><button type="button" id="sv">立即儲存</button><button type="button" id="ld2">讀取存檔</button><button type="button" id="ex">匯出檔案</button><button type="button" id="imBtn">匯入檔案</button><input id="im" type="file" accept="application/json,.json" hidden></div>
    <p class="dim">換裝置或清除瀏覽器資料前，請先「匯出檔案」備份。</p>
    <button type="button" id="rs" class="warn">清除存檔並重新開始</button>
    <h4>魚圖鑑</h4>
    <div class="dex">${Object.keys(FISH_PRICE).map(id => { const d = (game.G.dex || {})[id]; return `<div class="ir"><span>${FISH_PRICE[id].n}</span><span class="dim">${d ? "已釣 " + d.count + " 條・最大 " + Math.round(d.max) + " cm" : "尚未釣到"}</span></div>`; }).join("")}</div>`; };
  const pageHelp = () => `
    <h4>電腦</h4>
    <p class="dim">WASD 移動・Shift 疾跑・滑鼠轉視角・E 上下船／互動・F 拿出釣竿・左鍵蓄力拋竿・I 背包・G 切換種子・1–4 切換農具・T 切換時段・R 切換天氣・M 靜音・Esc 選單</p>
    <h4>手機</h4>
    <p class="dim">左下按住拖曳＝移動（搖桿會出現在拇指下）・右側滑動＝轉視角・「釣魚」鈕＝拿竿／蓄力・「互動」鈕＝使用手上工具（長按切換工具）</p>
    <h4>玩法</h4>
    <p class="dim">釣魚賣錢；農地依序翻土、播種、澆水、收成，作物按季節生長；背包可賣出與買種子。一年 32 天、四季各 8 天，現實 24 分鐘＝遊戲 1 天。</p>`;
  const html = () => `
   <div class="mcard"><div class="mh"><b id="menuTitle">選單</b><button type="button" class="modal-close" id="mx" aria-label="關閉選單">✕</button></div>
    <div class="seg tabs" id="tabs" role="group" aria-label="選單頁面">${[["gfx", "畫質"], ["save", "存檔"], ["help", "說明"]].map(([k, n]) => `<button type="button" data-k="${k}" aria-pressed="${k === tab}" class="${k === tab ? "on" : ""}">${n}</button>`).join("")}</div>
    ${tab === "gfx" ? pageGfx() : tab === "save" ? pageSave() : pageHelp()}
   </div>`;
  function cancelImport() { importVersion++; importBusy = false; }
  const render = (focusSelector) => {
    cancelImport();
    root.innerHTML = html();
    wire();
    if (focusSelector) root.querySelector(focusSelector)?.focus({ preventScroll: true });
  };
  const wire = () => {
    const on = (sel, ev, fn) => { const n = root.querySelector(sel); if (n) n[ev] = fn; };
    root.querySelector("#mx").onclick = close;
    root.querySelectorAll("#tabs button").forEach(b => b.onclick = () => { tab = b.dataset.k; render(`[data-k="${tab}"]`); });
    root.querySelectorAll("#tiers button").forEach(b => b.onclick = () => {
      if (b.dataset.t === tierName) return;
      const error = prepareQualityChange(settings, b.dataset.t, collect);
      if (error) return onToast(error);
      // The exact progress is already saved; avoid replacing its rolling backup on pagehide.
      game.setStarted(false);
      location.reload();
    });
    on("#auto", "onchange", e => {
      const auto = e.target.checked;
      if (!saveSettings({ ...settings, auto })) {
        e.target.checked = settings.auto;
        return onToast("無法儲存自動解析度設定");
      }
      settings.auto = auto;
    });
    on("#sv", "onclick", () => {
      if (importBusy) return;
      if (!writeSave(collect())) return onToast(STORAGE_ERROR);
      root.querySelector("#saveTime").textContent = "剛剛";
      onToast("已儲存");
    });
    on("#ld2", "onclick", () => {
      if (importBusy) return;
      const s = readSave();
      if (!s) return onToast("沒有可讀取的存檔");
      restore(s); onToast("已讀取"); close();
    });
    on("#ex", "onclick", () => {
      try {
        onToast(exportSave(collect()) ? "已建立備份下載" : "匯出失敗：目前進度無法驗證");
      } catch (e) { onToast("無法匯出備份，請檢查瀏覽器的下載權限"); }
    });
    on("#imBtn", "onclick", () => { if (!importBusy) root.querySelector("#im").click(); });
    on("#im", "onchange", async e => {
      const file = e.target.files?.[0];
      if (!file || importBusy) return;
      e.target.value = ""; // allow retrying the same file
      importBusy = true;
      const version = ++importVersion;
      try {
        const s = await importSave(file);
        if (!open || version !== importVersion) return; // a dismissed/replaced dialog must not import silently
        if (!writeSave(s)) return onToast("匯入有效，但無法儲存；未變更目前進度");
        restore(s); onToast("已匯入並讀取"); close();
      } catch (err) {
        if (open && version === importVersion) onToast(err.message);
      } finally {
        if (version === importVersion) importBusy = false;
      }
    });
    on("#rs", "onclick", () => {
      if (importBusy || !confirm("確定要清除存檔並重新開始？")) return;
      if (!resetProgress(game)) return onToast("清除存檔失敗，保留目前遊戲");
      location.reload();
    });
  };
  function show() {
    if (open || !game.G.started || game.G.paused || game.inv?.isOpen()) return;
    previousFocus = document.activeElement;
    open = true;
    game.resetInput?.();
    game.G.paused = true;
    root.classList.add("on");
    btn.setAttribute("aria-expanded", "true");
    document.exitPointerLock?.();
    render("#mx");
  }
  function close() {
    if (!open) return;
    cancelImport();
    open = false;
    root.classList.remove("on");
    btn.setAttribute("aria-expanded", "false");
    game.resetInput?.();
    game.G.paused = false;
    const target = previousFocus && previousFocus !== document.body && previousFocus.isConnected && !root.contains(previousFocus)
      ? previousFocus : document.getElementById("view");
    target?.focus?.({ preventScroll: true });
    previousFocus = null;
  }
  btn.onclick = () => (open ? close() : show());
  addEventListener("keydown", e => {
    if (e.defaultPrevented || e.repeat || !game.G.started) return;
    if (e.key === "Escape") {
      if (open || !game.G.paused) { e.preventDefault(); (open ? close() : show()); }
    } else if (open && e.key === "Tab") {
      const nodes = [...root.querySelectorAll(focusable)];
      const first = nodes[0], last = nodes.at(-1), active = document.activeElement;
      if (!root.contains(active) || (e.shiftKey ? active === first : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    }
  });
  root.addEventListener("pointerdown", e => e.stopPropagation());
  return { show, close, isOpen: () => open, refresh: () => { if (open) render("#mx"); } };
}
