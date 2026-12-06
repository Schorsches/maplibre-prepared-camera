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

test('calls MapLibre applies at once stay synchronous, and map.stop() cancels a flight still being prepared', async ({page}) => {
  await openAppMap(page);
  const r = await page.evaluate(async () => {
    map.fitBounds([[13.3, 52.4], [13.5, 52.6]], {animate: false});
    const fitted = map.getCenter().lng;
    map.flyTo({center: [9, 50], zoom: 9, duration: 0});
    const flown = map.getCenter().lng;
    map.flyTo({center: [4.352, 50.847], zoom: 11, duration: 600});
    map.stop();
    await new Promise(r => setTimeout(r, 1500));
    return {fitted, flown, stopped: map.getCenter().lng};
  });
  expect(r.fitted).toBeCloseTo(13.4, 1);
  expect(r.flown).toBe(9);
  expect(r.stopped).toBe(9);
});

test('a flyTo whose preparation fails still flies natively, as MapLibre would', async ({page}) => {
  await openAppMap(page, {install: false});
  const r = await page.evaluate(async () => {
    const {preparedCamera} = await import('/dist/index.js');
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    camera.map.remove();
    const host = document.getElementById('map');
    window.map = new Map({container: host, style: appStyle, center: [8.37, 49.19], zoom: 10, attributionControl: false});
    preparedCamera(map, {maxWaitMs: 1}); // the style can't parse in 1 ms: preparation times out
    const errors = [];
    map.on('error', e => errors.push(e.error?.message));
    map.flyTo({center: [8.6, 49.3], zoom: 11, duration: 300});
    await new Promise(r => map.once('moveend', r));
    return {lng: map.getCenter().lng, errors};
  });
  expect(r).toEqual({lng: expect.closeTo(8.6, 3), errors: []});
});

test('the warm-up loads a source that only lower zooms use', async ({page}) => {
  await openAppMap(page, {delay: 160});
  const r = await page.evaluate(async t => {
    camera.uninstall(); map.remove();
    const {preparedCamera} = await import('/dist/index.js');
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const style = structuredClone(appStyle);
    style.sources.overview = {type: 'raster', tileSize: 256, tiles: [location.origin + '/tiles/{z}/{x}/{y}.png?delay=160&o=1']};
    style.layers.push({id: 'overview', type: 'raster', source: 'overview', maxzoom: 9, paint: {'raster-fade-duration': 0}});
    window.map = new Map({container: document.getElementById('map'), style, center: [8.37, 49.19], zoom: 10, fadeDuration: 0, attributionControl: false});
    preparedCamera(map, {maxHoldMs: 4000});
    await new Promise(r => map.once('idle', r));
    return map.flyToPC(t);
  }, {center: [13.405, 52.52], zoom: 11, duration: 1600});
  expect(r.mode).toBe('flight');
  expect(r.forcedAdvances).toBe(0);
  expect(r.heldMs).toBeLessThan(300);
});

test("an animation an app starts from the flight's final moveend runs to its end", async ({page}) => {
  await openAppMap(page, {delay: 10});
  const lng = await page.evaluate(async () => {
    map.once('moveend', () => map.easeTo({center: [8.9, 49.4], zoom: 11, duration: 400}));
    map.flyTo({center: [8.6, 49.3], zoom: 11, duration: 500});
    await new Promise(r => setTimeout(r, 3000));
    return map.getCenter().lng;
  });
  expect(lng).toBeCloseTo(8.9, 3);
});

test('a style change between prepare and play discards the prepared flight', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const handle = await camera.prepare({kind: 'fly', camera: {center: [8.6, 49.3], zoom: 11, duration: 500}});
    map.setStyle(structuredClone(appStyle), {diff: false});
    await new Promise(r => map.once('style.load', r));
    return handle.play().then(x => x.mode, e => e.name);
  });
  expect(r).toBe('AbortError');
});
