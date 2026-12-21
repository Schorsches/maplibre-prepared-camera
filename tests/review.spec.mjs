// Regression tests for the 0.3.0 code review findings.
import {test, expect} from '@playwright/test';
import {openFixture, audit} from './helpers/audit.mjs';

// Replaces the demo's controller with one whose maps use `extra` options and a vector or raster fixture.
async function custom(page, {raster = false, delay = 160, extra = {}, globe = false, options = {}} = {}) {
  await openFixture(page, 'delay=10');
  await page.evaluate(async ([raster, delay, extra, globe, options]) => {
    const {PreparedCamera} = await import('/dist/index.js');
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const tiles = [location.origin + '/tiles/{z}/{x}/{y}.' + (raster ? 'png' : 'pbf') + '?delay=' + delay];
    const style = {version: 8, ...(globe ? {projection: {type: 'globe'}} : {}),
      sources: {base: raster ? {type: 'raster', tileSize: 256, tiles} : {type: 'vector', tiles}},
      layers: [{id: 'empty', type: 'background', paint: {'background-color': '#ee42da'}},
        raster ? {id: 'grid', type: 'raster', source: 'base', paint: {'raster-fade-duration': 0}}
          : {id: 'land', type: 'fill', source: 'base', 'source-layer': 'land', paint: {'fill-color': '#378571', 'fill-antialias': false}}]};
    window.lastStyle = style;
    camera.uninstall(); camera.map.remove();
    window.makeCamera = () => new PreparedCamera(document.getElementById('map'), {...options, createMap: (container, initial) =>
      new Map({container, style, center: [8.37, 49.19], zoom: 10, fadeDuration: 0, attributionControl: false, ...extra, ...initial})});
    window.camera = makeCamera();
    await new Promise(r => camera.map.once('idle', r));
  }, [raster, delay, extra, globe, options]);
}

test('the probe honours the live map limits: pitch 80 under maxPitch 85 arrives at 80', async ({page}) => {
  await custom(page);
  const r = await page.evaluate(async () => {
    // The first flight creates the probe; limits changed afterwards must still reach it.
    await camera.flyTo({center: [8.4, 49.2], zoom: 10, duration: 400});
    camera.map.setMaxPitch(85);
    const result = await camera.flyTo({center: [8.5, 49.3], zoom: 12, pitch: 80, duration: 800});
    return {mode: result.mode, pitch: camera.map.getPitch()};
  });
  expect(r.mode).toBe('flight');
  expect(r.pitch).toBeCloseTo(80, 3);
});

test('on a globe map the default duration matches native globe flyTo', async ({page}) => {
  await custom(page, {globe: true, delay: 10});
  const r = await page.evaluate(async () => {
    const m = camera.map, to = {center: [13.405, 52.52], zoom: 11};
    const samples = [];
    m.flyTo({...to, prepared: false, easing: t => { samples.push([performance.now(), t]); return 0; }});
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    m.stop();
    m.jumpTo({center: [8.37, 49.19], zoom: 10});
    const [a, b] = [samples[1], samples.at(-1)];
    const native = (b[0] - a[0]) / (b[1] - a[1]);
    const result = await camera.flyTo(to);
    return {native, prepared: result.durationMs, projection: m.getProjection()?.type};
  });
  expect(r.projection).toBe('globe');
  expect(Math.abs(r.prepared - r.native)).toBeLessThan(40);
});

test('a flight from continent to street level flies instead of timing out in the warm-up', async ({page}) => {
  await custom(page);
  // The native jump to the continent view loads with holes of its own, so it happens before the audit.
  await page.evaluate(async () => { camera.map.jumpTo({center: [8.37, 49.19], zoom: 3}); await new Promise(r => camera.map.once('idle', r)); });
  const r = await audit(page, async () => {
    const result = await camera.flyTo({center: [13.405, 52.52], zoom: 16, duration: 2000});
    return {mode: result.mode, forced: result.forcedAdvances, zoom: camera.map.getZoom()};
  });
  expect(r.error).toBeUndefined();
  expect(r.value.mode).toBe('flight');
  expect(r.value.zoom).toBeCloseTo(16, 3);
  expect(r.framesWithHoles).toBe(0);
});

test('a warm-up that runs out of time flies anyway and reports what it could not cover', async ({page}) => {
  await custom(page, {delay: 2500, options: {maxPrepareMs: 800, maxHoldMs: 600}});
  const r = await audit(page, async () => {
    const result = await camera.flyTo({center: [13.405, 52.52], zoom: 11, duration: 1200});
    return {mode: result.mode, forced: result.forcedAdvances, lng: camera.map.getCenter().lng, snapshots: document.querySelectorAll('.prepared-camera-snapshot').length};
  });
  console.log('warm-up timeout', JSON.stringify({holes: r.framesWithHoles, ...r.value, error: r.error}));
  expect(r.error).toBeUndefined();
  expect(r.value.mode).toBe('flight');
  expect(r.value.lng).toBeCloseTo(13.405, 3);
  expect(r.value.snapshots).toBe(0);
  if (r.framesWithHoles) expect(r.value.forced, 'holes must be reported').toBeGreaterThan(0);
});

test('flyTo right after construction waits for the style instead of throwing', async ({page}) => {
  await custom(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const {PreparedCamera} = await import('/dist/index.js');
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    camera.destroy();
    // The style arrives well after the probe's own start-up, as with a slow style URL.
    window.camera = new PreparedCamera(document.getElementById('map'), {createMap: (container, initial) => {
      const map = new Map({container, center: [8.37, 49.19], zoom: 10, fadeDuration: 0, attributionControl: false, ...initial});
      setTimeout(() => map.setStyle(lastStyle), 600);
      return map;
    }});
    return camera.flyTo({center: [8.5, 49.3], zoom: 11, duration: 600}).then(x => x.mode, e => e.name + ': ' + e.message);
  });
  expect(r).toBe('flight');
});

test('a flight chained from moveend leaves the finished flight resolved', async ({page}) => {
  await custom(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const queue = [{center: [8.6, 49.3], zoom: 11, duration: 500}];
    let chained;
    camera.map.on('moveend', e => { if (e.preparedCamera !== 'warmup' && queue.length) chained = camera.flyTo(queue.shift()); });
    const first = await camera.flyTo({center: [8.5, 49.25], zoom: 11, duration: 500}).then(x => x.mode, e => e.name);
    const second = await (chained ?? Promise.resolve('never chained')).then(x => x.mode ?? x, e => e.name);
    return {first, second};
  });
  expect(r).toEqual({first: 'flight', second: 'flight'});
});

test('an app camera call from inside a movement listener takes over and runs to completion', async ({page}) => {
  await custom(page, {delay: 10});
  const r = await page.evaluate(async () => {
    const m = camera.map; let asked = false;
    m.on('zoom', () => { if (!asked && m.getZoom() > 10.5) { asked = true; m.easeTo({bearing: 45, duration: 300}); } });
    const ours = await camera.flyTo({center: [9.5, 50], zoom: 12, duration: 1500}).then(() => null, e => e.name);
    await new Promise(r => setTimeout(r, 600));
    return {ours, asked, bearing: m.getBearing(), moving: m.isMoving()};
  });
  expect(r.asked).toBe(true);
  expect(r.ours).toBe('AbortError');
  expect(r.bearing).toBeCloseTo(45, 3);
});

test('tiles MapLibre has evicted never count as coverage (raster, no tile cache)', async ({page}) => {
  await custom(page, {raster: true, extra: {maxTileCacheSize: 0}});
  const r = await audit(page, async () => {
    const result = await camera.flyTo({center: [13.405, 52.52], zoom: 11, duration: 1600});
    return {mode: result.mode, forced: result.forcedAdvances, held: result.heldMs};
  });
  console.log('evicted', JSON.stringify({holes: r.framesWithHoles, ...r.value}));
  expect(r.error).toBeUndefined();
  if (r.framesWithHoles) expect(r.value.forced, 'holes must be reported').toBeGreaterThan(0);
});
