// Real-device Fly benchmark on plugin defaults. Each route runs cold (new map, cache-busted tile URLs)
// and warm (the same map, tiles already in memory). Results are comparable across devices.
import {Map, addProtocol} from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
import {preparedCamera} from '/dist/index.js';
import {installSlowTiles, slowStyle, setDelay} from '/demo/tiles.js';
const $ = id => document.getElementById(id);
const start = {center: [8.37, 49.19], zoom: 10, bearing: 0, pitch: 0};
export const routes = [
  {name: 'short', camera: {center: [8.4037, 49.0069], zoom: 13}},
  {name: 'medium', camera: {center: [13.405, 52.52], zoom: 11}},
  {name: 'long', camera: {center: [12.4964, 41.9028], zoom: 12}},
  {name: 'pitched', camera: {center: [13.405, 52.52], zoom: 14, pitch: 60, bearing: 30}},
  {name: 'globe', camera: {center: [-74.006, 40.7128], zoom: 10}, globe: true},
];
const fixtureStyle = () => ({version: 8, sources: {base: {type: 'vector', tiles: [location.origin + '/tiles/{z}/{x}/{y}.pbf?delay=160']}},
  layers: [{id: 'empty', type: 'background', paint: {'background-color': '#ee42da'}},
    {id: 'land', type: 'fill', source: 'base', 'source-layer': 'land', paint: {'fill-color': '#378571'}}]});

function device() {
  const gl = document.createElement('canvas').getContext('webgl2');
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  return {userAgent: navigator.userAgent, gpu: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown',
    dpr: devicePixelRatio, viewport: innerWidth + 'x' + innerHeight, cores: navigator.hardwareConcurrency ?? null};
}

// Frames: 'move' intervals during the flight. A frame is missed when an interval exceeds 1.5 display refreshes.
async function refreshMs() {
  const t = [];
  await new Promise(done => { const tick = now => { t.push(now); t.length < 31 ? requestAnimationFrame(tick) : done(); }; requestAnimationFrame(tick); });
  const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b);
  return d[d.length >> 1];
}
const heap = () => performance.memory?.usedJSHeapSize;

async function runOne(map, route, refresh) {
  const moves = [];
  let peak = heap() ?? 0;
  const onMove = e => { if (e.preparedCamera !== 'warmup') moves.push(performance.now()); const h = heap(); if (h > peak) peak = h; };
  map.on('move', onMove);
  try {
    const r = await map.flyToPC({...route.camera, duration: undefined});
    const gaps = moves.slice(1).map((v, i) => v - moves[i]);
    return {mode: r.mode, clickToMotionMs: Math.round(r.clickToMotionMs), durationMs: Math.round(r.durationMs),
      stretch: +r.stretch.toFixed(2), heldMs: Math.round(r.heldMs), forcedAdvances: r.forcedAdvances,
      frames: moves.length, missedFrames: gaps.filter(g => g > refresh * 1.5).length,
      peakHeapMiB: peak ? +(peak / 2 ** 20).toFixed(1) : null};
  } finally { map.off('move', onMove); }
}

let offline = false;
const styleFor = tiles => tiles === 'live' ? 'https://tiles.openfreemap.org/styles/liberty' : tiles === 'offline' ? slowStyle('slow-bench') : fixtureStyle();
// An app's own map plus the one-line plugin install, as in production.
function createMap(container, tiles, globe, bust) {
  const map = new Map({container, style: styleFor(tiles), ...start, attributionControl: false,
    transformRequest: (url, type) => ({url: bust && type === 'Tile' && url.startsWith('http') ? url + (url.includes('?') ? '&' : '?') + 'bench=' + bust : url})});
  if (globe) map.once('style.load', () => map.setProjection({type: 'globe'}));
  return {map, camera: preparedCamera(map)};
}
const idle = map => new Promise(r => map.loaded() && map.areTilesLoaded() ? r() : map.once('idle', r));

// tiles: 'live' (OpenFreeMap), 'offline' (generated in the browser, 160 ms) or 'fixture' (demo server).
export async function benchmark(tiles, log = () => {}) {
  if (tiles === true || tiles === false) tiles = tiles ? 'live' : 'fixture';
  if (tiles === 'offline' && !offline) { offline = true; setDelay(160); installSlowTiles(addProtocol, 'slow-bench'); }
  const refresh = await refreshMs(), rows = [];
  for (const route of routes) {
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0';
    $('map').style.position = 'relative';
    $('map').append(host);
    const {map, camera} = createMap(host, tiles, route.globe, Date.now() + route.name);
    try {
      await idle(map);
      log('cold ' + route.name);
      rows.push({route: route.name, run: 'cold', ...await runOne(map, route, refresh)});
      map.jumpTo(start);
      await idle(map);
      log('warm ' + route.name);
      rows.push({route: route.name, run: 'warm', ...await runOne(map, route, refresh)});
    } catch (e) { rows.push({route: route.name, run: 'error', error: e.name + ': ' + e.message}); }
    finally { camera.uninstall(); map.remove(); host.remove(); }
  }
  return {date: new Date().toISOString(), device: device(), refreshMs: +refresh.toFixed(2), tiles: {live: 'OpenFreeMap', offline: 'offline 160 ms', fixture: 'fixture 160 ms'}[tiles], rows};
}

export function table(report) {
  const cols = ['route', 'run', 'mode', 'clickToMotionMs', 'durationMs', 'stretch', 'heldMs', 'forcedAdvances', 'frames', 'missedFrames', 'peakHeapMiB', 'error'];
  const used = cols.filter(c => report.rows.some(r => r[c] !== undefined));
  const cells = [used, ...report.rows.map(r => used.map(c => String(r[c] ?? '')))];
  const width = used.map((_, i) => Math.max(...cells.map(row => row[i].length)));
  const line = row => row.map((v, i) => v.padStart(width[i])).join('  ');
  return [`${report.device.gpu} · dpr ${report.device.dpr} · ${report.device.viewport} · refresh ${report.refreshMs} ms · ${report.tiles}`,
    report.device.userAgent, '', ...cells.map(line)].join('\n');
}

let last;
$('run').onclick = async () => {
  $('run').disabled = true;
  try {
    last = await benchmark($('tiles').value, step => { $('status').textContent = 'Running: ' + step; });
    $('out').textContent = table(last);
    console.table(last.rows);
    $('status').textContent = 'Done. Copy JSON to compare devices.';
  } catch (e) { $('status').textContent = e.message; }
  finally { $('run').disabled = false; }
};
$('copy').onclick = () => last && navigator.clipboard.writeText(JSON.stringify(last, null, 2));
