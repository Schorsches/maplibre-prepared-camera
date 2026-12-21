import {test, expect} from '@playwright/test';
import {openAppMap, audit} from './helpers/audit.mjs';

// Drop-in parity: the same app code on a plain map and on a map with the plugin must end in the same place.
const berlin = {center: [13.405, 52.52], zoom: 11, duration: 900};
const helpers = page => page.evaluate(() => {
  window.sleep = ms => new Promise(r => setTimeout(r, ms));
  window.where = () => [map.getCenter().lng, map.getCenter().lat, map.getZoom()].map(v => +v.toFixed(2));
  // Resolves once the map has rested for a while: the end of whatever was asked of it.
  window.rest = async () => { let last = '', since = performance.now();
    while (performance.now() - since < 1500) { await sleep(50); const now = where().join() + map.isMoving(); if (now !== last) { last = now; since = performance.now(); } }
    return where(); };
});

const situations = {
  'a resize in the same tick': {act: page => page.evaluate(t => { map.flyTo(t); map.getContainer().style.width = '400px'; }, berlin)},
  'a resize while it is prepared': {act: page => page.evaluate(async t => { map.flyTo(t); await sleep(150); map.getContainer().style.width = '400px'; }, berlin)},
  'an explicit map.resize() without a size change': {act: page => page.evaluate(async t => { map.flyTo(t); map.resize(); await sleep(150); map.resize(); }, berlin)},
  'a new style in the same tick': {act: page => page.evaluate(t => { map.flyTo(t); map.setStyle(structuredClone(appStyle), {diff: false}); }, berlin)},
  'a new style while it is prepared': {act: page => page.evaluate(async t => { map.flyTo(t); await sleep(150); map.setStyle(structuredClone(appStyle), {diff: false}); }, berlin)},
  'a new style mid-flight': {act: page => page.evaluate(async t => { map.flyTo(t); await new Promise(r => map.once('move', r)); await sleep(300);
    map.setStyle(structuredClone(appStyle), {diff: false}); }, berlin)},
  'the page scrolling over a map with scrollZoom off': {extra: {scrollZoom: false}, act: async page => {
    await page.mouse.move(300, 250); await page.evaluate(t => { map.flyTo(t); }, berlin); await page.waitForTimeout(100); await page.mouse.wheel(0, 50); }},
  'wheel and click on a map with interactive: false': {extra: {interactive: false}, act: async page => {
    await page.mouse.move(300, 250); await page.evaluate(t => { map.flyTo(t); }, berlin); await page.waitForTimeout(100);
    await page.mouse.wheel(0, 50); await page.mouse.click(300, 250); }},
  'a Shift press on the focused map': {act: async page => {
    await page.evaluate(t => { map.getCanvas().focus(); map.flyTo(t); }, berlin); await page.waitForTimeout(100); await page.keyboard.press('Shift'); }},
  'typing in a control on the map': {act: async page => {
    await page.evaluate(t => { const input = document.createElement('input'), box = document.createElement('div');
      box.className = 'maplibregl-ctrl'; box.append(input); map.addControl({onAdd: () => box, onRemove() {}}); input.focus(); map.flyTo(t); }, berlin);
    await page.waitForTimeout(100); await page.keyboard.press('ArrowLeft'); await page.keyboard.press('a'); }},
  'an animation that was still running': {act: page => page.evaluate(async t => {
    map.easeTo({center: [8.6, 49.3], duration: 3000}); await sleep(200); map.flyTo(t); }, berlin)}
};
for (const [name, {act, extra}] of Object.entries(situations)) test(`flyTo arrives like native despite ${name}`, async ({page}) => {
  for (const install of [false, true]) {
    await openAppMap(page, {delay: 120, extra, install});
    await helpers(page);
    await act(page);
    const end = await page.evaluate(() => rest());
    expect(end[2], install ? 'plugin' : 'native').toBe(11);
    expect(end[0]).toBeCloseTo(13.4, 1); expect(end[1]).toBeCloseTo(52.52, 1);
  }
});

const gestures = {
  'a drag': async page => { await page.mouse.move(300, 250); await page.mouse.down(); await page.mouse.move(340, 250, {steps: 5}); await page.mouse.up(); },
  'the wheel': async page => { await page.mouse.move(300, 250); await page.mouse.wheel(0, -100); },
  'an arrow key': async page => { await page.evaluate(() => map.getCanvas().focus()); await page.keyboard.press('ArrowLeft'); }
};
for (const [name, act] of Object.entries(gestures)) test(`${name} during the warm-up still ends the flight, near the start view`, async ({page}) => {
  await openAppMap(page, {delay: 700});
  await helpers(page);
  await page.evaluate(t => { map.flyTo(t); }, berlin);
  await page.waitForSelector('.prepared-camera-snapshot', {state: 'attached'});
  await page.waitForTimeout(150);
  await act(page);
  const end = await page.evaluate(() => rest());
  expect(Math.abs(end[0] - 8.37)).toBeLessThan(0.5);
  expect(Math.abs(end[1] - 49.19)).toBeLessThan(0.5);
});

test('an app camera call during the warm-up starts from the view the user sees', async ({page}) => {
  await openAppMap(page, {delay: 700});
  await helpers(page);
  await page.evaluate(t => { map.flyTo(t); }, berlin);
  await page.waitForSelector('.prepared-camera-snapshot', {state: 'attached'});
  const end = await page.evaluate(async () => { await sleep(200); map.easeTo({zoom: 10.5, duration: 200}); return rest(); });
  expect(end).toEqual([8.37, 49.19, 10.5]);
});

test('after flyTo the map counts as moving, and idle waits for the destination', async ({page}) => {
  await openAppMap(page);
  await helpers(page);
  const r = await page.evaluate(async t => {
    map.flyTo(t);
    const moving = map.isMoving(), busy = map.getContainer().getAttribute('aria-busy');
    await new Promise(r => map.once('idle', r));
    return {moving, busy, idleAt: where(), after: map.isMoving(), busyAfter: map.getContainer().getAttribute('aria-busy')};
  }, berlin);
  expect(r).toEqual({moving: true, busy: 'true', idleAt: [13.4, 52.52, 11], after: false, busyAfter: null});
});

test('idle still comes after a flight that was cancelled before it moved', async ({page}) => {
  await openAppMap(page);
  const moving = await page.evaluate(async t => { map.flyTo(t); map.stop(); await new Promise(r => map.once('idle', r)); return map.isMoving(); }, berlin);
  expect(moving).toBe(false);
});

const overlays = async kind => {
  const marker = new Marker().setLngLat([8.37, 49.19]).addTo(map), popup = new Popup({closeOnClick: false}).setLngLat([8.45, 49.25]).setText('hello').addTo(map);
  await sleep(200);
  const boxes = () => [marker.getElement(), popup.getElement()].map(e => e.getBoundingClientRect()).map(b => [b.x + b.width / 2, b.y + b.height / 2]);
  const points = boxes();
  if (kind === 'fly') map.flyToPC({center: [13.405, 52.52], zoom: 11}).catch(() => {});
  else if (kind === 'jumpToPC') map.jumpToPC({center: [8.6, 49.3], zoom: 12}).catch(() => {});
  else map.jumpTo({center: [13.405, 52.52], zoom: 11});
  while (!document.querySelector('.prepared-camera-snapshot')) await sleep(5);
  await sleep(80);
  // What is on top at the overlays' old places? Everything takes part in the hit test for the moment.
  const style = document.createElement('style'); style.textContent = '#map *{pointer-events:auto !important}'; document.head.append(style);
  document.querySelectorAll('.prepared-camera-curtain [inert]').forEach(e => { e.inert = false; });
  const top = points.map(([x, y]) => document.elementFromPoint(x, y)?.closest('.maplibregl-marker, .maplibregl-popup')?.className.match(/maplibregl-(marker|popup)\b/)?.[1] ?? null);
  style.remove();
  return top;
};
for (const kind of ['fly', 'jumpToPC', 'jumpTo']) test(`markers and popups stay visible in place while the view is frozen (${kind})`, async ({page}) => {
  await openAppMap(page, {delay: 1200});
  await helpers(page);
  await page.evaluate(async () => { const m = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs'); window.Marker = m.Marker; window.Popup = m.Popup; });
  const top = await page.evaluate(([src, kind]) => eval('(' + src + ')')(kind), [overlays.toString(), kind]);
  expect(top).toEqual(['marker', 'popup']);
});

test('map.jumpTo changes the camera and fires its events inside the call, and shows no holes', async ({page}) => {
  await openAppMap(page);
  const r = await audit(page, async t => {
    const events = []; for (const type of ['movestart', 'move', 'moveend']) map.on(type, e => events.push(type + ':' + e.source));
    const returned = map.jumpTo(t, {source: 'app'}) === map, lng = map.getCenter().lng, inside = [...events], frozen = document.querySelectorAll('.prepared-camera-curtain').length;
    await new Promise(r => map.once('idle', r)); await new Promise(r => setTimeout(r, 100));
    return {returned, lng, inside, frozen, left: document.querySelectorAll('.prepared-camera-curtain').length, count: events.length};
  }, {center: berlin.center, zoom: 11});
  expect(r.value).toEqual({returned: true, lng: 13.405, inside: ['movestart:app', 'move:app', 'moveend:app'], frozen: 1, left: 0, count: 3});
  expect(r.framesWithHoles).toBe(0);
  expect(r.magentaScreenshots).toBe(0);
});

test('map.jumpTo freezes nothing when the destination is loaded, and not in a follow loop', async ({page}) => {
  await openAppMap(page);
  const r = await page.evaluate(async () => {
    const curtains = () => document.querySelectorAll('.prepared-camera-curtain').length;
    map.jumpTo({center: [8.371, 49.191]});
    const loaded = curtains();
    await new Promise(r => setTimeout(r, 400));
    let after = 0;
    for (let i = 0; i < 40; i++) { map.jumpTo({center: [9 + i * 0.05, 50]}); if (i > 2) after += curtains(); await new Promise(requestAnimationFrame); }
    return {loaded, after, lng: map.getCenter().lng};
  });
  expect(r).toEqual({loaded: 0, after: 0, lng: expect.closeTo(10.95, 5)});
});

test('a jump called on every render event does not recurse', async ({page}) => {
  await openAppMap(page, {delay: 10});
  const r = await page.evaluate(async () => {
    let n = 0; const follow = () => { n++; map.jumpTo({center: [8.37 + n * 0.001, 49.19]}); };
    map.on('render', follow); map.triggerRepaint();
    await new Promise(r => setTimeout(r, 500)); map.off('render', follow);
    return n;
  });
  expect(r).toBeGreaterThan(3);
});

test('a gesture, a camera call or the deadline reveals the live map after map.jumpTo', async ({page}) => {
  await openAppMap(page, {delay: 3000, options: {maxWaitMs: 1000}});
  const r = await page.evaluate(async () => {
    const curtains = () => document.querySelectorAll('.prepared-camera-curtain').length, sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = [];
    const jump = async (center, act) => { map.jumpTo({center, zoom: 11}); const up = curtains(); await act(); out.push([up, curtains()]);
      map.jumpTo({center: [8.37, 49.19], zoom: 10}); map.jumpTo({center: [8.37, 49.19], zoom: 10}); map.jumpTo({center: [8.37, 49.19], zoom: 10});
      if (!map.areTilesLoaded()) await new Promise(r => map.once('idle', r)); await sleep(300); };
    await jump([13.4, 52.5], () => map.getCanvas().dispatchEvent(new PointerEvent('pointerdown', {bubbles: true})));
    await jump([4.35, 50.8], () => { map.zoomIn({duration: 100}); });
    await jump([2.35, 48.8], () => sleep(1200));
    return out;
  });
  expect(r).toEqual([[1, 0], [1, 0], [1, 0]]);
});

test('override switches flyTo, fitBounds and jumpTo one by one', async ({page}) => {
  await openAppMap(page, {options: {override: {jumpTo: false, fitBounds: false}}});
  expect(await page.evaluate(() => ['flyTo', 'fitBounds', 'jumpTo'].map(n => Object.hasOwn(map, n)))).toEqual([true, false, false]);
});

test('an unsupported MapLibre version warns once and keeps every move native', async ({page}) => {
  await openAppMap(page, {install: false});
  const warnings = []; page.on('console', m => { if (m.type() === 'warning' && m.text().includes('Prepared Camera')) warnings.push(m.text()); });
  const r = await page.evaluate(async () => {
    const {preparedCamera} = await import('/dist/index.js');
    Object.defineProperty(map, 'version', {value: '4.7.1', configurable: true});
    // Getters MapLibre 4 doesn't have.
    map.getRoll = map.getCenterElevation = undefined;
    const controller = preparedCamera(map);
    const untouched = ['flyTo', 'fitBounds', 'jumpTo', 'stop', 'isMoving'].every(n => !Object.hasOwn(map, n));
    const fly = await map.flyToPC({center: [8.6, 49.3], zoom: 10, duration: 200}), lng = map.getCenter().lng;
    const stopped = map.flyToPC({center: [9, 49.3], duration: 2000}).then(() => 'arrived', e => e.name);
    setTimeout(() => map.stop(), 200);
    const interrupted = await stopped, jump = await map.jumpToPC({center: [9, 50]});
    return {supported: controller.supported, untouched, fly: [fly.mode, fly.reason], lng, interrupted, jump: jump.mode, at: map.getCenter().lng};
  });
  expect(r).toEqual({supported: false, untouched: true, fly: ['native', 'unsupported'], lng: expect.closeTo(8.6, 5), interrupted: 'AbortError', jump: 'native', at: 9});
  expect(warnings).toHaveLength(1);
});

test('a flight whose snapshot fails flies natively instead of never arriving', async ({page}) => {
  await openAppMap(page);
  const r = await page.evaluate(async t => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = () => { throw new Error('no snapshot'); };
    try { const result = await map.flyToPC(t); return [result.mode, result.reason, map.getCenter().lng]; }
    finally { CanvasRenderingContext2D.prototype.drawImage = draw; }
  }, berlin);
  expect(r).toEqual(['native', 'failed', expect.closeTo(13.405, 5)]);
});

test('uninstall during the warm-up leaves the map with its own methods', async ({page}) => {
  await openAppMap(page, {delay: 700});
  await helpers(page);
  await page.evaluate(t => { map.flyTo(t); }, berlin);
  await page.waitForSelector('.prepared-camera-snapshot', {state: 'attached'});
  const r = await page.evaluate(async () => {
    await sleep(150); camera.uninstall(); await sleep(100);
    const own = ['flyTo', 'fitBounds', 'jumpTo', 'stop', 'resize', 'isMoving', 'easeTo', 'fire'].filter(n => Object.hasOwn(map, n)), at = where();
    map.flyTo({center: [8.6, 49.3], duration: 200}); return {own, at, end: await rest()};
  });
  expect(r).toEqual({own: [], at: [8.37, 49.19, 10], end: [8.6, 49.3, 10]});
});

test('an idle or render listener added before map.jumpTo hears the destination', async ({page}) => {
  await openAppMap(page);
  await helpers(page);
  const r = await page.evaluate(async () => {
    let render; map.once('render', () => { render = where()[0]; });
    const idle = new Promise(r => map.once('idle', () => r(where()[0])));
    map.jumpTo({center: [13.405, 52.52], zoom: 11});
    const inside = render;
    return {inside, idle: await idle, render};
  });
  expect(r).toEqual({inside: undefined, idle: 13.4, render: 13.4});
});

test('a flight right after map.jumpTo shows the new start before it leaves, without holes', async ({page}) => {
  await openAppMap(page);
  const r = await audit(page, async () => {
    map.jumpTo({center: [4.352, 50.847], zoom: 11});
    let curtainsAtFreeze;
    new MutationObserver(() => { if (curtainsAtFreeze === undefined && document.querySelector('.maplibregl-canvas-container > .prepared-camera-snapshot'))
      curtainsAtFreeze = document.querySelectorAll('.prepared-camera-curtain').length; }).observe(map.getContainer(), {childList: true, subtree: true});
    const result = await map.flyToPC({center: [13.405, 52.52], zoom: 11, duration: 1200});
    return {mode: result.mode, forced: result.forcedAdvances, curtainsAtFreeze, lng: map.getCenter().lng};
  });
  expect(r.value).toEqual({mode: 'flight', forced: 0, curtainsAtFreeze: 0, lng: expect.closeTo(13.405, 5)});
  expect(r.framesWithHoles).toBe(0);
});

test('live data that never rests does not keep map.jumpTo frozen', async ({page}) => {
  await openAppMap(page, {delay: 200});
  const ms = await page.evaluate(async () => {
    const data = () => ({type: 'Feature', properties: {}, geometry: {type: 'Point', coordinates: [8 + Math.random(), 49]}});
    map.addSource('live', {type: 'geojson', data: data()}); map.addLayer({id: 'live', type: 'circle', source: 'live'});
    let on = true; (function tick() { if (on) { map.getSource('live').setData(data()); requestAnimationFrame(tick); } })();
    await new Promise(r => setTimeout(r, 300));
    const t = performance.now(); map.jumpTo({center: [13.405, 52.52], zoom: 11});
    if (!document.querySelector('.prepared-camera-curtain')) return 'no curtain';
    while (document.querySelector('.prepared-camera-curtain')) await new Promise(requestAnimationFrame);
    on = false; return performance.now() - t;
  });
  expect(ms).toBeLessThan(2000);
});

test('installed on a map that has already loaded, jump and flight show no holes', async ({page}) => {
  await openAppMap(page, {install: false});
  const install = () => page.evaluate(async () => { const {preparedCamera} = await import('/dist/index.js'); window.camera = preparedCamera(map); });
  await install();
  const jump = await audit(page, async () => { map.jumpTo({center: [13.405, 52.52], zoom: 11}); const up = document.querySelectorAll('.prepared-camera-curtain').length;
    await new Promise(r => map.once('idle', r)); return up; });
  expect(jump.value).toBe(1);
  expect(jump.framesWithHoles).toBe(0);
  await page.evaluate(() => camera.uninstall());
  await install();
  const flight = await audit(page, () => map.flyToPC({center: [4.352, 50.847], zoom: 11, duration: 1200}));
  expect(flight.value.forcedAdvances).toBe(0);
  expect(flight.framesWithHoles).toBe(0);
});

test('the frozen jump neither shows raised markers twice nor touches form state, and undoes its styles', async ({page}) => {
  await openAppMap(page, {delay: 800});
  const r = await page.evaluate(async () => {
    const {Marker, Popup} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const marker = new Marker().setLngLat([13.405, 52.52]).addTo(map); marker.getElement().style.zIndex = '10';
    const popup = new Popup({closeOnClick: false}).setLngLat([8.4, 49.2]).setHTML('<input type="radio" name="rating" checked>').addTo(map);
    popup.getElement().style.zIndex = '10';
    map.jumpTo({center: [13.405, 52.52], zoom: 11});
    const surface = map.getCanvasContainer(), curtain = document.querySelector('.prepared-camera-curtain');
    curtain.style.pointerEvents = 'auto';
    const box = marker.getElement().getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    const during = {covered: curtain.contains(hit), popup: getComputedStyle(popup.getElement()).visibility, radio: popup.getElement().querySelector('input').checked};
    while (document.querySelector('.prepared-camera-curtain')) await new Promise(requestAnimationFrame);
    return {during, after: {isolation: surface.style.isolation, popup: popup.getElement().style.visibility, radio: popup.getElement().querySelector('input').checked}};
  });
  expect(r).toEqual({during: {covered: true, popup: 'hidden', radio: true}, after: {isolation: '', popup: '', radio: true}});
});

test('a style with other sources, set while the flight is prepared, is prepared for as well', async ({page}) => {
  await openAppMap(page, {delay: 160});
  const r = await audit(page, async () => {
    const flight = map.flyToPC({center: [13.405, 52.52], zoom: 11, duration: 1200});
    await new Promise(r => setTimeout(r, 150));
    const text = JSON.stringify(appStyle), source = Object.keys(appStyle.sources)[0];
    map.setStyle(JSON.parse(text.replaceAll('"' + source + '"', '"renamed"')), {diff: false});
    const {mode, forcedAdvances, heldMs} = await flight;
    return {mode, forcedAdvances, slowed: heldMs > 100, source: Object.keys(map.getStyle().sources)[0]};
  });
  expect(r.error).toBeUndefined();
  expect(r.value).toEqual({mode: 'flight', forcedAdvances: 0, slowed: false, source: 'renamed'});
});

test('a prepared handle that is playing no longer expires', async ({page}) => {
  await openAppMap(page, {options: {holdMs: 700}});
  const mode = await page.evaluate(async () => {
    const handle = await camera.prepare({kind: 'fly', camera: {center: [13.405, 52.52], zoom: 11, duration: 1500}});
    return handle.play().then(result => result.mode, error => error.message);
  });
  expect(mode).toBe('flight');
});
