// Inventory and market: coins + items in G.inv (saved), the bag panel (I key / touch button) and the market stall panel (E at the stall).
// Items: seed_<crop>, crop_<crop>, fish_<fishId>. Stacks are capped per item.
export const CROPS = {   // medieval crops only (no potato, tomato, maize). days = game days to ripen; seasons = sowing seasons (0 spring,1 summer,2 autumn)
  barley: { n: "大麥", seasons: [0], days: 6, yield: 4, price: 3, color: 0xd8b44a },
  oat: { n: "燕麥", seasons: [0], days: 5, yield: 4, price: 2, color: 0xc9a86a },
  rye: { n: "黑麥", seasons: [2], days: 8, yield: 4, price: 3, winter: true, color: 0xb89a4a },   // sown in autumn, slow growth through winter
  flax: { n: "亞麻", seasons: [0], days: 6, yield: 2, price: 5, color: 0x6f8fd0 },
  pea: { n: "豌豆", seasons: [0, 1], days: 4, yield: 3, price: 4, color: 0xc7d86a },
  turnip: { n: "蕪菁", seasons: [1, 2], days: 3, yield: 2, price: 3, color: 0xb9a0c8 },
  cabbage: { n: "甘藍", seasons: [0, 1], days: 5, yield: 2, price: 5, color: 0x9fc96a },
  leek: { n: "韭蔥", seasons: [0, 1], days: 5, yield: 2, price: 4, color: 0xe6f0c8 },
};
export const CROP_IDS = Object.keys(CROPS);
export const FISH_PRICE = { herring: { n: "鯡魚", price: 3 }, mackerel: { n: "鯖魚", price: 4 }, plaice: { n: "比目魚", price: 5 }, bass: { n: "海鱸", price: 7 }, cod: { n: "鱈魚", price: 6 }, eel: { n: "鰻魚", price: 9 }, salmon: { n: "鮭魚", price: 12 }, tuna: { n: "黑鮪魚", price: 20 } };
export const SEASON_NAMES = ["春", "夏", "秋", "冬"];
export const STACK_CAP = 200;
export const COIN_CAP = Number.MAX_SAFE_INTEGER;
export function getItemInfo(id) {
  if (typeof id !== "string") return null;
  const separator = id.indexOf("_");
  if (separator < 1) return null;
  const kind = id.slice(0, separator), name = id.slice(separator + 1);
  const list = kind === "seed" || kind === "crop" ? CROPS : kind === "fish" ? FISH_PRICE : null;
  if (!list || !Object.hasOwn(list, name)) return null;
  const item = list[name];
  return { name: kind === "seed" ? item.n + "種子" : item.n, kind, price: kind === "seed" ? 0 : item.price };
}
const seedCost = c => Math.max(1, CROPS[c].price - 1);
const itemName = id => getItemInfo(id)?.name || "未知物品";
const amount = n => Number.isSafeInteger(n) && n > 0;
const safeBalance = n => Number.isSafeInteger(n) && n >= 0;

export function createInventory({ G, toast, onChange, onPause }) {
  const I = () => G.inv;                       // read through G each time: restore() replaces G.inv
  const count = id => getItemInfo(id) && Object.hasOwn(I().items, id) && amount(I().items[id]) ? Math.min(STACK_CAP, I().items[id]) : 0;
  const capacity = id => getItemInfo(id) ? STACK_CAP - count(id) : 0;
  const add = (id, n = 1) => {
    if (!getItemInfo(id) || !amount(n)) return 0;
    const added = Math.min(capacity(id), n);
    if (added) { I().items[id] = count(id) + added; onChange?.(); }
    return added;
  };
  const take = (id, n = 1) => {
    const held = count(id);
    if (!getItemInfo(id) || !amount(n) || held < n) return false;
    if (held === n) delete I().items[id]; else I().items[id] = held - n;
    onChange?.(); return true;
  };
  const sellAll = () => {
    const selling = [];
    let gain = 0, n = 0;
    for (const id of Object.keys(I().items)) {
      const info = getItemInfo(id), held = count(id);
      if (!info?.price || !held) continue;
      selling.push(id); gain += info.price * held; n += held;
    }
    if (!n) { toast("沒有可賣的作物或魚"); return 0; }
    if (!safeBalance(I().coins) || I().coins > COIN_CAP - gain) { toast("金幣已達上限，無法賣出"); return 0; }
    for (const id of selling) delete I().items[id];
    I().coins += gain; onChange?.(); toast("賣出 " + n + " 件，得 " + gain + " 金幣"); render(); return n;
  };
  const buySeed = c => {
    if (!Object.hasOwn(CROPS, c)) return false;
    const id = "seed_" + c, cost = seedCost(c);
    if (!capacity(id)) { toast("種子背包已滿，無法購買"); return false; }
    if (!safeBalance(I().coins) || I().coins < cost) { toast("金幣不足（需要 " + cost + "）"); return false; }
    I().coins -= cost; I().items[id] = count(id) + 1;
    onChange?.(); toast("買了一包" + CROPS[c].n + "種子（-" + cost + "）"); render(); return true;
  };
  // ---------------------------------------------------------------- panel
  const el = typeof document !== "undefined" ? document.getElementById("inv") : null;
  let open = false, mode = "bag", previouslyFocused = null;
  el?.addEventListener("pointerdown", e => e.stopPropagation());
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  function render() {
    if (!el) return;
    const focused = el.contains(document.activeElement) ? document.activeElement : null;
    const focusedId = focused?.id, focusedSeed = focused?.dataset.buy;
    const items = I().items, seedRows = CROP_IDS.filter(c => items["seed_" + c]).map(c => `<div class="ir"><span>${esc(itemName("seed_" + c))}</span><b>×${count("seed_" + c)}</b></div>`).join("") || '<p class="dim">沒有種子</p>';
    const cropRows = Object.keys(items).filter(k => getItemInfo(k)?.kind === "crop").map(k => `<div class="ir"><span>${esc(itemName(k))}</span><b>×${count(k)}</b></div>`).join("") || '<p class="dim">沒有作物</p>';
    const fishRows = Object.keys(items).filter(k => getItemInfo(k)?.kind === "fish").map(k => `<div class="ir"><span>${esc(itemName(k))}</span><b>×${count(k)}</b></div>`).join("") || '<p class="dim">沒有魚</p>';
    const sel = CROP_IDS.includes(G.farm.seedSel) ? G.farm.seedSel : null;
    const bag = `<h4>種子　<small class="dim">按 G 切換選取${sel ? "：" + esc(CROPS[sel].n) : ""}</small></h4>${seedRows}<h4>作物</h4>${cropRows}<h4>魚</h4>${fishRows}`;
    const market = `<h4>購買種子</h4><div class="grid2">${CROP_IDS.map(c => `<button data-buy="${c}">${esc(CROPS[c].n)} (${seedCost(c)} 金)</button>`).join("")}</div>
      <h4>賣出</h4><p class="dim">作物與魚都以固定單價收購，一鍵全部賣出。</p><button id="invSell" class="wide">全部賣出</button>`;
    el.innerHTML = `<div class="mcard"><div class="mh"><b id="invTitle">${mode === "market" ? "市集攤位" : "背包"}</b><button id="invX" class="modal-close" type="button" aria-label="關閉背包">✕</button></div>
      <p class="coins">金幣 <b>${safeBalance(I().coins) ? I().coins : 0}</b></p>${mode === "market" ? market : bag}
      ${mode === "bag" ? '<p class="dim">I 開關背包・E 農地互動・G 切換種子・F 釣竿</p>' : ""}</div>`;
    el.querySelector("#invX").onclick = close;
    el.querySelectorAll("[data-buy]").forEach(b => b.onclick = () => buySeed(b.dataset.buy));
    const s = el.querySelector("#invSell"); if (s) s.onclick = sellAll;
    if (focused) { const next = [...el.querySelectorAll("button")].find(b => focusedId ? b.id === focusedId : b.dataset.buy === focusedSeed); (next || el.querySelector("#invX"))?.focus(); }
  }
  function show(m) {
    if (!el || (G.paused && !open)) return;
    if (!open) previouslyFocused = document.activeElement;
    mode = m; open = true; G.paused = true; onPause?.(); document.exitPointerLock?.();
    render(); el.classList.add("on"); el.querySelector("#invX")?.focus();
  }
  function close() {
    if (!open) return;
    open = false; el?.classList.remove("on"); G.paused = false; onPause?.();
    const target = previouslyFocused?.isConnected && previouslyFocused !== document.body ? previouslyFocused : document.getElementById("view");
    target?.focus?.({preventScroll:true}); previouslyFocused = null;
  }
  el?.addEventListener("keydown", e => {
    if (!open || e.key !== "Tab") return;
    const controls = [...el.querySelectorAll("button:not([disabled])")];
    const first = controls[0], last = controls[controls.length - 1];
    if (!first) { e.preventDefault(); return; }
    if (!el.contains(document.activeElement) || (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
      e.preventDefault(); (e.shiftKey ? last : first).focus();
    }
  });
  return {
    add, take, count, capacity, sellAll, buySeed,
    toggle: () => { if (open) close(); else if (!G.paused) show("bag"); },
    openMarket: () => show("market"),
    isOpen: () => open, close, refresh: () => { if (open) render(); },
    coins: () => I().coins,
  };
}
