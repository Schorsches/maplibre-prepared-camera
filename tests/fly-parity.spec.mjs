import {test, expect} from '@playwright/test';
import {openFixture} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};
const origin = {center: [8.37, 49.19], zoom: 10};

test('omitting duration uses MapLibre\'s native default duration', async ({page}) => {
  await openFixture(page, 'delay=20&maxWaitMs=15000');
  const r = await page.evaluate(async ([t, o]) => {
    const m = camera.map; const t0 = performance.now();
    await new Promise(res => { m.once('moveend', res); m.flyTo({...t, prepared: false}); });
    const native = performance.now() - t0;
    await new Promise(res => { m.once('idle', res); m.jumpTo(o); });
    const result = await camera.flyTo(t);
    return {native, measured: result.durationMs};
  }, [berlin, origin]);
  console.log('duration', JSON.stringify(r));
  expect(Math.abs(r.measured - r.native)).toBeLessThan(40);
});

for (const os of ['no-preference', 'reduce']) for (const option of [true, false]) {
  test(`fly follows MapLibre when the OS says ${os} and reduceMotion is ${option}`, async ({page}) => {
    await page.emulateMedia({reducedMotion: os});
    await openFixture(page, 'delay=10');
    const r = await page.evaluate(async ([t, option]) => {
      const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
      const {PreparedCamera} = await import('/dist/index.js');
      camera.uninstall(); camera.map.remove();
      const style = {version: 8, sources: {base: {type: 'vector', tiles: [location.origin + '/tiles/{z}/{x}/{y}.pbf?delay=10']}},
        layers: [{id: 'land', type: 'fill', source: 'base', 'source-layer': 'land', paint: {'fill-color': '#378571'}}]};
      const c = new PreparedCamera(document.querySelector('#map'), {maxWaitMs: 8000,
        createMap: (el, cam) => new Map({container: el, style, center: [8.37, 49.19], zoom: 10, ...cam, reduceMotion: option, attributionControl: false})});
      try {
        await c.map.once('idle');
        // Independent reference: does a native flyTo on this map finish synchronously?
        let nativeInstant = false; const end = () => { nativeInstant = true; };
        c.map.once('moveend', end); c.map.flyTo({...t, duration: 800, prepared: false}); c.map.off('moveend', end); c.map.stop();
        await new Promise(res => { c.map.once('idle', res); c.map.jumpTo({center: [8.37, 49.19], zoom: 10}); });
        const t0 = performance.now();
        const result = await c.flyTo({...t, duration: 800});
        return {nativeInstant, mode: result.mode, ms: performance.now() - t0, lng: c.map.getCenter().lng};
      } finally { c.destroy(); }
    }, [berlin, option]);
    console.log('parity', os, option, JSON.stringify(r));
    expect(r.mode).toBe(r.nativeInstant ? 'instant' : 'flight');
    expect(r.lng).toBeCloseTo(berlin.center[0], 3);
    expect(r.ms).toBeLessThan(r.nativeInstant ? 1000 : 20000);
  });
}

test('the probe map is created once, matches the visible map and is removed on uninstall', async ({page}) => {
  await openFixture(page, 'delay=10');
  const r = await page.evaluate(async t => {
    await camera.flyTo({...t, duration: 300});
    await camera.flyTo({center: [8.37, 49.19], zoom: 10, duration: 300});
    const probes = document.querySelectorAll('.prepared-camera-probe');
    const live = camera.map.getCanvas().getBoundingClientRect(), p = probes[0]?.getBoundingClientRect();
    const same = !!p && Math.abs(p.width - live.width) < 1 && Math.abs(p.height - live.height) < 1;
    camera.uninstall();
    return {count: probes.length, same, after: document.querySelectorAll('.prepared-camera-probe').length};
  }, berlin);
  expect(r).toEqual({count: 1, same: true, after: 0});
});
