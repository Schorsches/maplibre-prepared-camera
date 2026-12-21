import {test, expect} from '@playwright/test';
import {openFixture, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};
const leftovers = () => ({snapshots: document.querySelectorAll('.prepared-camera-snapshot').length,
  canvases: [...document.querySelectorAll('.maplibregl-canvas')].filter(c => !c.closest('.prepared-camera-probe')).length});

test('a tap mid-flight stops the camera where it is', async ({page}) => {
  await openFixture(page, 'delay=60');
  const {x, y} = await page.locator('#map').boundingBox();
  await page.exposeFunction('press', async () => { await page.mouse.move(x + 200, y + 200); await page.mouse.down(); });
  const r = await page.evaluate(async t => {
    let at;
    camera.addEventListener('flightprogress', e => {
      if (at || e.detail.k < 0.4) return;
      at = camera.map.getCenter().toArray();
      press();
    });
    const error = await camera.flyTo(t).then(() => null, e => e.name);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return {error, at, now: camera.map.getCenter().toArray(), moving: camera.map.isMoving()};
  }, {...berlin, duration: 1600});
  expect(r.error).toBe('AbortError');
  expect(r.moving).toBe(false);
  // Stopped on the way: neither back at the origin (8.37) nor at the destination.
  expect(r.now[0]).toBeGreaterThanOrEqual(r.at[0]);
  expect(r.now[0]).toBeLessThan(13.3);
  expect(r.now[0]).toBeGreaterThan(8.5);
});

for (const stage of ['measure', 'preparation', 'warm-up', 'flight']) {
  test(`aborting during ${stage} leaves nothing behind and never shows a warm-up pose`, async ({page}) => {
    await openFixture(page, 'delay=160');
    const r = await page.evaluate(async ([t, stage, leftovers]) => {
      const c = new AbortController(), m = camera.map;
      const origin = m.getCenter().toArray();
      if (stage === 'measure') queueMicrotask(() => c.abort());
      // The trace is synchronous; abort a few frames after the probe exists, between measuring and the flight.
      if (stage === 'preparation') { const n = {v: 0}; const probe = () => document.querySelector('.prepared-camera-probe');
        const tick = () => { if (c.signal.aborted) return; if (probe() && ++n.v > 4) c.abort(); else requestAnimationFrame(tick); };
        requestAnimationFrame(tick); }
      if (stage === 'warm-up') new MutationObserver((_, o) => { if (document.querySelector('.prepared-camera-snapshot')) { o.disconnect(); setTimeout(() => c.abort(), 30); } })
        .observe(m.getContainer(), {childList: true, subtree: true});
      let flightCenter;
      if (stage === 'flight') camera.addEventListener('flightprogress', e => { if (!c.signal.aborted && e.detail.k > 0.3) { flightCenter = m.getCenter().toArray(); c.abort(); } });
      const error = await camera.flyTo(t, c.signal).then(() => null, e => e.name);
      await new Promise(r => setTimeout(r, 400));
      return {error, origin, flightCenter, now: m.getCenter().toArray(), ...(eval('(' + leftovers + ')')())};
    }, [{...berlin, duration: 1600}, stage, leftovers.toString()]);
    console.log(stage, JSON.stringify(r));
    expect(r.error).toBe('AbortError');
    expect(r.snapshots).toBe(0);
    expect(r.canvases).toBe(1);
    if (stage === 'flight') expect(r.now[0]).toBeCloseTo(r.flightCenter[0], 1);
    else expect(r.now).toEqual(r.origin);
  });
}

test('a second fly mid-flight continues from the live camera without holes', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await audit(page, async t => {
    let second, at;
    camera.addEventListener('flightprogress', e => {
      if (second || e.detail.k < 0.5) return;
      at = camera.map.getCenter().toArray();
      second = camera.flyTo({center: [4.352, 50.847], zoom: 11, duration: 1200});
    });
    const first = await camera.flyTo(t).then(() => 'done', e => e.name);
    let firstMove;
    camera.map.once('move', () => { firstMove = camera.map.getCenter().toArray(); });
    const result = await second;
    return {first, at, firstMove, mode: result.mode, end: camera.map.getCenter().toArray()};
  }, {...berlin, duration: 1600});
  console.log('overlap', JSON.stringify(r));
  expect(r.value.first).toBe('AbortError');
  expect(r.value.mode).toBe('flight');
  expect(r.value.end[0]).toBeCloseTo(4.352, 3);
  expect(r.framesWithHoles).toBe(0);
  expect(r.value.firstMove[0]).not.toBeCloseTo(8.37, 1);
});

test('resizing the map mid-flight neither stops nor rewinds it', async ({page}) => {
  await openFixture(page, 'delay=60');
  await page.exposeFunction('shrink', () => page.setViewportSize({width: 700, height: 520}));
  const r = await page.evaluate(async t => {
    let asked = false;
    camera.addEventListener('flightprogress', e => { if (!asked && e.detail.k > 0.3) { asked = true; shrink(); } });
    const result = await camera.flyTo(t).catch(e => ({error: e.name}));
    return {result, lng: camera.map.getCenter().lng};
  }, {...berlin, duration: 1600});
  expect(r.result.mode).toBe('flight');
  expect(r.lng).toBeCloseTo(berlin.center[0], 3);
});

test('an external camera move takes control without being stopped by the plugin', async ({page}) => {
  await openFixture(page, 'delay=10');
  const r = await page.evaluate(async t => {
    let started = false;
    camera.addEventListener('flightprogress', e => { if (!started && e.detail.k > 0.2) { started = true;
      setTimeout(() => camera.map.flyTo({center: [4, 51], zoom: 8, duration: 300, prepared: false}), 0); } });
    const error = await camera.flyTo(t).then(() => null, e => e.name);
    await camera.map.once('moveend');
    return {error, lng: camera.map.getCenter().lng};
  }, {...berlin, duration: 2000});
  expect(r.error).toBe('AbortError');
  expect(r.lng).toBeCloseTo(4, 3);
});

test('uninstall and style changes mid-flight release everything and keep the map', async ({page}) => {
  await openFixture(page, 'delay=60');
  const r = await page.evaluate(async t => {
    const m = camera.map; let changed = false;
    camera.addEventListener('flightprogress', e => { if (!changed && e.detail.k > 0.3) { changed = true;
      m.setStyle({version: 8, sources: {}, layers: [{id: 'bg', type: 'background', paint: {'background-color': '#378571'}}]}); } });
    const result = await camera.flyTo(t).catch(e => ({mode: e.name})), styled = result.mode;
    const afterStyle = [m.isMoving(), +m.getCenter().lng.toFixed(3)];
    const pending = camera.flyTo({center: [8.37, 49.19], zoom: 10, duration: 1600}).then(() => null, e => e.name);
    new MutationObserver((_, o) => { if (document.querySelector('.prepared-camera-snapshot')) { o.disconnect(); camera.uninstall(); } })
      .observe(m.getContainer(), {childList: true, subtree: true});
    setTimeout(() => camera.uninstall(), 600);
    const destroyError = await pending;
    await new Promise(r => setTimeout(r, 300));
    return {styled, heldMs: result.heldMs, afterStyle, destroyError, nodes: document.querySelectorAll('.prepared-camera-probe, .prepared-camera-snapshot').length, canvases: document.querySelectorAll('.maplibregl-canvas').length, restored: !Object.hasOwn(m, 'flyTo')};
  }, {...berlin, duration: 1600});
  console.log('teardown', JSON.stringify(r));
  expect(r.styled).toBe('flight');
  // The route's tiles belong to the old style: waiting for them would only slow the flight down.
  expect(r.heldMs).toBeLessThan(100);
  expect(r.afterStyle).toEqual([false, berlin.center[0]]);
  expect(r.destroyError).toBe('AbortError');
  expect(r.nodes).toBe(0);
  expect(r.canvases).toBe(1);
  expect(r.restored).toBe(true);
});

test('a drag mid-flight takes over and keeps panning the map', async ({page}) => {
  await openFixture(page, 'delay=60');
  await page.evaluate(t => {
    window.flight = camera.flyTo(t).then(() => null, e => e.name);
    camera.addEventListener('flightprogress', e => { if (e.detail.k > 0.4) window.midway ??= true; });
  }, {...berlin, duration: 2000});
  await page.waitForFunction(() => window.midway);
  const box = await page.locator('#map').boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 20, y, {steps: 4});
  const error = await page.evaluate(() => flight);
  const before = await page.evaluate(() => camera.map.getCenter().lng);
  await page.mouse.move(x + 220, y, {steps: 10});
  const after = await page.evaluate(() => camera.map.getCenter().lng);
  await page.mouse.up();
  expect(error).toBe('AbortError');
  expect(before - after).toBeGreaterThan(0.05); // dragging right moves the center west
});
