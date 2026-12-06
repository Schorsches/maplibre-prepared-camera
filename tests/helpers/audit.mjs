// Audits a camera action from the user's point of view: what the topmost map surface shows
// on every frame (WebGL canvas on render, prepared overlay or warm-up snapshot on rAF), plus
// periodic compositor screenshots of the map element.
const MAGENTA = 'd[i]>170&&d[i+1]<130&&d[i+2]>150';

export async function openFixture(page, query = '') {
  await page.goto('/?style=fixture&' + query);
  await page.waitForFunction(() => document.querySelector('#status')?.textContent.includes('Local test tiles'));
  await page.evaluate(async () => {
    const {controller} = await import('/demo/app.js');
    window.camera = controller;
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const probe = document.createElement('canvas'); probe.width = 32; probe.height = 24;
    const ctx = probe.getContext('2d', {willReadFrequently: true});
    // Only a surface the user can actually see counts as covering the WebGL canvas.
    const cover = () => [...document.querySelectorAll('.prepared-camera-snapshot')]
      .find(c => c.checkVisibility({visibilityProperty: true, opacityProperty: true}));
    const sample = (source, surface) => {
      ctx.globalCompositeOperation = 'copy'; ctx.drawImage(source, 0, 0, 32, 24);
      const d = ctx.getImageData(0, 0, 32, 24).data; let missing = 0, hash = 2166136261;
      for (let i = 0; i < d.length; i += 4) { if (d[i + 3] !== 255 || (d[i] > 170 && d[i + 1] < 130 && d[i + 2] > 150)) missing++; hash = Math.imul(hash ^ d[i] ^ (d[i + 1] << 8), 16777619); }
      window.__audit?.samples.push({t: performance.now(), missing, hash, surface});
    };
    const fire = Map.prototype.fire;
    Map.prototype.fire = function (e, ...rest) {
      if (e.type === 'render' && window.__audit && this === camera.map && !cover()) sample(this.getCanvas(), 'canvas');
      return fire.call(this, e, ...rest);
    };
    const loop = () => { const c = cover(); if (window.__audit && c) sample(c, c.className); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  });
}

/** Runs `action` (a function evaluated in the page, returning a promise) and audits it. */
export async function audit(page, action, arg, {duration} = {}) {
  await page.evaluate(() => { window.__audit = {samples: [], shots: []}; });
  const map = page.locator('#map');
  const shots = [];
  const done = page.evaluate(async ([src, a]) => {
    const t0 = performance.now(); window.__audit.t0 = t0;
    const fn = new Function('return (' + src + ')')();
    try { return {value: await fn(a)}; } catch (e) { return {error: e.name + ': ' + e.message}; }
    finally { window.__audit.t1 = performance.now(); }
  }, [action.toString(), arg]);
  let finished = false; done.finally(() => { finished = true; });
  while (!finished) {
    // Capturing can stall a software renderer; remember when, so such stalls aren't blamed on the map.
    const at = await page.evaluate(() => { const t = performance.now(); window.__audit?.shots.push([t, Infinity]); return t; }).catch(() => null);
    const png = await map.screenshot({animations: 'allow'}).catch(() => null);
    await page.evaluate(at => { const s = window.__audit?.shots.find(x => x[0] === at); if (s) s[1] = performance.now(); }, at).catch(() => {});
    if (png) shots.push(png.toString('base64'));
    await page.waitForTimeout(120);
  }
  const {value, error} = await done;
  const report = await page.evaluate(async shots => {
    const {samples, t0, t1, shots: captures} = window.__audit; window.__audit = undefined;
    const c = document.createElement('canvas'); const x = c.getContext('2d', {willReadFrequently: true});
    const shotStats = [];
    for (const b64 of shots) {
      const bmp = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
      c.width = 64; c.height = 48; x.drawImage(bmp, 0, 0, 64, 48);
      const d = x.getImageData(0, 0, 64, 48).data; let land = 0, magenta = 0;
      for (let i = 0; i < d.length; i += 4) { if (Math.abs(d[i] - 55) < 25 && Math.abs(d[i + 1] - 133) < 25 && Math.abs(d[i + 2] - 113) < 25) land++; if (d[i] > 170 && d[i + 1] < 130 && d[i + 2] > 150) magenta++; }
      shotStats.push({land: land / (64 * 48), magenta: magenta / (64 * 48)});
    }
    const changes = samples.filter((s, i) => i > 0 && s.hash !== samples[i - 1].hash);
    const capturing = (a, b) => captures.some(([s, e]) => s < b && e > a);
    const gaps = changes.slice(1).map((s, i) => capturing(changes[i].t, s.t) ? 0 : s.t - changes[i].t);
    return {
      renders: samples.length,
      framesWithHoles: samples.filter(s => s.missing > 0).length,
      clickToMotionMs: changes.length ? changes[0].t - t0 : null,
      motionMs: changes.length > 1 ? changes.at(-1).t - changes[0].t : 0,
      maxFreezeMs: gaps.length ? Math.max(...gaps) : 0,
      totalMs: t1 - t0,
      screenshots: shotStats.length,
      blankScreenshots: shotStats.filter(s => s.land < 0.3).length,
      magentaScreenshots: shotStats.filter(s => s.magenta > 0.002).length,
      canvases: [...document.querySelectorAll('.maplibregl-canvas')].filter(c => !c.closest('.prepared-camera-probe')).length,
      probes: document.querySelectorAll('.prepared-camera-probe').length,
      end: camera.map.getCenter().toArray()
    };
  }, shots);
  if (duration) report.stretch = report.motionMs / duration;
  return {...report, value, error};
}

/**
 * Replaces the demo with an app-owned map on #map (fixture tiles), the way an application integrates:
 * `window.map` is the app's Map; `window.camera` is `preparedCamera(map, options)` unless install is false.
 */
export async function openAppMap(page, {raster = false, delay = 160, extra = {}, options = {}, install = true} = {}) {
  await openFixture(page, 'delay=10');
  await page.evaluate(async ([raster, delay, extra, options, install]) => {
    const {preparedCamera} = await import('/dist/index.js');
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const tiles = [location.origin + '/tiles/{z}/{x}/{y}.' + (raster ? 'png' : 'pbf') + '?delay=' + delay];
    window.appStyle = {version: 8, sources: {base: raster ? {type: 'raster', tileSize: 256, tiles} : {type: 'vector', tiles}},
      layers: [{id: 'empty', type: 'background', paint: {'background-color': '#ee42da'}},
        raster ? {id: 'grid', type: 'raster', source: 'base', paint: {'raster-fade-duration': 0}}
          : {id: 'land', type: 'fill', source: 'base', 'source-layer': 'land', paint: {'fill-color': '#378571', 'fill-antialias': false}}]};
    camera.destroy?.(); camera.uninstall?.();
    const host = document.getElementById('map'); host.replaceChildren();
    window.map = new Map({container: host, style: appStyle, center: [8.37, 49.19], zoom: 10, fadeDuration: 0, attributionControl: false, ...extra});
    window.nativeFlyTo = map.flyTo;
    window.camera = install ? preparedCamera(map, options) : {map};
    await new Promise(r => map.once('idle', r));
  }, [raster, delay, extra, options, install]);
}
