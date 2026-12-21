import {test, expect} from '@playwright/test';
import {openFixture, openAppMap, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};

for (const type of ['vector', 'raster']) test(`a cold ${type} flight starts within 1 s, shows no holes and keeps the visible map`, async ({page}) => {
  await openFixture(page, 'delay=160&type=' + type);
  const r = await audit(page, async t => {
    const before = camera.map; const result = await camera.flyTo(t);
    return {result, same: before === camera.map};
  }, {...berlin, duration: 1600}, {duration: 1600});
  console.log('cold 720 ' + type, JSON.stringify(r));
  expect(r.error).toBeUndefined();
  expect(r.value.result.mode).toBe('flight');
  expect(r.value.same).toBe(true);
  expect(r.framesWithHoles).toBe(0);
  expect(r.magentaScreenshots).toBe(0);
  expect(r.blankScreenshots).toBe(0);
  expect(r.clickToMotionMs).toBeLessThan(1000);
  expect(r.value.result.clickToMotionMs).toBeLessThan(1000);
  expect(r.stretch).toBeGreaterThan(0.9);
  expect(r.stretch).toBeLessThan(1.3);
  expect(r.canvases).toBe(1);
});

test('a cold flight on a phone-sized viewport shows no holes', async ({page}) => {
  await page.setViewportSize({width: 390, height: 844});
  await openFixture(page, 'delay=160');
  const r = await audit(page, t => camera.flyTo(t), {...berlin, duration: 1600}, {duration: 1600});
  console.log('cold 390', JSON.stringify(r));
  expect(r.value.mode).toBe('flight');
  expect(r.framesWithHoles).toBe(0);
  expect(r.magentaScreenshots).toBe(0);
});

for (const [name, from, to] of [
  ['padded, rotated and offset', {center: [8.37, 49.19], zoom: 10},
    {center: [13.405, 52.52], zoom: 11, pitch: 32, bearing: 65, offset: [35, -10], padding: {top: 10, left: 25, right: 5, bottom: 0}}],
  ['antimeridian', {center: [179, 20], zoom: 5}, {center: [-179, 21], zoom: 6}],
]) {
  test(`a ${name} flight ends exactly where native flyTo ends`, async ({page}) => {
    await openFixture(page, 'delay=20');
    const r = await page.evaluate(async ([from, to]) => {
      const m = camera.map;
      const settle = c => new Promise(res => { m.once('idle', res); m.jumpTo(c); });
      await settle(from);
      await new Promise(res => { m.once('moveend', res); m.flyTo({...to, duration: 300, prepared: false}); });
      const native = {c: m.getCenter().toArray(), z: m.getZoom(), b: m.getBearing(), p: m.getPitch(), pad: m.getPadding()};
      await settle({...from, bearing: 0, pitch: 0, padding: {top: 0, left: 0, right: 0, bottom: 0}});
      const result = await camera.flyTo({...to, duration: 600});
      const mm = camera.map;
      return {native, mode: result.mode, ours: {c: mm.getCenter().toArray(), z: mm.getZoom(), b: mm.getBearing(), p: mm.getPitch(), pad: mm.getPadding()}};
    }, [from, to]);
    expect(r.mode).toBe('flight');
    expect(r.ours.c[0]).toBeCloseTo(r.native.c[0], 6); expect(r.ours.c[1]).toBeCloseTo(r.native.c[1], 6);
    expect(r.ours.z).toBeCloseTo(r.native.z, 6); expect(r.ours.b).toBeCloseTo(r.native.b, 6); expect(r.ours.p).toBeCloseTo(r.native.p, 6);
    expect(r.ours.pad).toEqual(r.native.pad);
  });
}

test('warm-up moves happen behind the snapshot and are silent; the snapshot is gone once the camera moves', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await page.evaluate(async t => {
    const m = camera.map; let snapshots = 0, movesUnderSnapshot = 0, snapshotAtFirstMove;
    new MutationObserver(list => { for (const x of list) for (const n of x.addedNodes) if (n.classList?.contains('prepared-camera-snapshot')) snapshots++; })
      .observe(m.getContainer(), {childList: true, subtree: true});
    const onMove = () => { const shown = !!document.querySelector('.prepared-camera-snapshot');
      if (shown) movesUnderSnapshot++; if (snapshotAtFirstMove === undefined) snapshotAtFirstMove = shown; };
    m.on('move', onMove);
    await camera.flyTo(t); m.off('move', onMove);
    return {snapshots, movesUnderSnapshot, snapshotAtFirstMove, left: document.querySelectorAll('.prepared-camera-snapshot').length};
  }, {...berlin, duration: 1600});
  expect(r).toEqual({snapshots: 1, movesUnderSnapshot: 0, snapshotAtFirstMove: false, left: 0});
});

test('an unreachable tile source holds the flight boundedly and reports it', async ({page}) => {
  await openFixture(page, 'delay=20&maxHoldMs=400');
  await page.route('**/tiles/**', route => route.abort());
  const r = await page.evaluate(async t => {
    const holds = []; camera.addEventListener('flighthold', e => holds.push(e.detail.heldMs));
    const t0 = performance.now(); const result = await camera.flyTo(t).catch(e => ({error: e.name}));
    return {result, ms: performance.now() - t0, holds: holds.length, lng: camera.map.getCenter().lng};
  }, {...berlin, duration: 800});
  console.log('unreachable', JSON.stringify(r));
  expect(r.result.mode).toBe('flight');
  expect(r.result.forcedAdvances).toBeGreaterThan(0);
  expect(r.holds).toBeGreaterThan(0);
  expect(r.lng).toBeCloseTo(berlin.center[0], 3);
  expect(r.result.heldMs).toBeLessThan(400 + 100);
  expect(r.ms).toBeLessThan(800 + 400 + 3000);
});

test("a warm repeat of a long flight stays covered when MapLibre's cache is small", async ({page}) => {
  test.setTimeout(90000);
  await openAppMap(page, {delay: 160, extra: {maxTileCacheSize: Number(process.env.SMALL_CACHE ?? 26)}});
  const r = await page.evaluate(async () => {
    const start = {center: [8.37, 49.19], zoom: 10}, rome = {center: [12.4964, 41.9028], zoom: 12};
    const cold = await map.flyToPC(rome);
    map.jumpTo(start);
    await new Promise(r => map.loaded() && map.areTilesLoaded() ? r() : map.once('idle', r));
    const warm = await map.flyToPC(rome);
    return {cold: [cold.forcedAdvances, Math.round(cold.heldMs)], warm: [warm.forcedAdvances, Math.round(warm.heldMs)], warmClick: Math.round(warm.clickToMotionMs)};
  });
  console.log('small cache', JSON.stringify(r));
  expect(r.warm[0]).toBe(0);
  expect(r.warm[1]).toBeLessThan(300);
  expect(r.cold[0]).toBe(0);
  expect(r.warmClick).toBeLessThan(1000);
});

// A phone on a slow link: coarse route tiles take longer than the old 5 s warm-up deadline. The flight must wait
// for them behind the frozen view, survive a short holdMs, and then fly as one smooth motion.
test('slow coarse tiles on a phone: the flight starts once the route is covered and never stops or shows holes', async ({page}) => {
  test.setTimeout(90000);
  await page.setViewportSize({width: 390, height: 844});
  await openAppMap(page, {delay: 20, options: {holdMs: 3000}});
  await page.route('**/tiles/**', async route => {
    const z = Number(/\/tiles\/(\d+)\//.exec(route.request().url())[1]);
    if (z <= 7) await new Promise(r => setTimeout(r, 6000));
    await route.continue();
  });
  const r = await page.evaluate(async () => {
    const ks = [], progress = [];
    camera.addEventListener('flightprogress', e => ks.push([performance.now(), e.detail.k]));
    camera.addEventListener('flightprepare', e => progress.push(e.detail.covered / e.detail.total));
    const result = await map.flyToPC({center: [13.405, 52.52], zoom: 11, duration: 1600});
    const moving = ks.filter(([, k]) => k > 0 && k < 1);
    let flat = 0, since = moving[0]?.[0];
    for (let i = 1; i < moving.length; i++) {
      if (moving[i][1] > moving[i - 1][1]) since = moving[i][0];
      else flat = Math.max(flat, moving[i][0] - since);
    }
    return {click: Math.round(result.clickToMotionMs), held: Math.round(result.heldMs), forced: result.forcedAdvances,
      minSpeed: result.minSpeed, flat: Math.round(flat), progress: progress.map(p => +p.toFixed(2))};
  });
  console.log('slow coarse phone', JSON.stringify(r));
  expect(r.forced).toBe(0);
  expect(r.held).toBeLessThan(100);
  expect(r.flat).toBeLessThan(100);
  expect(r.click).toBeGreaterThan(5000);
  expect(r.progress.at(-1)).toBe(1);
});
