import { chromium } from '@playwright/test';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { protocol, classifyCapture, SCENES } from './harbour-protocol.mjs';

// Measure the actual standalone build, not a legacy HD-2D scene or a mock.
const p = protocol();
const artifact = resolve('dist/index.html');
const html = await readFile(artifact, 'utf8');
const sha = html.match(/name="pixel-games-build" content="([a-f0-9]{40})"/)?.[1];
if (!sha || !html.includes('name="pixel-games-mainline" content="saint-aldric"')) throw Error('Run npm run build for the Saint Aldric standalone artifact first');
const git = (...args) => { const r = spawnSync('git',args,{encoding:'utf8'}); return r.status===0?r.stdout.trim():null; };
const commit = git('rev-parse','HEAD'), changes = git('status','--porcelain','--untracked-files=normal');
const output = resolve(process.env.PERF_OUTPUT_DIR ?? join('performance-output','harbour',new Date().toISOString().replace(/[:.]/g,'-')));
await mkdir(output,{recursive:true});
const result = {
  schemaVersion:1, protocolVersion:'saint-aldric-fixed-camera-v1', createdAt:new Date().toISOString(), sourceCommit:sha,
  gitHead:commit, cleanSource:commit===sha && changes==='', artifactSha256:createHash('sha256').update(html).digest('hex'),
  protocol:p, host:{os:`${os.platform()} ${os.release()} ${os.arch()}`, cpu:os.cpus()[0]?.model, memoryBytes:os.totalmem()},
  browserVersion:null, metric:'RAF spacing between distinct completed game callbacks; NOT GPU timing or actual display FPS',
  thermalAcceptance:'NOT RUN', mobileDeviceAcceptance:'NOT RUN', gpuTime:'NOT RUN', results:[], errors:[],
};
let browser;
try {
  browser = await chromium.launch({headless:p.headless, ...(process.env.PERF_BROWSER_PATH ? {executablePath:process.env.PERF_BROWSER_PATH} : {}), ...(p.software?{args:['--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}: {})});
  result.browserVersion = browser.version();
  for (const scenario of p.sceneIds) for(let iteration=1;iteration<=p.repetitions;iteration++) {
    const row={scenario,iteration,status:'INVALID',errors:[]}; result.results.push(row);
    console.log(`${scenario} (${p.tier}) ${iteration}/${p.repetitions}`);
    const ctx = await browser.newContext({viewport:p.viewport,deviceScaleFactor:1});
    try {
      const page=await ctx.newPage();
      await ctx.route('**/*',async route=>{
        const u=new URL(route.request().url());
        if(u.protocol==='file:'&&u.pathname===pathToFileURL(artifact).pathname) return route.continue();
        row.errors.push(`External request: ${u.href}`); return route.abort();
      });
      page.on('pageerror',e=>row.errors.push(e.message));
      page.on('console',m=>{if(m.type()==='error')row.errors.push(m.text());});
      const u=pathToFileURL(artifact); u.search=new URLSearchParams({debug:'1',q:p.tier,cam:String(SCENES[scenario].cam),hour:'12',doy:'182',wx:'clear',still:'1',rs:String(p.shortSide),noscale:'1'}).toString();
      const bootStart=Date.now();
      await page.goto(u.href,{waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>window.__ready===true||window.__failed,null,{timeout:150000});
      const boot=await page.evaluate(()=>({ready:window.__ready,failed:window.__failed||null,debug:typeof window.__perfState==='function'}));
      if(!boot.ready||!boot.debug) throw Error(`Mainline startup failed: ${JSON.stringify(boot)}`);
      row.bootWallMs=Date.now()-bootStart;
      await page.waitForTimeout(p.warmupMs);
      const capture=await page.evaluate(async sampleMs=>{
        const r=window.__renderer, gl=r.getContext(), ext=gl.getExtension('WEBGL_debug_renderer_info');
        const gpu={vendor:gl.getParameter(ext?ext.UNMASKED_VENDOR_WEBGL:gl.VENDOR),renderer:gl.getParameter(ext?ext.UNMASKED_RENDERER_WEBGL:gl.RENDERER),unmasked:!!ext};
        const state=()=>{const s=window.__perfState();return {...s,visible:document.visibilityState,hidden:s.hidden||document.hidden,contextLost:s.contextLost||gl.isContextLost(),viewport:[innerWidth,innerHeight],dpr:devicePixelRatio,
          resources:{geometries:r.info.memory.geometries,textures:r.info.memory.textures,programs:r.info.programs?.length??null},lastRender:{...r.info.render}};};
        const start=state(), startAt=performance.now(), samples=[]; let lastAt=null,lastFrame=start.frame,interrupted=false,raf;
        const rejectChange=()=>{interrupted=true;};
        document.addEventListener('visibilitychange',rejectChange);
        r.domElement.addEventListener('webglcontextlost',rejectChange);
        await new Promise(done=>{
          const timer=setTimeout(()=>{cancelAnimationFrame(raf);done();},sampleMs+3000);
          const sample=now=>{
            const s=state();
            if(s.hidden||s.contextLost||s.paused)interrupted=true;
            if(s.frame!==lastFrame){
              if(lastAt!==null) samples.push({atMs:now-startAt,frameMs:now-lastAt,renderedFrame:s.frame,bufferWidth:s.bufferWidth,bufferHeight:s.bufferHeight,sceneWidth:s.sceneWidth,sceneHeight:s.sceneHeight,renderScale:s.renderScale,viewport:s.viewport,dpr:s.dpr,sceneCalls:s.sceneCalls??null,sceneTriangles:s.sceneTriangles??null});
              lastFrame=s.frame;lastAt=now;
            }
            if(now-startAt>=sampleMs){clearTimeout(timer);done();}else raf=requestAnimationFrame(sample);
          }; raf=requestAnimationFrame(sample);
        });
        document.removeEventListener('visibilitychange',rejectChange);
        r.domElement.removeEventListener('webglcontextlost',rejectChange);
        return {gpu,start,end:state(),samples,elapsedMs:performance.now()-startAt,interrupted};
      },p.sampleMs);
      Object.assign(row,capture,classifyCapture(capture,p,row.errors));
      if(p.screenshot && row.status!=='INVALID') {
        row.screenshot=`${scenario}-${iteration}.png`;
        await page.screenshot({path:join(output,row.screenshot)});
        Object.assign(row,classifyCapture(capture,p,row.errors));
      }
    } catch(e) { row.errors.push(String(e)); row.status='INVALID'; row.hardwareComparable=false; }
    finally { await ctx.close(); }
  }
}catch(e){result.errors.push(String(e));}finally{await browser?.close();}
result.complete=result.results.length===p.sceneIds.length*p.repetitions && !result.errors.length && result.results.every(r=>r.status!=='INVALID');
result.hardwareComparable=result.complete && result.cleanSource && result.results.every(r=>r.hardwareComparable);
await writeFile(join(output,'result.json'),JSON.stringify(result,null,2)+'\n');
console.log(`Report: ${join(output,'result.json')}\n${result.complete?'CAPTURED':'INCOMPLETE'}; hardware comparison: ${result.hardwareComparable?'eligible with identical conditions':'NOT VALIDATED'}`);
if(!result.complete)process.exitCode=1;
