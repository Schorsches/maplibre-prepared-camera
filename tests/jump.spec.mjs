// map.jumpToPC: the view freezes, the same map jumps behind the snapshot, and the destination appears fully rendered.
import {test, expect} from '@playwright/test';
import {openAppMap, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};
const liveCanvases = () => document.querySelectorAll('.maplibregl-canvas:not(.prepared-camera-probe *)').length;

for (const raster of [false, true]) {
  test(`a cold ${raster ? 'raster' : 'vector'} jump shows no holes and keeps the same map`, async ({page}) => {
    await openAppMap(page, {raster});
    const r = await audit(page, async t => {
      const before = map, busy = [];
      new MutationObserver(() => busy.push(map.getContainer().getAttribute('aria-busy'))).observe(map.getContainer(), {attributes: true, attributeFilter: ['aria-busy']});
      const result = await map.jumpToPC(t, {source: 'search'});
      return {mode: result.mode, same: map === before, lng: map.getCenter().lng, busy,
        snapshots: document.querySelectorAll('.prepared-camera-snapshot').length, tiles: map.areTilesLoaded()};
    }, berlin);
    expect(r.error).toBeUndefined();
    expect(r.value).toEqual({mode: 'jump', same: true, lng: expect.closeTo(13.405, 3), busy: ['true', null], snapshots: 0, tiles: true});
    expect(r.framesWithHoles).toBe(0);
    expect(r.magentaScreenshots).toBe(0);
    expect(r.canvases).toBe(1);
  });
}

test('the same jump without the plugin shows holes (the fixture is cold)', async ({page}) => {
  await openAppMap(page, {install: false});
  const r = await audit(page, async t => { map.jumpTo(t); await map.once('idle'); }, berlin);
  expect(r.framesWithHoles).toBeGreaterThan(0);
});

test('a tap on the frozen view cancels the jump and the origin comes back before it unfreezes', async ({page}) => {
  await openAppMap(page, {delay: 600});
  const r = await page.evaluate(async t => {
    const pending = map.jumpToPC(t).then(() => 'resolved', e => e.name);
    await new Promise(r => { const o = new MutationObserver(() => { if (document.querySelector('.prepared-camera-snapshot')) { o.disconnect(); r(); } }); o.observe(map.getContainer(), {childList: true}); });
    let centerWhenUnfrozen;
    new MutationObserver((_, o) => { if (!document.querySelector('.prepared-camera-snapshot')) { o.disconnect(); centerWhenUnfrozen = map.getCenter().lng; } })
      .observe(map.getContainer(), {childList: true});
    document.querySelector('.prepared-camera-snapshot').dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
    return {outcome: await pending, centerWhenUnfrozen, lng: map.getCenter().lng, busy: map.getContainer().getAttribute('aria-busy')};
  }, berlin);
  expect(r.outcome).toBe('AbortError');
  expect(r.centerWhenUnfrozen).toBeCloseTo(8.37, 3);
  expect(r.lng).toBeCloseTo(8.37, 3);
  expect(r.busy).toBeNull();
});

test('a jump that cannot finish within maxWaitMs restores the origin and rejects', async ({page}) => {
  await openAppMap(page, {delay: 2500, options: {maxWaitMs: 500}});
  const r = await page.evaluate(async t => {
    const outcome = await map.jumpToPC(t).then(() => 'resolved', e => e.name);
    return {outcome, lng: map.getCenter().lng, snapshots: document.querySelectorAll('.prepared-camera-snapshot').length};
  }, berlin);
  expect(r).toEqual({outcome: 'TimeoutError', lng: expect.closeTo(8.37, 3), snapshots: 0});
});

test('a lost graphics context during the jump rejects with an error and leaves no snapshot', async ({page}) => {
  await openAppMap(page, {delay: 600});
  const r = await page.evaluate(async t => {
    const pending = map.jumpToPC(t).then(() => 'resolved', e => e.name + ': ' + e.message);
    await new Promise(r => setTimeout(r, 150));
    map.getCanvas().getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();
    const outcome = await pending;
    return {outcome, snapshots: document.querySelectorAll('.prepared-camera-snapshot').length, busy: map.getContainer().getAttribute('aria-busy')};
  }, berlin);
  expect(r.outcome).toMatch(/^Error: .*graphics context/i);
  expect(r.snapshots).toBe(0);
  expect(r.busy).toBeNull();
});

test('a resize during the jump still completes it without holes', async ({page}) => {
  await openAppMap(page);
  await page.exposeFunction('shrink', () => page.setViewportSize({width: 640, height: 600}));
  const r = await audit(page, async t => {
    const pending = map.jumpToPC(t);
    setTimeout(() => shrink(), 60);
    const result = await pending;
    return {mode: result.mode, lng: map.getCenter().lng, width: map.getCanvas().clientWidth, container: map.getContainer().clientWidth};
  }, berlin);
  expect(r.error).toBeUndefined();
  expect(r.value.mode).toBe('jump');
  expect(r.value.lng).toBeCloseTo(13.405, 3);
  expect(r.value.width).toBe(r.value.container);
  expect(r.framesWithHoles).toBe(0);
});

test('an app camera call during the jump takes over without a restore', async ({page}) => {
  await openAppMap(page, {delay: 600});
  const r = await page.evaluate(async t => {
    const pending = map.jumpToPC(t).then(() => 'resolved', e => e.name);
    await new Promise(r => setTimeout(r, 150));
    map.jumpTo({center: [4.352, 50.847], zoom: 9});
    const outcome = await pending;
    return {outcome, lng: map.getCenter().lng, snapshots: document.querySelectorAll('.prepared-camera-snapshot').length};
  }, berlin);
  expect(r).toEqual({outcome: 'AbortError', lng: expect.closeTo(4.352, 3), snapshots: 0});
});

test('prepared: false jumps natively, and uninstall restores jumpTo', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const result = await map.jumpToPC({center: [9, 50], zoom: 9, prepared: false});
    const lng = map.getCenter().lng;
    map.jumpTo({center: [13.4, 52.5], zoom: 11, prepared: false});
    const curtains = document.querySelectorAll('.prepared-camera-curtain').length;
    camera.uninstall();
    return {mode: result.mode, lng, curtains, own: Object.hasOwn(map, 'jumpTo')};
  });
  expect(r).toEqual({mode: 'jump', lng: 9, curtains: 0, own: false});
});

test('a destination tile that fails restores the origin and rejects with the error', async ({page}) => {
  await openAppMap(page, {delay: 10});
  await page.route(/\/tiles\/(1[1-9])\//, route => route.fulfill({status: 503, body: ''}));
  const r = await page.evaluate(async t => {
    const outcome = await map.jumpToPC(t).then(() => 'resolved', e => e.name);
    return {outcome, lng: map.getCenter().lng, snapshots: document.querySelectorAll('.prepared-camera-snapshot').length};
  }, berlin);
  expect(r).toEqual({outcome: 'Error', lng: expect.closeTo(8.37, 3), snapshots: 0});
});

test('a flight started during a jump replaces it without a jump back', async ({page}) => {
  await openAppMap(page, {delay: 600});
  const r = await page.evaluate(async t => {
    const jump = map.jumpToPC(t).then(() => 'resolved', e => e.name);
    await new Promise(r => setTimeout(r, 150));
    const flight = await map.flyToPC({center: [4.352, 50.847], zoom: 9, duration: 600});
    return {jump: await jump, mode: flight.mode, lng: map.getCenter().lng,
      snapshots: document.querySelectorAll('.prepared-camera-snapshot').length};
  }, berlin);
  expect(r).toEqual({jump: 'AbortError', mode: 'flight', lng: expect.closeTo(4.352, 3), snapshots: 0});
});

test('an app animation during the jump takes over and is never undone', async ({page}) => {
  await openAppMap(page, {delay: 600});
  const r = await page.evaluate(async t => {
    const pending = map.jumpToPC(t).then(() => 'resolved', e => e.name);
    await new Promise(r => setTimeout(r, 150));
    map.easeTo({center: [4.352, 50.847], zoom: 9, duration: 300});
    const outcome = await pending;
    await new Promise(r => map.once('moveend', r));
    await new Promise(r => setTimeout(r, 300));
    return {outcome, lng: map.getCenter().lng};
  }, berlin);
  expect(r).toEqual({outcome: 'AbortError', lng: expect.closeTo(4.352, 3)});
});

test('removing the map during a jump settles it at once', async ({page}) => {
  await openAppMap(page, {delay: 2000});
  const r = await page.evaluate(async t => {
    const pending = map.jumpToPC(t).then(() => 'resolved', e => e.name);
    await new Promise(r => setTimeout(r, 150));
    const removedAt = performance.now();
    map.remove();
    const outcome = await pending;
    return {outcome, ms: performance.now() - removedAt};
  }, berlin);
  expect(r.outcome).toBe('AbortError');
  expect(r.ms).toBeLessThan(500);
});

test('aria-busy stays while a newer jump runs and restores what the app had set', async ({page}) => {
  await openAppMap(page, {delay: 400});
  const r = await page.evaluate(async t => {
    const container = map.getContainer();
    container.setAttribute('aria-busy', 'false');
    const first = map.jumpToPC(t).catch(e => e.name);
    await new Promise(r => setTimeout(r, 100));
    const second = map.jumpToPC({center: [4.352, 50.847], zoom: 11});
    await first;
    const during = container.getAttribute('aria-busy');
    await second;
    return {during, after: container.getAttribute('aria-busy')};
  }, berlin);
  expect(r).toEqual({during: 'true', after: 'false'});
});
