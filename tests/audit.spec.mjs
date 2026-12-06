import {test, expect} from '@playwright/test';
import {openFixture, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};

test('the audit reports holes for a plain native flight on cold tiles', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await audit(page, async t => { const m = camera.map; const end = m.once('moveend'); m.flyTo({...t, prepared: false}); await end; await m.once('idle'); }, {...berlin, duration: 1600}, {duration: 1600});
  console.log('native', JSON.stringify(r));
  expect(r.framesWithHoles).toBeGreaterThan(0);
});

test('a prepared flight is seen moving, covered and on time', async ({page}) => {
  await openFixture(page, 'delay=160');
  const r = await audit(page, t => camera.flyTo(t), {...berlin, duration: 1600}, {duration: 1600});
  console.log('prepared', JSON.stringify(r));
  expect(r.error).toBeUndefined();
  expect(r.framesWithHoles).toBe(0);
  expect(r.magentaScreenshots).toBe(0);
  expect(r.blankScreenshots).toBe(0);
  expect(r.maxFreezeMs).toBeLessThan(200);
  expect(r.stretch).toBeGreaterThan(0.9);
  expect(r.stretch).toBeLessThan(1.3);
  expect(r.end[0]).toBeCloseTo(berlin.center[0], 3);
  expect(r.canvases).toBe(1);
});
