import test from 'node:test';
import assert from 'node:assert/strict';
import { protocol, classifyCapture } from '../../scripts/performance/harbour-protocol.mjs';

const p=protocol({PERF_QUALITY:'low',PERF_SAMPLE_MS:'1000'});
const state={tier:'low',weather:'clear',frame:1,bufferWidth:1280,bufferHeight:720,sceneWidth:1280,sceneHeight:720,renderScale:1,sceneCalls:10,sceneTriangles:500,viewport:[1280,720],dpr:1};
const capture={start:state,end:{...state,frame:3},elapsedMs:1001,interrupted:false,gpu:{unmasked:true,renderer:'SwiftShader'},samples:[{...state,frameMs:16,renderedFrame:2},{...state,frameMs:20,renderedFrame:3}]};

test('benchmark uses only allowed quality tiers and tier resolution bounds',()=>{
  assert.equal(p.shortSide,720); assert.equal(protocol({PERF_QUALITY:'ultra'}).shortSide,1080);
  assert.deepEqual(protocol({PERF_SCENE:'all'}).sceneIds,['town','street','coast','harbour']);
  for(const env of [{PERF_QUALITY:'constructor'},{PERF_QUALITY:'high',PERF_SHORT_SIDE:'720'},{PERF_SAMPLE_MS:'1'},{PERF_SCENE:'bad'},{PERF_REPETITIONS:'11'}]) assert.throws(()=>protocol(env));
});
test('software and masked renderers never qualify as hardware evidence',()=>{
  assert.equal(classifyCapture(capture,p).status,'FUNCTIONAL_ONLY');
  assert.equal(classifyCapture({...capture,gpu:{unmasked:false,renderer:'some GPU'}},p).hardwareComparable,false);
  for(const renderer of ['Microsoft Basic Render Driver','lavapipe','Virtual Adreno 1','GDI Generic','Unknown GPU']) assert.equal(classifyCapture({...capture,gpu:{unmasked:true,renderer}},p).status,'FUNCTIONAL_ONLY');
  assert.equal(classifyCapture({...capture,gpu:{unmasked:true,renderer:'Adreno'}},p).status,'HARDWARE_OBSERVATION');
  const slow={...capture,elapsedMs:6000};
  assert.equal(classifyCapture(slow,{...p,sampleMs:6000}).status,'FUNCTIONAL_ONLY');
  assert.equal(classifyCapture({...slow,gpu:{unmasked:true,renderer:'Adreno'}},{...p,sampleMs:6000}).status,'INVALID');
});
test('interrupted, resized, duplicated, erroneous or undersampled captures fail',()=>{
  for(const c of [{...capture,interrupted:true},{...capture,end:{...capture.end,sceneWidth:1024}},{...capture,samples:[capture.samples[0],capture.samples[0]]},{...capture,elapsedMs:5},{...capture,end:{...capture.end,paused:true}},{...capture,end:{...capture.end,dpr:2}},{...capture,start:{...state,sceneCalls:0}},{...capture,samples:[capture.samples[0],{...capture.samples[1],frameMs:0}]}]) assert.equal(classifyCapture(c,p).status,'INVALID');
  assert.equal(classifyCapture(capture,p,['shader failure']).status,'INVALID');
});
