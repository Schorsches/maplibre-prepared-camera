// One line on the application's own map: preparedCamera(map) and unchanged map.flyTo calls.
import {test, expect} from '@playwright/test';
import {openAppMap, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11, duration: 1600};

test('an unchanged map.flyTo call returns the map and flies without holes', async ({page}) => {
  await openAppMap(page);
  const r = await audit(page, async t => {
    const returned = map.flyTo(t);
    await new Promise(r => map.on('moveend', e => { if (e.preparedCamera === 'flight') r(); }));
    return {chain: returned === map, lng: map.getCenter().lng, same: camera.map === map};
  }, berlin);
  expect(r.error).toBeUndefined();
  expect(r.value).toEqual({chain: true, lng: expect.closeTo(13.405, 3), same: true});
  expect(r.framesWithHoles).toBe(0);
  expect(r.canvases).toBe(1);
});

test('the same call without the plugin shows holes (the fixture is cold)', async ({page}) => {
  await openAppMap(page, {install: false});
  const r = await audit(page, async t => { map.flyTo(t); await map.once('moveend'); }, berlin);
  expect(r.framesWithHoles).toBeGreaterThan(0);
});

test('flyToPC resolves with the result and app eventData reaches every movement event', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async t => {
    const seen = {movestart: [], move: new Set(), moveend: []};
    map.on('movestart', e => seen.movestart.push(e.source)); map.on('moveend', e => seen.moveend.push(e.source));
    map.on('move', e => seen.move.add(e.source));
    const result = await map.flyToPC(t, {source: 'search'});
    return {mode: result.mode, metrics: typeof result.clickToMotionMs, movestart: seen.movestart, moveend: seen.moveend, move: [...seen.move]};
  }, berlin);
  expect(r.mode).toBe('flight');
  expect(r.metrics).toBe('number');
  expect(r.move).toEqual(['search']);
  expect(r.movestart.at(-1)).toBe('search');
  expect(r.moveend.at(-1)).toBe('search');
});

test('non-linear fitBounds and a flyTo from inside a listener get the prepared flight', async ({page}) => {
  await openAppMap(page);
  const r = await audit(page, async () => {
    const tags = new Set();
    map.on('move', e => tags.add(e.preparedCamera ?? 'native'));
    map.fitBounds([[13.2, 52.4], [13.6, 52.6]], {duration: 1200});
    await new Promise(r => map.on('moveend', e => { if (e.preparedCamera === 'flight') r(); }));
    let chained = false;
    map.once('moveend', () => { chained = true; map.flyTo({center: [13.1, 52.4], zoom: 11, duration: 600}); });
    map.flyTo({center: [13.3, 52.45], zoom: 11, duration: 600});
    await new Promise(r => { const off = e => { if (chained && e.preparedCamera === 'flight' && Math.abs(map.getCenter().lng - 13.1) < 1e-6) { map.off('moveend', off); r(); } }; map.on('moveend', off); });
    return {tags: [...tags]};
  });
  expect(r.error).toBeUndefined();
  expect(r.value.tags).not.toContain('native');
  expect(r.framesWithHoles).toBe(0);
});

test('prepared: false runs native flyTo for one call, and uninstall restores the map', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const tags = new Set();
    map.on('move', e => tags.add(e.preparedCamera ?? 'native'));
    map.flyTo({center: [8.5, 49.3], zoom: 11, duration: 300, prepared: false});
    await map.once('moveend');
    camera.uninstall();
    return {tags: [...tags], restored: map.flyTo === nativeFlyTo, methods: [typeof map.flyToPC, typeof map.jumpToPC],
      probe: document.querySelectorAll('.prepared-camera-probe').length};
  });
  expect(r).toEqual({tags: ['native'], restored: true, methods: ['undefined', 'undefined'], probe: 0});
});

test('jumpTo, setCenter and setZoom stay synchronous', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(() => {
    map.jumpTo({center: [9, 50]}); const a = map.getCenter().lng;
    map.setCenter([10, 50]); const b = map.getCenter().lng;
    map.setZoom(7); const c = map.getZoom();
    return [a, b, c];
  });
  expect(r).toEqual([9, 10, 7]);
});

test('an error other than an interruption reaches the map error event, never an unhandled rejection', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const unhandled = [];
  page.on('pageerror', e => unhandled.push(e.message));
  const r = await page.evaluate(async () => {
    const errors = [];
    map.on('error', e => errors.push(e.error?.message));
    map.flyTo({center: [8.5, 49.3], zoom: 11, duration: 600});
    map.flyTo({center: [8.6, 49.3], zoom: 11, duration: 600}); // supersedes the first: an AbortError, silent
    await new Promise(r => setTimeout(r, 1500));
    map.flyTo({center: [Number.NaN, 0]});
    await new Promise(r => setTimeout(r, 300));
    return errors;
  });
  expect(unhandled).toEqual([]);
  expect(r.length).toBe(1);
});

test("an app's map.once('moveend') after flyTo resolves at the destination: the warm-up is silent", async ({page}) => {
  await openAppMap(page);
  const r = await page.evaluate(async t => {
    const starts = [];
    map.on('movestart', e => starts.push(e.preparedCamera ?? 'native'));
    map.flyTo(t);
    await map.once('moveend');
    return {lng: map.getCenter().lng, starts};
  }, berlin);
  expect(r.lng).toBeCloseTo(13.405, 3);
  expect(r.starts).toEqual(['flight']);
});
