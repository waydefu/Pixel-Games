import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { advanceFarmPlots, createFarm, isFarmSiteUsable } from '../../src/harbour/farm.js';
import { CROPS, STACK_CAP, createInventory } from '../../src/harbour/inventory.js';

const plot = (crop, watered=true, progress=0) => ({ i:0,j:0,tilled:true,crop,watered,progress });
const seasonAt = t => ({season:Math.floor(((t%32)+32)%32/8)});
const approximately=(a,b)=>assert.ok(Math.abs(a-b)<1e-9,`${a} != ${b}`);

test('midnight split applies the old day watering before resetting the new day',()=>{
  const p=plot('rye');
  const result=advanceFarmPlots([p],1.75,2.25,seasonAt,false);
  approximately(p.progress,(.25+.25*.5)/CROPS.rye.days);
  assert.equal(p.watered,false); assert.equal(result.changed,true); assert.equal(result.grew,true);
  assert.equal(result.frostLoss,0);
});

test('rain keeps crops watered across midnight and a dry exact midnight resets watering',()=>{
  const p=plot('rye',false);
  advanceFarmPlots([p],1.75,2.25,seasonAt,true);
  approximately(p.progress,.5/CROPS.rye.days); assert.equal(p.watered,true);
  const before=p.progress;
  advanceFarmPlots([p],2.75,3,seasonAt,false);
  approximately(p.progress-before,.25/CROPS.rye.days); assert.equal(p.watered,false);
});

test('season boundary preserves winter rye growth at reduced rate and frost removes non-hardy plants once',()=>{
  const rye=plot('rye'), cabbage=plot('cabbage');
  const result=advanceFarmPlots([rye,cabbage],23.75,24.25,seasonAt,true);
  approximately(rye.progress,(.25+.25*.3)/CROPS.rye.days);
  assert.equal(cabbage.crop,null); assert.equal(cabbage.watered,false); assert.equal(cabbage.progress,0);
  assert.equal(result.frostLoss,1);
  assert.equal(advanceFarmPlots([rye,cabbage],24.25,24.26,seasonAt,true).frostLoss,0);
});

test('mid-day season transition is integrated using the actual calendar rather than a fixed midnight',()=>{
  const p=plot('rye');
  const calendar=t=>seasonAt(t+.4);
  advanceFarmPlots([p],23.4,23.8,calendar,true);
  approximately(p.progress,(.2+.2*.3)/CROPS.rye.days);
});

test('backward and large clock jumps do not invent crop growth; winter snapshots are normalized',()=>{
  const p=plot('rye',true,.25), q=plot('pea',true,.4);
  advanceFarmPlots([p,q],2,4.1,seasonAt,false);
  assert.equal(p.progress,.25); assert.equal(q.progress,.4); assert.equal(p.watered,false);
  advanceFarmPlots([p,q],4.1,3,seasonAt,false); assert.equal(p.progress,.25);
  const result=advanceFarmPlots([p,q],28,28,seasonAt,false);
  assert.equal(result.frostLoss,1); assert.equal(q.crop,null); assert.equal(p.progress,.25);
});

function fixture() {
  const W={wall:{pts:[{x:-20,z:-20},{x:20,z:-20},{x:20,z:20},{x:-20,z:20}]}, coastS:()=>-80, H:()=>3,
    normal:()=>[0,1,0], roadDistAt:()=>100, inSquare:()=>false, buildings:[], square:{x:0,z:0,rot:0}};
  const G={paused:false, dayCount:0, hour:12, water:3, tool:'hoe', inv:{coins:10,items:{seed_oat:1}}, farm:{site:{x:60,z:0},plots:[],seedSel:'oat'}};
  const scene=new THREE.Scene(), notes=[];
  const inv=createInventory({G,toast:m=>notes.push(m)});
  const calendar=t=>seasonAt(t??(G.dayCount+G.hour/24));
  const farm=createFarm({W,scene,csm:{setupMaterial(){}},G,inv,toast:m=>notes.push(m),calendar});
  const use=tool=>{farm.setTool(tool); return farm.use(G.farm.site.x-5,G.farm.site.z-5);};
  return {W,G,scene,notes,inv,farm,use};
}

test('full real farm interaction: till, valid seed consumption, one watering, growth, harvest capacity and sale',()=>{
  const {G,inv,farm,use}=fixture();
  use('seed'); assert.equal(G.farm.plots.length,0); assert.equal(inv.count('seed_oat'),1);
  use('hoe'); assert.equal(G.farm.plots.length,1); assert.equal(G.farm.plots[0].tilled,true);
  use('seed'); assert.equal(inv.count('seed_oat'),0); assert.equal(G.farm.plots[0].crop,'oat');
  use('bucket'); use('bucket'); assert.equal(G.water,2); assert.equal(G.farm.plots[0].watered,true);
  // In spring use five one-day rainy intervals. Rain growth is one full crop day per day.
  for(let d=1;d<=5;d++){G.dayCount=d;farm.update(.1,'rain');}
  assert.equal(G.farm.plots[0].progress,1);
  inv.add('crop_oat',STACK_CAP-2);
  use('sickle'); assert.equal(G.farm.plots[0].crop,'oat'); assert.equal(inv.count('crop_oat'),STACK_CAP-2);
  inv.take('crop_oat',4); use('sickle');
  assert.equal(inv.count('crop_oat'),STACK_CAP-2); assert.equal(G.farm.plots[0].crop,null);
  assert.equal(G.farm.plots[0].tilled,true); assert.equal(G.farm.plots[0].watered,false);
  assert.equal(inv.sellAll(),STACK_CAP-2); assert.equal(inv.coins(),10+(STACK_CAP-2)*CROPS.oat.price);
});

test('out-of-season sowing and failed actions neither consume a seed nor create empty plots',()=>{
  const {G,inv,farm,use}=fixture();
  use('sickle'); assert.equal(G.farm.plots.length,0);
  use('hoe'); G.dayCount=8; farm.restore('clear'); use('seed');
  assert.equal(inv.count('seed_oat'),1); assert.equal(G.farm.plots[0].crop,null);
});

test('restoring a valid alternate farm site moves fence geometry, preserves crop data and does not leak scene meshes',()=>{
  const {W,G,scene,farm}=fixture();
  const fence=scene.getObjectByName('farm-fence-posts'), before=new THREE.Matrix4(), after=new THREE.Matrix4();
  fence.getMatrixAt(0,before);
  const count=scene.children.length;
  const crop=plot('rye',false,.43);
  G.farm={site:{x:0,z:60},plots:[crop],seedSel:'rye'};
  assert.equal(isFarmSiteUsable(W,G.farm.site),true); farm.restore('rain');
  fence.getMatrixAt(0,after);
  assert.ok(Math.abs(after.elements[12]-before.elements[12]+60)<1e-5);
  assert.ok(Math.abs(after.elements[14]-before.elements[14]-60)<1e-5);
  assert.equal(scene.children.length,count); assert.equal(crop.progress,.43); assert.equal(crop.watered,true);
  G.farm.site={x:1e99,z:0}; farm.restore('clear');
  assert.equal(isFarmSiteUsable(W,G.farm.site),true); assert.equal(scene.children.length,count);
});

test('crop growth redraws are throttled without changing numerical growth, while rain transitions redraw immediately',()=>{
  const {G,scene,farm}=fixture();
  G.farm.plots=[plot('rye',false)]; farm.restore('clear');
  const mesh=scene.getObjectByName('farm-crops'), version=mesh.instanceMatrix.version;
  for(let i=0;i<10;i++) { G.hour+=.001;farm.update(.01,'clear'); }
  assert.equal(mesh.instanceMatrix.version,version,'no frame-by-frame matrix upload');
  const before=G.farm.plots[0].progress; assert.ok(before>0);
  G.hour+=.001; farm.update(.01,'rain');
  assert.ok(mesh.instanceMatrix.version>version,'rain watering forces immediate redraw');
  assert.ok(G.farm.plots[0].progress>before);
});
