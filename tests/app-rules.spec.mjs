import {test, expect} from '@playwright/test';
import {openAppMap, audit} from './helpers/audit.mjs';

// The same flight natively and prepared on a map with its own rules for the camera: both have to take the same
// time, end at the same place and announce the arrival once, and the prepared one has to stay covered.
const target = {center: [13.405, 52.52], zoom: 11.4, duration: 1200};
const rules = {
  'zoomSnap rounds the target': {extra: {zoomSnap: 1}, camera: {...target, duration: undefined}},
  'a wide field of view': {setup: () => { map.setVerticalFieldOfView(60); map.setPitch(50); }, camera: {...target, pitch: 50}},
  'transformConstrain keeps the camera high': {setup: () => { map.setTransformConstrain((center, zoom) => ({center, zoom: Math.max(8, Math.min(zoom, 10.5))})); }},
  'transformCameraUpdate caps the zoom': {setup: () => { map.setTransformCameraUpdate(({zoom}) => ({zoom: Math.min(zoom, 10.5)})); }},
  'minZoom and maxBounds keep the flight low': {setup: () => { map.setMinZoom(9); map.setMaxBounds([[5, 46], [16, 55]]); }},
};
for (const [name, {extra = {}, setup = () => {}, camera = target}] of Object.entries(rules)) test(name, async ({page}) => {
  const run = async install => {
    await openAppMap(page, {delay: 100, extra, install});
    // Applying the rules may load tiles itself: settle before the audit counts frames.
    await page.evaluate(async setup => {
      const settled = new Promise(resolve => map.once('idle', resolve));
      new Function('return (' + setup + ')')()(); map.triggerRepaint(); await settled;
    }, setup.toString());
    return audit(page, async camera => {
      let ends = 0, first = 0, last = 0;
      map.on('moveend', () => ends++); map.on('move', () => { last = performance.now(); first ||= last; });
      const minZoom = map.getMinZoom(), arrived = new Promise(resolve => map.once('moveend', resolve));
      const result = map.flyToPC ? await map.flyToPC(camera) : void map.flyTo(camera);
      await arrived; await new Promise(resolve => setTimeout(resolve, 100));
      return {result, ends, ms: result?.durationMs ?? last - first, limits: map.getMinZoom() === minZoom,
        end: [...map.getCenter().toArray(), map.getZoom(), map.getPitch()]};
    }, camera);
  };
  const native = await run(false), {value: r, framesWithHoles, error} = await run(true);
  expect(error).toBeUndefined();
  expect(r.result).toMatchObject({mode: 'flight', forcedAdvances: 0, heldMs: 0});
  expect(framesWithHoles).toBe(0);
  expect(r.ends).toBe(1); expect(r.limits).toBe(true);
  expect(Math.abs(r.ms - native.value.ms)).toBeLessThan(60);
  r.end.forEach((value, i) => expect(value).toBeCloseTo(native.value.end[i], 6));
});

test('a steep flight whose tiles do not fit the cache does not wait for tiles nobody loads', async ({page}) => {
  await openAppMap(page, {delay: 100, extra: {maxPitch: 85, pitch: 75}});
  const r = await page.evaluate(camera => map.flyToPC({...camera, pitch: 75}), target);
  expect(r.mode).toBe('flight');
  // It used to spend its whole budget of 2000 ms standing still.
  expect(r.heldMs).toBeLessThan(1000);
});

test('the traced route names the tiles the map needs with its own field of view', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async camera => {
    const {Probe, drawnLayers, idealTiles} = await import('/dist/probe.js');
    const probe = new Probe(map.getContainer(), map), keys = tiles => tiles.flatMap(({ids}) => ids.map(id => id.key)).sort();
    map.setVerticalFieldOfView(75);
    const traced = keys(probe.trace(map, camera, [0, 1]).at(-1).tiles);
    probe.remove(); map.jumpTo({...camera, prepared: false});
    return {traced, needed: keys(idealTiles(map, map, drawnLayers(map)))};
  }, {...target, pitch: 40});
  expect(r.needed.length).toBeGreaterThan(4);
  expect(r.traced).toEqual(r.needed);
});

test('a projection set after the first flight changes the next one like natively', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const home = {center: [8.37, 49.19], zoom: 3}, to = {center: [140, 35], zoom: 3};
    map.jumpTo({...home, prepared: false});
    const flat = (await map.flyToPC(to)).durationMs;
    map.setProjection({type: 'globe'}); map.jumpTo({...home, prepared: false});
    const globe = (await map.flyToPC(to)).durationMs;
    map.jumpTo({...home, prepared: false});
    const samples = [];
    map.flyTo({...to, prepared: false, easing: t => { samples.push([performance.now(), t]); return 0; }});
    await new Promise(resolve => setTimeout(resolve, 200)); map.stop();
    const a = samples[1], b = samples.at(-1);
    return {flat, globe, native: (b[0] - a[0]) / (b[1] - a[1])};
  });
  expect(Math.abs(r.flat - r.globe)).toBeGreaterThan(100);
  expect(Math.abs(r.globe - r.native)).toBeLessThan(60);
});

test('a style change mid-flight does not slow the flight down for the new tiles', async ({page}) => {
  await openAppMap(page, {delay: 60});
  const r = await page.evaluate(async camera => {
    const style = JSON.parse(JSON.stringify(appStyle).replaceAll('delay=60', 'delay=900'));
    let changed = false;
    window.camera.addEventListener('flightprogress', ({detail}) => { if (!changed && detail.k > 0.2) { changed = true; map.setStyle(style, {diff: false}); } });
    return map.flyToPC({...camera, duration: 2500});
  }, target);
  expect(r.mode).toBe('flight');
  expect(r.heldMs).toBeLessThan(100);
});

test('flights MapLibre applies at once keep the old picture until the destination is drawn', async ({page}) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await openAppMap(page, {delay: 300});
  const r = await audit(page, async () => {
    const out = {};
    const idle = () => new Promise(resolve => map.once('idle', resolve));
    let done = idle();
    out.returnsMap = map.flyTo({center: [13.405, 52.52], zoom: 11}) === map;
    out.sync = map.getCenter().lng; out.curtain = document.querySelectorAll('.prepared-camera-snapshot').length;
    await done; done = idle();
    map.flyTo({center: [4.352, 50.847], zoom: 11, duration: 0, essential: true}); await done;
    const pc = await map.flyToPC({center: [2.35, 48.85], zoom: 11});
    return {...out, mode: pc.mode, covered: map.areTilesLoaded(), left: document.querySelectorAll('.prepared-camera-snapshot').length};
  });
  expect(r.error).toBeUndefined();
  expect(r.value).toMatchObject({returnsMap: true, curtain: 1, mode: 'instant', covered: true, left: 0});
  expect(r.value.sync).toBeCloseTo(13.405, 6);
  expect(r.framesWithHoles).toBe(0);
});

test('a flight eases in from standstill, unless softStart is off or it has its own easing', async ({page}) => {
  const path = async (options, own) => {
    await openAppMap(page, {delay: 10, options});
    return page.evaluate(async own => {
      const ks = [], started = [];
      camera.addEventListener('flightprogress', ({detail}) => { ks.push(detail.k); started.push(performance.now()); });
      const r = await map.flyToPC({center: [8.6, 49.3], zoom: 10, duration: 1000, ...(own ? {easing: t => t} : {})});
      const at = ks.findIndex((_, i) => started[i] - started[0] >= 100);
      return {early: ks[at] / ((started[at] - started[0]) / 1000), stretch: r.stretch, held: r.heldMs, falls: ks.some((k, i) => i > 0 && k < ks[i - 1])};
    }, own);
  };
  const soft = await path({}, false), hard = await path({softStart: false}, false), own = await path({}, true);
  // Average speed over the first 100 ms, where 1 is the flight's average.
  expect(soft.early).toBeLessThan(0.2);
  expect(hard.early).toBeGreaterThan(0.35);
  expect(own.early).toBeGreaterThan(0.8);
  expect(soft.stretch).toBeGreaterThan(1.1); expect(soft.stretch).toBeLessThan(1.35);
  expect(own.stretch).toBeLessThan(1.1);
  expect([soft, hard, own].map(({held, falls}) => [held, falls])).toEqual([[0, false], [0, false], [0, false]]);
});
