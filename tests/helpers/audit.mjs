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
    const cover = () => document.querySelector('.prepared-camera-frame, .prepared-camera-snapshot');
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
  await page.evaluate(() => { window.__audit = {samples: []}; });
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
    const png = await map.screenshot({animations: 'allow'}).catch(() => null);
    if (png) shots.push(png.toString('base64'));
    await page.waitForTimeout(120);
  }
  const {value, error} = await done;
  const report = await page.evaluate(async shots => {
    const {samples, t0, t1} = window.__audit; window.__audit = undefined;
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
    const gaps = changes.slice(1).map((s, i) => s.t - changes[i].t);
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
