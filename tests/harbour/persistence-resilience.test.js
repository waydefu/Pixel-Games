import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { clearSave, readSave, validate, writeSave } from '../../src/harbour/save.js';
import { COIN_CAP, STACK_CAP, createInventory, getItemInfo } from '../../src/harbour/inventory.js';

const original = globalThis.localStorage;
afterEach(() => { if (original === undefined) delete globalThis.localStorage; else globalThis.localStorage = original; });
const state = (extra = {}) => ({ v: 1, clock: { hour: 12, dayCount: 0 }, player: { x: 60, z: 40, yaw: 0, pitch: 0, mode: 'walk' }, ...extra });
function storage() {
  const data = new Map(), writes = [];
  globalThis.localStorage = {
    getItem(k) { return data.get(k) ?? null; },
    setItem(k, v) { writes.push(k); data.set(k, String(v)); },
    removeItem(k) { data.delete(k); },
  };
  return { data, writes };
}
const plot = (i, j, extra = {}) => ({ i, j, crop: 'rye', tilled: true, watered: true, progress: .5, ...extra });

test('import canonicalizes fish history, rejects prototype-name item IDs and strips unknown markup-bearing fields', () => {
  const raw = JSON.parse(JSON.stringify(state({
    fish: [{ id:'cod', n:'<img src=x onerror=alert(1)>', len:80, evil:'markup' }, { n:'鰻魚', len:70 }, { n:'<script>no</script>', len:100 }, { id:'toString', len:100 }, { id:'tuna', n:'黑鮪魚', len:-1 }],
    inv: { coins: 4, items: { fish_cod:2, fish_toString:3, crop_constructor:4, seed_rye:1 } },
    hidden: '<img src=x>',
  })));
  const out = validate(raw);
  assert.deepEqual(out.fish, [{ id:'cod', n:'鱈魚', len:80 }, { id:'eel', n:'鰻魚', len:70 }]);
  assert.deepEqual(out.inv, { coins:4, items: { fish_cod:2, seed_rye:1 } });
  assert.equal(Object.hasOwn(out, 'hidden'), false);
  assert.equal(JSON.stringify(out).includes('markup'), false);
  assert.equal(raw.fish[0].n.includes('<img'), true, 'migration does not mutate inputs');
});

test('save normalization bounds invalid counters, orientation and repeated plot records without losing known crops', () => {
  const cells = Array.from({ length:36 }, (_, k) => plot(Math.floor(k/6),k%6));
  const out = validate(state({
    inv:{ coins:1e200, items:{ seed_rye:1e200 } },
    player:{ x:20, z:60, yaw:40*Math.PI, pitch:120 },
    boat:{ x:90, z:75, id:'row-2', yaw:20*Math.PI },
    farm:{ site:{x:1e9,z:12}, seedSel:'rye', plots:[...cells, plot(0,0,{crop:'oat'}), plot(6,0)] },
    dex:{ cod:{count:1e100,max:1e200}, eel:{count:2,max:-1} },
  }));
  assert.equal(out.farm.plots.length,36); assert.equal(out.farm.plots[0].crop,'rye');
  assert.equal(out.farm.site,null);
  assert.equal(out.boat.id,'row-2');
  assert.ok(Math.abs(out.boat.yaw)<1e-12); assert.equal(out.player.pitch,1.3);
  assert.equal(out.inv.coins,COIN_CAP); assert.equal(out.inv.items.seed_rye,STACK_CAP);
  assert.equal(out.dex.cod.count,Number.MAX_SAFE_INTEGER); assert.equal(out.dex.cod.max,200);
  assert.equal(out.dex.eel,undefined);
  const repaired = validate(state({farm:{plots:[plot(0,0,{tilled:false}), plot(1,1,{tilled:false,crop:null}), plot(2,2,{crop:null,watered:true,progress:1})]}}));
  assert.equal(repaired.farm.plots.length,2);
  assert.equal(repaired.farm.plots[0].tilled,true);
  assert.equal(repaired.farm.plots[1].watered,false); assert.equal(repaired.farm.plots[1].progress,0);
  assert.equal(validate(state({v:1.5})),null);
  assert.equal(validate(state({player:{x:1e300,z:2}})),null);
});

test('invalid snapshots and future schemas do not modify either storage slot', () => {
  const {data,writes} = storage();
  data.set('aldric.save',JSON.stringify(state()));
  data.set('aldric.save.bak',JSON.stringify(state({weather:'rain'})));
  const before=[...data];
  assert.equal(writeSave(state({player:{x:NaN,z:0}})),false);
  assert.equal(writeSave(state({v:2})),false);
  assert.deepEqual([...data],before); assert.deepEqual(writes,[]);
});

test('rolling backup is retained after a corrupt primary is replaced, and a blocked backup prevents primary overwrite', () => {
  const {data} = storage();
  const backup=JSON.stringify(state({weather:'rain'}));
  data.set('aldric.save','{corrupt'); data.set('aldric.save.bak',backup);
  assert.equal(writeSave(state({weather:'storm'})),true);
  assert.equal(data.get('aldric.save.bak'),backup);
  const goodPrimary=data.get('aldric.save');
  globalThis.localStorage.setItem=(k,v)=> { if(k==='aldric.save.bak') throw Error('quota'); data.set(k,v); };
  assert.equal(writeSave(state({weather:'clear'})),false);
  assert.equal(data.get('aldric.save'),goodPrimary);
  globalThis.localStorage.removeItem=k=> { if(k==='aldric.save.bak') throw Error('blocked'); data.delete(k); };
  assert.equal(clearSave(),false); assert.equal(data.get('aldric.save'),goodPrimary);
});

test('a per-key read failure falls back to the valid backup', () => {
  globalThis.localStorage={getItem(k) { if(k==='aldric.save') throw Error('blocked primary'); return JSON.stringify(state({weather:'rain'})); }};
  assert.equal(readSave().weather,'rain');
});

test('purchasing at capacity or with insufficient funds leaves the wallet unchanged', () => {
  const G={inv:{coins:10,items:{seed_rye:STACK_CAP}},farm:{seedSel:null}}, notes=[], changes=[];
  const inv=createInventory({G,toast:m=>notes.push(m),onChange:()=>changes.push(G.inv.coins)});
  assert.equal(inv.buySeed('rye'),false); assert.equal(inv.coins(),10);
  assert.equal(inv.buySeed('toString'),false);
  assert.equal(inv.take('seed_rye',1),true); assert.equal(inv.buySeed('rye'),true);
  assert.equal(inv.coins(),8); assert.equal(inv.count('seed_rye'),STACK_CAP);
  G.inv={coins:1,items:{}}; assert.equal(inv.buySeed('rye'),false); assert.equal(inv.coins(),1);
  assert.deepEqual(changes,[10,8]); assert.ok(notes.length>=3);
});

test('inventory operations enforce known IDs, positive safe quantities and a measurable actual added count', () => {
  const G={inv:{coins:0,items:{}},farm:{seedSel:null}};
  const inv=createInventory({G,toast:()=>{}});
  for(const id of ['fish_toString','crop_constructor','seed___proto__','herring','__proto__']) {
    assert.equal(getItemInfo(id),null); assert.equal(inv.add(id,1),0); assert.equal(inv.take(id,1),false);
  }
  for(const n of [0,-1,Infinity,0.5,NaN]) {assert.equal(inv.add('fish_cod',n),0); assert.equal(inv.take('fish_cod',n),false);}
  assert.equal(inv.add('fish_cod',199),199); assert.equal(inv.add('fish_cod',5),1); assert.equal(inv.add('fish_cod'),0);
  assert.equal(inv.capacity('fish_cod'),0); assert.equal(inv.take('fish_cod',201),false); assert.equal(inv.take('fish_cod',200),true);
  assert.deepEqual(G.inv.items,{});
});

test('selling credits known item totals only, retains seeds and does not destroy goods when coin capacity is exceeded', () => {
  const G={inv:{coins:7,items:{fish_herring:3,crop_rye:2,seed_rye:5,fish_toString:4}},farm:{seedSel:null}};
  const inv=createInventory({G,toast:()=>{}});
  assert.equal(inv.sellAll(),5); assert.equal(inv.coins(),22);
  assert.deepEqual(G.inv.items,{seed_rye:5,fish_toString:4});
  G.inv={coins:COIN_CAP-1,items:{fish_cod:1}};
  assert.equal(inv.sellAll(),0); assert.equal(inv.coins(),COIN_CAP-1); assert.equal(inv.count('fish_cod'),1);
});

test('older builds never overwrite an existing future-version primary or backup', () => {
  const {data,writes}=storage();
  data.set('aldric.save',JSON.stringify(state({v:2}))); data.set('aldric.save.bak',JSON.stringify(state()));
  assert.equal(readSave().v,1,'old backup remains readable without touching the future save');
  assert.equal(writeSave(state()),false);
  const future=data.get('aldric.save');
  data.set('aldric.save',JSON.stringify(state())); data.set('aldric.save.bak',future);
  assert.equal(writeSave(state({weather:'rain'})),false);
  assert.deepEqual(writes,[]); assert.equal(data.get('aldric.save.bak'),future);
});

test('repeat autosaves of the same canonical snapshot never replace the last distinct rolling backup', () => {
  const {data,writes}=storage();
  const old=state({player:{x:1,z:2}}), latest=state({player:{x:3,z:4,yaw:.123456},inv:{coins:7,items:{fish_cod:2,seed_rye:4}},farm:{plots:[plot(1,0),plot(0,0)]}});
  assert.equal(writeSave(old),true);
  assert.equal(writeSave(latest),true);
  const backup=data.get('aldric.save.bak'); assert.equal(JSON.parse(backup).player.x,1);
  let duplicate=state({...latest,inv:{coins:7,items:{seed_rye:4,fish_cod:2}},farm:{plots:[plot(0,0),plot(1,0)]}});
  assert.equal(writeSave(duplicate),true);
  assert.equal(data.get('aldric.save.bak'),backup);
  assert.equal(writes.filter(k=>k==='aldric.save.bak').length,1);
});
