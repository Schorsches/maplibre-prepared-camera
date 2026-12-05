import {test, expect} from '@playwright/test';
import {openFixture, audit} from './helpers/audit.mjs';

const berlin = {center: [13.405, 52.52], zoom: 11};
const liveCanvases = () => [...document.querySelectorAll('.maplibregl-canvas')].filter(c => !c.closest('.prepared-camera-probe'));

test('a lost graphics context on the stage before reveal keeps the origin live and reports an error', async ({page}) => {
  await openFixture(page, 'delay=400');
  const r = await page.evaluate(async ([t, liveCanvases]) => {
    liveCanvases = eval(liveCanvases);
    const origin = camera.map;
    const pending = camera.jumpTo(t).then(() => 'resolved', e => e.name + ': ' + e.message);
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const stage = liveCanvases().find(c => c !== origin.getCanvas());
    stage.getContext('webgl2').getExtension('WEBGL_lose_context').loseContext();
    const outcome = await pending;
    await new Promise(r => setTimeout(r, 100));
    return {outcome, same: camera.map === origin, lost: origin.painter.context.gl.isContextLost(),
      canvases: liveCanvases().length, visible: getComputedStyle(origin.getContainer()).visibility, center: origin.getCenter().lng};
  }, [berlin, liveCanvases.toString()]);
  expect(r.outcome).toMatch(/^Error: .*graphics context/i);
  expect(r).toMatchObject({same: true, lost: false, canvases: 1, visible: 'visible'});
  expect(r.center).toBeCloseTo(8.37, 3);
});

test('a resize between prepare and play still completes the Jump without holes', async ({page}) => {
  await openFixture(page, 'delay=160');
  await page.exposeFunction('shrink', () => page.setViewportSize({width: 640, height: 600}));
  const r = await audit(page, async t => {
    const handle = await camera.prepare({kind: 'jump', camera: t});
    await shrink();
    await new Promise(r => setTimeout(r, 300));
    const result = await handle.play();
    const c = camera.map.getCanvas();
    return {mode: result.mode, lng: camera.map.getCenter().lng, width: c.clientWidth, container: camera.map.getContainer().clientWidth};
  }, berlin);
  expect(r.error).toBeUndefined();
  expect(r.value.mode).toBe('jump');
  expect(r.value.lng).toBeCloseTo(13.405, 3);
  expect(r.value.width).toBe(r.value.container);
  expect(r.framesWithHoles).toBe(0);
  expect(r.canvases).toBe(1);
});

test('nothing after reveal reverts the Jump or rejects it', async ({page}) => {
  await openFixture(page, 'delay=10');
  const r = await page.evaluate(async ([t, liveCanvases]) => {
    liveCanvases = eval(liveCanvases);
    const origin = camera.map; let revealed;
    camera.addEventListener('activechange', e => {
      revealed = e.detail.map;
      camera.cancel();
      e.detail.map.fire('error', {error: new Error('late tile failure')});
    });
    const outcome = await camera.jumpTo(t).then(r => r.mode, e => e.name);
    await new Promise(r => setTimeout(r, 100));
    return {outcome, kept: camera.map === revealed && revealed !== origin,
      visible: getComputedStyle(revealed.getContainer()).visibility, canvases: liveCanvases().length, lng: camera.map.getCenter().lng};
  }, [berlin, liveCanvases.toString()]);
  expect(r).toMatchObject({outcome: 'jump', kept: true, visible: 'visible', canvases: 1});
  expect(r.lng).toBeCloseTo(13.405, 3);
});
