// PROTOTYPE, throwaway. Answers: can a probe-traced, coverage-gated native flyTo
// start moving within 1 s and render zero holes? Not production code.
export function createRegistry(map) {
  const tiles = new Map(); // sourceId -> Map(key -> Tile)
  const note = e => {
    if (!e.tile || !e.coord || !e.sourceId) return;
    if (!tiles.has(e.sourceId)) tiles.set(e.sourceId, new Map());
    tiles.get(e.sourceId).set(e.coord.key, e.tile);
  };
  map.on('dataloading', note); map.on('data', note);
  const has = (sourceId, key) => tiles.get(sourceId)?.get(key)?.hasData() === true;
  return {
    covered(sourceId, id, minzoom) {
      if (has(sourceId, id.key)) return true;
      for (let z = id.overscaledZ - 1; z >= Math.max(id.overscaledZ - 10, minzoom); z--)
        if (has(sourceId, id.scaledTo(z).key)) return true;
      return false;
    }
  };
}

export function createProbe(ML, live) {
  const host = live.getContainer();
  const div = host.ownerDocument.createElement('div');
  div.style.cssText = 'position:absolute;inset:0;visibility:hidden;pointer-events:none';
  host.append(div);
  const probe = new ML.Map({container: div, style: {version: 8, sources: {}, layers: []}, attributionControl: false,
    interactive: false, center: live.getCenter(), zoom: live.getZoom()});
  new ResizeObserver(() => probe.resize()).observe(host);
  return probe;
}

function tiledSources(live) {
  return Object.keys(live.getStyle().sources).map(id => ({id, s: live.getSource(id)}))
    .filter(({s}) => s && s.tiles && !s.tileID && s.type !== 'raster-dem');
}

const cssEase = (() => {
  const e = new KeyframeEffect(null, [], {duration: 1000, easing: 'ease', fill: 'both'});
  const a = new Animation(e, document.timeline);
  return t => { a.currentTime = 1000 * t; return e.getComputedTiming().progress ?? t; };
})();

export async function gatedFly(live, probe, registry, options, {prefetch = () => {}, holdCapMs = 2000, warmUp = true} = {}) {
  const t0 = performance.now();
  const camera = l => ({center: l.getCenter(), zoom: l.getZoom(), bearing: l.getBearing(), pitch: l.getPitch(), roll: l.getRoll(), padding: l.getPadding()});
  probe.jumpTo(camera(live));
  const ease = options.easing ?? cssEase;
  // 1. Native duration and instant detection on the probe.
  let duration = options.duration, instant = false;
  {
    let ended = false; const end = () => { ended = true; };
    probe.once('moveend', end);
    const samples = [];
    await new Promise(res => {
      probe.flyTo({...options, easing: t => {
        samples.push([performance.now(), t]);
        if (duration !== undefined || samples.length >= 3) queueMicrotask(() => { probe.stop(); res(); });
        return 0; }});
      if (ended) { instant = true; res(); }
    });
    probe.off('moveend', end);
    if (!instant && duration === undefined) {
      const [a, b] = [samples[0], samples.at(-1)];
      duration = (b[0] - a[0]) / (b[1] - a[1]);
    }
  }
  if (instant || !(duration > 0)) { live.flyTo(options); return {mode: 'instant', clickToMotionMs: performance.now() - t0}; }
  // 2. Stepping trace on the probe, one step per frame, recording covering tiles.
  const sources = tiledSources(live);
  const N = Math.max(8, Math.min(48, Math.round(duration / 100)));
  const steps = []; // {k, camera, ids: [[sourceId, minzoom, OverscaledTileID[]]]}
  const record = k => {
    const ids = sources.map(({id, s}) => [id, s.minzoom, probe.coveringTiles({tileSize: s.tileSize, minzoom: s.minzoom, maxzoom: s.maxzoom,
      roundZoom: s.roundZoom, reparseOverscaled: s.reparseOverscaled, calculateTileZoom: s.calculateTileZoom})]);
    steps.push({k, camera: camera(probe), ids});
    for (const [id, , list] of ids) prefetch(sources.find(x => x.id === id).s, list);
  };
  probe.jumpTo(camera(live)); record(0);
  let n = 0;
  const tracing = new Promise(res => {
    let applied = 0;
    const onMove = () => { if (applied !== n + 1) return; n++; record(n >= N ? 1 : ease(n / N));
      if (n >= N) { probe.off('move', onMove); probe.stop(); res(); } };
    probe.on('move', onMove);
    probe.flyTo({...options, duration: 2e9, maxDuration: 0, easing: () => { applied = n + 1; return n + 1 >= N ? 1 : ease((n + 1) / N); }});
  });
  await tracing;
  const tWarm = performance.now();
  const warm = warmUp ? await warmAncestors(live, registry, sources, steps, prefetch) : {views: 0};
  const warmMs = performance.now() - tWarm;
  // 3. Gated live flight.
  const coveredStep = st => st.ids.every(([id, minzoom, list]) => list.every(t => registry.covered(id, t, minzoom)));
  let virt = 0, last = performance.now(), k = 0, held = 0, holdStart = 0, forced = 0, holds = 0, firstMove = 0;
  const cursorFor = kk => steps.findIndex(st => st.k >= kk - 1e-9);
  await new Promise(res => {
    const onMove = () => { if (!firstMove) firstMove = performance.now();
      if (virt >= duration) { live.off('move', onMove); live.stop(); res(); } };
    live.on('move', onMove);
    live.flyTo({...options, duration: 2e9, maxDuration: 0, easing: () => {
      const now = performance.now(), dt = Math.min(now - last, 50); last = now;
      const v = Math.min(duration, virt + dt), kc = v >= duration ? 1 : ease(v / duration);
      const lo = cursorFor(k), hi = cursorFor(kc);
      let ok = hi !== -1;
      for (let i = Math.max(lo, 0); ok && i <= hi; i++) ok = coveredStep(steps[i]);
      if (!ok && holdStart && now - holdStart > holdCapMs) { ok = true; forced++; }
      if (ok) { if (holdStart) { held += now - holdStart; holdStart = 0; } virt = v; k = kc; }
      else if (!holdStart) { holdStart = now; holds++; }
      return k;
    }});
  });
  live.jumpTo(steps.at(-1).camera);
  return {mode: 'flight', duration, clickToMotionMs: firstMove - t0, totalMs: performance.now() - t0,
    stretch: (performance.now() - firstMove) / duration, heldMs: held, holds, forced, steps: steps.length, warmMs, warmViews: warm.views};
}

export function createPrefetcher(ML, protocol = 'gatedfly', concurrency = 16) {
  const cache = new Map(), queue = []; let active = 0;
  ML.addProtocol(protocol, async (req, ac) => {
    const raw = req.url.slice(protocol.length + 3);
    const hit = cache.get(raw); if (hit) { const b = await hit.catch(() => null); if (b) return {data: b.slice(0)}; }
    const r = await fetch(raw, {signal: ac.signal}); if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), {status: r.status});
    return {data: await r.arrayBuffer()};
  });
  const pump = () => { while (active < concurrency && queue.length) { const u = queue.shift(); active++;
    const p = fetch(u).then(r => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); });
    cache.set(u, p); p.catch(() => cache.delete(u)).finally(() => { active--; pump(); }); } };
  return {
    transformRequest: (url, type) => type === 'Tile' && /^https?:/.test(url) ? {url: protocol + '://' + url} : {url},
    prefetch(source, ids) {
      for (const id of ids) { const c = id.canonical;
        const u = source.tiles[0].replace('{z}', c.z).replace('{x}', c.x).replace('{y}', c.y);
        if (!cache.has(u) && !queue.includes(u)) queue.push(u); }
      pump();
    }
  };
}

// Load the coarsest tiles the route needs into the live map's memory behind a frozen
// snapshot, so every later pose has an in-memory ancestor (MapLibre placeholder rule).
const ANCESTOR_LEVELS = 2;
async function warmAncestors(live, registry, sources, steps, prefetch) {
  const origin = {center: live.getCenter(), zoom: live.getZoom(), bearing: live.getBearing(), pitch: live.getPitch(), padding: live.getPadding()};
  const apex = steps.reduce((a, st) => st.camera.zoom < a.camera.zoom ? st : a, steps[0]);
  for (const [i, {id, s}] of sources.entries()) {
    const apexZ = Math.min(...steps.flatMap(st => st.ids[i][2].map(t => t.overscaledZ)));
    const keys = new Map();
    for (const st of steps) for (const t of st.ids[i][2]) { const a = t.scaledTo(Math.max(s.minzoom, Math.min(apexZ - ANCESTOR_LEVELS, t.overscaledZ))); keys.set(a.key, a); }
    prefetch(s, [...keys.values()]);
  }
  const missing = () => steps.flatMap(st => st.ids.flatMap(([id, mz, list]) => list.filter(t => !registry.covered(id, t, mz)).map(t => [id, t])));
  if (!missing().length) return {views: 0};
  const canvas = live.getCanvas(), doc = canvas.ownerDocument;
  const shot = doc.createElement('canvas'); shot.width = canvas.width; shot.height = canvas.height;
  await new Promise(res => { live.once('render', () => { shot.getContext('2d').drawImage(canvas, 0, 0); res(); }); live.triggerRepaint(); });
  shot.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none';
  shot.className = 'gated-fly-warmup'; live.getContainer().append(shot);
  const tag = {preparedCamera: 'warmup'};
  const settle = () => new Promise(res => { const check = () => { if (live.areTilesLoaded()) { live.off('render', check); res(); } };
    live.on('render', check); live.triggerRepaint(); setTimeout(() => { live.off('render', check); res(); }, 3000); });
  let views = 0;
  try {
    for (const st of steps) {
      const gap = missing(); if (!gap.length) break;
      live.jumpTo({center: st.camera.center, zoom: Math.max(0, apex.camera.zoom - ANCESTOR_LEVELS), bearing: st.camera.bearing, pitch: st.camera.pitch, padding: st.camera.padding}, tag);
      views++; await settle();
    }
    live.jumpTo(origin, tag); await settle();
  } finally { shot.remove(); }
  return {views};
}
