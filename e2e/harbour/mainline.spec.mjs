import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

async function retainJSON(info, name, value) {
  const path=info.outputPath(name);
  await mkdir(info.outputDir,{recursive:true});
  await writeFile(path,JSON.stringify(value,null,2),'utf8');
  await info.attach(name,{path,contentType:'application/json'});
}

async function verifyPausedFrame(page) {
  const state=await page.evaluate(async()=>{
    const before={time:window.__t,frame:window.__renderer.info.render.frame};
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    return {before,after:{time:window.__t,frame:window.__renderer.info.render.frame},paused:window.__game.G.paused};
  });
  expect(state.paused).toBe(true);
  expect(Number.isInteger(state.before.frame)).toBe(true);
  expect(state.after).toEqual(state.before);
  return state;
}

// Real mainline, full low preset at its specified 720-1080 short-side resolution.
// No rs/tex/veg overrides, no hidden scene, no mocked WebGL or persistent
// storage replacement. The isolated storage-error injection tests real UI safeguards.
test('standalone mainline: offline shaders, controls, inventory and save', async ({ page, context, browserName, isMobile }, testInfo) => {
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const origin = new URL(testInfo.project.use.baseURL).origin;
  await context.route('**/*', async route => {
    const url = route.request().url(); requests.push(url);
    if (new URL(url).origin === origin && new URL(url).pathname === '/') return route.continue();
    errors.push(`Unexpected asset/network request: ${url}`); return route.abort();
  });
  // Same origin data belonging to the previous game must remain untouched.
  await context.addInitScript(() => {
    if (!localStorage.getItem('pixel-games.legacy.migration-sentinel')) localStorage.setItem('pixel-games.legacy.migration-sentinel', 'preserve');
  });
  await page.goto('?q=low&debug=1&hour=12', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 150_000 });
  expect(await page.evaluate(() => window.__failed)).not.toBe(true);
  await expect(page.locator('meta[name="pixel-games-mainline"]')).toHaveAttribute('content', 'saint-aldric');
  const shaderState = await page.evaluate(() => {
    const r = window.__renderer, gl = r.getContext();
    return { programs: r.info.programs.length, linked: r.info.programs.map(p => gl.getProgramParameter(p.program, gl.LINK_STATUS)), width: r.domElement.width, height: r.domElement.height, info: window.__info };
  });
  expect(shaderState.programs).toBeGreaterThan(0);
  expect(shaderState.linked.every(Boolean)).toBe(true);
  expect(Math.min(shaderState.width, shaderState.height)).toBeGreaterThanOrEqual(720);
  expect(Math.min(shaderState.width, shaderState.height)).toBeLessThanOrEqual(1080);
  await page.locator('#go').click();
  await page.waitForFunction(() => window.__game.G.started === true);
  await page.evaluate(() => document.exitPointerLock?.());
  const initial = await page.evaluate(() => window.__game.collect());
  // Desktop keyboard is an actual input path; mobile uses the floating touch stick.
  if (isMobile) {
    await page.locator('#bInv').tap();
  } else {
    await page.keyboard.press('i');
  }
  await expect(page.locator('#inv')).toHaveClass('on');
  await verifyPausedFrame(page);
  await expect(page.locator('#inv')).toHaveAttribute('role', 'dialog');
  // The pause owner is inventory: trying to open a second modal must not
  // expose two incompatible UI states or release pause.
  await page.evaluate(() => window.__menu.show());
  await expect(page.locator('#menu')).not.toHaveClass('on');
  expect(await page.evaluate(() => window.__game.G.paused)).toBe(true);
  await page.locator('#invX').click();
  expect(await page.evaluate(() => window.__game.G.paused)).toBe(false);
  if (!isMobile) {
    await page.keyboard.down('w');
    await page.waitForFunction(([x,z]) => Math.hypot(window.__game.P.x-x, window.__game.P.z-z) > 0.1, [initial.player.x, initial.player.z], { timeout: 30_000 });
    await page.keyboard.up('w');
  } else {
    // CDP sends genuine touch events through the existing joystick listeners.
    const session = await context.newCDPSession(page);
    const v = page.viewportSize(), x = Math.round(v.width * .18), y = Math.round(v.height * .72);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{x,y}] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{x,y:y-45}] });
    await page.waitForFunction(([a,b]) => Math.hypot(window.__game.P.x-a, window.__game.P.z-b) > 0.1, [initial.player.x, initial.player.z], { timeout: 30_000 });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
  await page.locator('#menuBtn').click();
  await expect(page.locator('#menu')).toHaveClass('on');
  await expect(page.locator('#menuBtn')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#menu')).toHaveAttribute('aria-modal', 'true');
  await expect(page.locator('#mx')).toBeFocused();
  const pausedFrame=await verifyPausedFrame(page);
  await expect(page.locator('#tiers button')).toHaveCount(4);
  await expect(page.locator('#tiers button[data-t="low"]')).toHaveAttribute('aria-pressed', 'true');
  const modal = await page.evaluate(() => {
    const card = document.querySelector('#menu .mcard'), r = card.getBoundingClientRect();
    return {
      withinViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      bodyTouch: getComputedStyle(document.body).touchAction,
      cardTouch: getComputedStyle(card).touchAction,
      canvasTouch: getComputedStyle(document.querySelector('#view')).touchAction,
    };
  });
  expect(modal.withinViewport).toBe(true);
  expect(modal.bodyTouch).not.toBe('none');
  expect(modal.cardTouch).toContain('pan-y');
  expect(modal.canvasTouch).toBe('none');
  if (!isMobile) {
    await page.keyboard.press('Shift+Tab');
    await expect(page.locator('#auto')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#mx')).toBeFocused();
    // A quality change must stay in the current live session if the browser
    // refuses a save. Restore the native method before continuing the rest
    // of the existing real persistence E2E.
    const rejected = await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      const settingsBefore = localStorage.getItem('aldric.settings.v1'), resumeBefore = sessionStorage.getItem('aldric.resume');
      let denials = 0;
      Storage.prototype.setItem = function(key, value) {
        if (this === localStorage && key === 'aldric.save') { denials++; throw new DOMException('test denial', 'QuotaExceededError'); }
        return original.call(this, key, value);
      };
      try {
        document.querySelector('[data-t="med"]').click();
        return {
          denials,
          sameSettings: settingsBefore === localStorage.getItem('aldric.settings.v1'),
          sameResume: resumeBefore === sessionStorage.getItem('aldric.resume'),
          started: window.__game.G.started,
          menu: window.__menu.isOpen(),
          toast: document.querySelector('#toast').textContent,
        };
      } finally { Storage.prototype.setItem = original; }
    });
    expect(rejected.denials).toBe(1);
    expect(rejected.sameSettings && rejected.sameResume && rejected.started && rejected.menu).toBe(true);
    expect(rejected.toast).toContain('儲存失敗');
  }
  await page.locator('[data-k="save"]').click();
  await expect(page.locator('[data-k="save"]')).toBeFocused();
  await expect(page.locator('#imBtn')).toBeVisible();
  await page.locator('#sv').click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('aldric.save')));
  expect(saved.v).toBe(1);
  expect(saved.player).toBeTruthy();
  if (!isMobile) {
    const livePlayer = await page.evaluate(() => window.__game.collect().player);
    await page.evaluate(() => {
      window.__testOriginalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (this === localStorage && key === 'aldric.save') throw new DOMException('test denial', 'QuotaExceededError');
        return window.__testOriginalSetItem.call(this, key, value);
      };
    });
    try {
      const incoming = { ...saved, player: { ...saved.player, x: saved.player.x + 2 } };
      await page.locator('#im').setInputFiles({ name: 'save-import.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(incoming)) });
      await expect(page.locator('#toast')).toContainText('未變更目前進度');
      expect(await page.evaluate(() => window.__game.collect().player)).toEqual(livePlayer);
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('aldric.save')))).toEqual(saved);
      await expect(page.locator('#menu')).toHaveClass('on');
    } finally {
      await page.evaluate(() => { Storage.prototype.setItem = window.__testOriginalSetItem; delete window.__testOriginalSetItem; });
    }
  }
  await retainJSON(testInfo,'render-observations.json',{ browserName, isMobile, shaderState, pausedFrame, modal, saved, scope: 'SwiftShader functional evidence, NOT phone FPS or visual approval' });
  if (!isMobile) {
    await page.locator('#mx').click();
    await page.screenshot({ path: testInfo.outputPath('mainline.png') });
  }
  // Mobile/high PNG capture stalls SwiftShader; keep the functional/shader and
  // resolution checks here, with image acceptance reserved for a real GPU.
  expect(await page.evaluate(() => localStorage.getItem('pixel-games.legacy.migration-sentinel'))).toBe('preserve');
  expect(errors).toEqual([]);
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(u => new URL(u).origin === origin && new URL(u).pathname === '/')).toBe(true);
});

// Each full scene boot and shader compile is significant work in SwiftShader.
// Give reload/persistence and loss recovery distinct tests with their own
// meaningful assertions rather than obscuring a slow 3D frame by extending
// the shared test timeout or removing acceptance coverage.
test('saved progress survives full scene rebuild and reload', async ({ page, context }, testInfo) => {
  const errors = [], requests = [], origin = new URL(testInfo.project.use.baseURL).origin;
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await context.route('**/*', async route => {
    const url = route.request().url(); requests.push(url);
    if (new URL(url).origin === origin && new URL(url).pathname === '/') return route.continue();
    errors.push(`Unexpected asset/network request: ${url}`); return route.abort();
  });
  await context.addInitScript(() => localStorage.setItem('pixel-games.legacy.migration-sentinel', 'preserve'));
  await page.goto('?q=low&debug=1&hour=12', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 150_000 });
  expect(await page.evaluate(() => window.__ready)).toBe(true);
  await page.locator('#go').click();
  await page.waitForFunction(() => window.__game.G.started === true);
  // Desktop gameplay requests pointer lock: release it before Playwright
  // clicks a HUD button, exactly as in the full controls test above.
  await page.evaluate(() => document.exitPointerLock?.());
  await page.waitForFunction(() => !document.pointerLockElement);
  await page.locator('#menuBtn').click();
  await expect(page.locator('#menu')).toHaveClass('on');
  await page.locator('[data-k="save"]').click();
  await expect(page.locator('#sv')).toBeVisible();
  await page.locator('#sv').click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('aldric.save')));
  expect(saved.v).toBe(1);
  expect(saved.player).toBeTruthy();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 150_000 });
  expect(await page.evaluate(() => window.__ready)).toBe(true);
  await page.locator('#cont').click();
  const restored = await page.evaluate(() => window.__game.collect());
  expect(Math.abs(restored.player.x - saved.player.x)).toBeLessThan(.1);
  expect(Math.abs(restored.player.z - saved.player.z)).toBeLessThan(.1);
  expect(restored.inv).toEqual(saved.inv);
  expect(await page.evaluate(() => localStorage.getItem('pixel-games.legacy.migration-sentinel'))).toBe('preserve');
  expect(errors).toEqual([]);
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(u => new URL(u).origin === origin && new URL(u).pathname === '/')).toBe(true);
});

test('desktop WebGL context loss preserves progress and halts invalid frames', async ({ page, isMobile }, testInfo) => {
  test.skip(isMobile, 'Desktop WEBGL_lose_context scope; real mobile driver recovery remains NOT RUN');
  await page.goto('?q=low&debug=1&hour=12', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 150_000 });
  expect(await page.evaluate(() => window.__ready)).toBe(true);
  await page.locator('#go').click();
  const loss = await page.evaluate(() => {
    const gl = window.__renderer.getContext(), ext = gl.getExtension('WEBGL_lose_context');
    if (!ext) return false;
    ext.loseContext(); return true;
  });
  expect(loss).toBe(true);
  await expect(page.locator('#gpu-recovery')).toBeVisible();
  const recovery = await page.evaluate(async () => {
    const before = window.__perfState().frame;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {before, after:window.__perfState().frame, lost:window.__perfState().contextLost,
      started:window.__game.G.started, paused:window.__game.G.paused,
      validSave:!!window.__save.readSave()};
  });
  expect(recovery.lost && recovery.paused && recovery.validSave).toBe(true);
  expect(recovery.started).toBe(false);
  expect(recovery.after).toBe(recovery.before);
  await retainJSON(testInfo,'context-loss-recovery.json', recovery);
});

// file:// is part of the deliverable, not inferred from a localhost pass.
test('downloaded HTML boots without a server or network', async ({ page, context, isMobile }, testInfo) => {
  test.skip(isMobile, 'Desktop file:// scope; mobile file manager remains manual acceptance');
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await context.route('**/*', async route => { const url = new URL(route.request().url()); if (url.protocol === 'file:' && url.pathname.endsWith('/index.html')) return route.continue(); requests.push(url.href); await route.abort(); });
  const { pathToFileURL } = await import('node:url');
  const { resolve } = await import('node:path');
  const url = pathToFileURL(resolve('dist/index.html'));
  url.search = '?debug=1'; // No preset override: cover the shipping default high path, including AO/bloom/MSAA.
  await page.goto(url.href);
  await page.waitForFunction(() => window.__ready === true || window.__failed === true, null, { timeout: 150_000 });
  expect(await page.evaluate(() => window.__ready)).toBe(true);
  const state = await page.evaluate(() => {
    const r=window.__renderer, gl=r.getContext();
    return { tier: window.__info.tier, shortSide: Math.min(r.domElement.width,r.domElement.height), linked:r.info.programs.map(p=>gl.getProgramParameter(p.program,gl.LINK_STATUS)) };
  });
  expect(state.tier).toBe('high');
  expect(state.shortSide).toBeGreaterThanOrEqual(1080);
  expect(state.shortSide).toBeLessThanOrEqual(1440);
  expect(state.linked.length).toBeGreaterThan(0);
  expect(state.linked.every(Boolean)).toBe(true);
  await retainJSON(testInfo,'default-high-offline.json',state);
  expect(errors).toEqual([]);
  expect(requests).toEqual([]);
  // Default-high shader/state evidence above is retained; visual approval remains #120.
});
