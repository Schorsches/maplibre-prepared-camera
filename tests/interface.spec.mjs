import {test, expect} from '@playwright/test';
import {openFixture} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11, duration: 1600};

test('a Fly encodes no frames, adds no overlay and never swaps the map', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await page.evaluate(async t => {
    const calls = {encode: 0, overlay: 0, activechange: 0, removed: []};
    for (const name of ['toBlob', 'toDataURL']) {
      const real = HTMLCanvasElement.prototype[name];
      HTMLCanvasElement.prototype[name] = function (...a) { calls.encode++; return real.apply(this, a); };
    }
    const realCreate = window.createImageBitmap;
    window.createImageBitmap = (...a) => { calls.encode++; return realCreate(...a); };
    new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes)
      if (n.classList?.contains('prepared-camera-frame')) calls.overlay++; })
      .observe(document.body, {childList: true, subtree: true});
    camera.addEventListener('activechange', () => calls.activechange++);
    for (const name of ['preparationprogress', 'flightframe']) camera.addEventListener(name, () => calls.removed.push(name));
    const map = camera.map;
    const result = await camera.flyTo(t);
    return {...calls, same: map === camera.map, mode: result.mode};
  }, berlin);
  expect(r).toEqual({encode: 0, overlay: 0, activechange: 0, removed: [], same: true, mode: 'flight'});
});

test('a Jump keeps the same map and never fires activechange', async ({page}) => {
  await openFixture(page, 'delay=10');
  const r = await page.evaluate(async () => {
    let n = 0; const before = camera.map;
    camera.addEventListener('activechange', () => n++);
    const result = await camera.jumpTo({center: [13.405, 52.52], zoom: 11});
    return {n, same: before === camera.map, mode: result.mode};
  });
  expect(r).toEqual({n: 0, same: true, mode: 'jump'});
});

test('a prepared Fly played within the hold window starts sooner than an unprepared one', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await page.evaluate(async t => {
    // Both destinations are first visits; a short hop first creates the probe for both.
    const back = {center: [8.37, 49.19], zoom: 10, duration: 1600};
    await camera.flyTo({...back, center: [8.38, 49.19]});
    await camera.flyTo(back);
    const cold = await camera.flyTo({...t, center: [4.352, 50.847]});
    await camera.flyTo(back);
    const handle = await camera.prepare({kind: 'fly', camera: t});
    const warm = await handle.play();
    return {cold: cold.clickToMotionMs, warm: warm.clickToMotionMs, prepared: handle.result.mode};
  }, berlin);
  console.log('prepared vs unprepared', JSON.stringify(r));
  expect(r.prepared).toBe('flight');
  expect(r.warm).toBeLessThan(r.cold);
});

test('removed 0.2.0 options are rejected instead of silently ignored', async ({page}) => {
  await openFixture(page, 'delay=10');
  const errors = await page.evaluate(async () => {
    const {PreparedCamera} = await import('/dist/index.js');
    const host = document.createElement('div');
    return ['flightWaitMs', 'syncCameraDuringPlayback'].map(key => {
      try { new PreparedCamera(host, {createMap: () => { throw new Error('unreachable'); }, [key]: 1}); return 'accepted'; }
      catch (e) { return e.name + ': ' + e.message; }
    });
  });
  expect(errors[0]).toMatch(/^TypeError: .*flightWaitMs.*0\.3\.0/);
  expect(errors[1]).toMatch(/^TypeError: .*syncCameraDuringPlayback.*0\.3\.0/);
});
