// The demo is written the way an app would be: it owns its map and adds prepared transitions with one line.
import {Map, addProtocol} from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
import {preparedCamera} from '/dist/index.js';
import {installSlowTiles, slowStyle, setDelay, holeMeter, HOLE} from '/demo/tiles.js';
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const modes = ['live', 'offline', 'fixture'];
const mode = modes.includes(query.get('style')) ? query.get('style') : 'live';
const live = mode === 'live';
const raster = query.get('type') === 'raster';
const delay = Number(query.get('delay') ?? (mode === 'offline' ? 300 : 220));
const start = {center: [8.37, 49.19], zoom: 10};
const places = [[13.405, 52.52], [4.352, 50.847], [8.37, 49.19]];
const rhine = [[7.5, 47.6], [8.7, 50.1]];
const status = $('status');
const say = text => { status.textContent = text; };

// Local fixture tiles from demo/server.mjs, used by the test suite.
const tileTemplate = ext => location.origin + '/tiles/{z}/{x}/{y}.' + ext + '?delay=' + delay;
const fixture = () => ({version: 8, sources: {base: raster ?
  {type: 'raster', tileSize: 256, tiles: [tileTemplate('png')]} : {type: 'vector', tiles: [tileTemplate('pbf')]}},
  layers: [{id: 'empty', type: 'background', paint: {'background-color': HOLE}},
    ...(raster ? [{id: 'grid', type: 'raster', source: 'base', paint: {'raster-fade-duration': 0}}] : [
      {id: 'land', type: 'fill', source: 'base', 'source-layer': 'land', paint: {'fill-color': '#378571', 'fill-antialias': false}},
      {id: 'roads', type: 'line', source: 'base', 'source-layer': 'roads', paint: {'line-color': '#f3ddb9', 'line-width': 3}}])]});

// MapLibre permits absent vector tiles in sparse datasets. Report an HTTP failure explicitly
// before it can become a successful empty tile.
const checked = 'demo-checked-tile';
addProtocol(checked, async (request, controller) => {
  const response = await fetch(request.url.slice(checked.length + 3), {signal: controller.signal});
  if (!response.ok) throw new Error('Tile request failed (HTTP ' + response.status + ').');
  return {data: await response.arrayBuffer(), cacheControl: response.headers.get('Cache-Control') ?? undefined,
    expires: response.headers.get('Expires') ?? undefined};
});
const transformRequest = (url, type) => ({url: type === 'Tile' && (url.startsWith('https://tiles.openfreemap.org/') ||
  (mode === 'fixture' && url.startsWith(location.origin + '/tiles/'))) ? checked + '://' + url : url});
if (mode === 'offline') { setDelay(delay); installSlowTiles(addProtocol); }

const options = Object.fromEntries(['maxWaitMs', 'maxPrepareMs', 'holdMs', 'maxHoldMs'].filter(k => query.has(k)).map(k => [k, Number(query.get(k))]));
const map = new Map({container: $('map'), ...start, transformRequest, maxTileCacheSize: 128,
  style: live ? 'https://tiles.openfreemap.org/styles/liberty' : mode === 'offline' ? slowStyle() : fixture(),
  attributionControl: live ? {} : false, fadeDuration: live ? 300 : 0});

// The one line an app adds. map.flyTo, map.fitBounds and map.jumpTo are now prepared; map.flyToPC and map.jumpToPC return promises.
let controller = preparedCamera(map, options);
const meter = live ? undefined : holeMeter(map);

// Controls.
$('tiles').value = mode;
$('tiles').onchange = () => { query.set('style', $('tiles').value); query.delete('delay'); location.search = query; };
$('delay-row').hidden = mode !== 'offline';
$('delay').value = String(delay);
$('delay-out').value = delay + ' ms';
$('delay').oninput = () => {
  setDelay($('delay').value);
  $('delay-out').value = $('delay').value + ' ms';
  query.set('delay', $('delay').value);
  history.replaceState(null, '', '?' + query);
};
if (matchMedia('(prefers-reduced-motion: reduce)').matches)
  $('note').textContent = 'Your system asks for reduced motion, so Fly and Fit move instantly, as MapLibre does.';

map.on('error', event => say(event.error.message));
map.once('idle', () => say(live ? 'Ready.' : mode === 'offline'
  ? 'Offline tiles · ' + delay + ' ms per tile. Magenta shows missing coverage.'
  : 'Local test tiles · ' + delay + ' ms delay per request. Magenta shows missing coverage.'));
const flying = () => { if (status.textContent !== 'Flying…') say('Flying…'); };
const forced = ({detail}) => { if (detail.forced) say('Flying without full coverage…'); };
const loading = ({detail}) => say('Loading the route · ' + Math.round(100 * detail.covered / detail.total) + ' %');
function listen(c) {
  c.addEventListener('flightprepare', loading); c.addEventListener('flightprogress', flying); c.addEventListener('flighthold', forced);
}
listen(controller);

const prepared = () => $('engine').value === 'Prepared';
const destination = () => ({center: places[Number($('place').value)], zoom: 11});
let action = 0, preparedFlight, preparationExpiry;
function clearPreparation() { clearTimeout(preparationExpiry); preparedFlight?.cancel(); preparedFlight = undefined; }
function stopAll() { action++; clearPreparation(); controller?.cancel(); map.stop(); }
function sync() { $('prepare').disabled = !prepared(); }

$('engine').onchange = () => {
  stopAll();
  if (prepared()) { controller = preparedCamera(map, options); listen(controller); }
  else { controller.uninstall(); controller = undefined; }
  sync();
  say(prepared() ? 'Prepared camera on. map.flyTo, fitBounds and jumpTo are prepared.' : 'Native MapLibre camera.');
};
$('place').onchange = () => { stopAll(); say('Ready.'); };

const holes = () => {
  if (!meter) return '';
  const {holes} = meter.stop();
  return ' · ' + holes + (holes === 1 ? ' frame' : ' frames') + ' with holes';
};
function offerReturn() { $('place').value = $('place').value === '2' ? '0' : '2'; }
function describe(r) {
  if (r.mode !== 'flight') return r.mode + ' · ' + Math.round(r.preparationMs) + ' ms preparation';
  return 'flight · ' + Math.round(r.clickToMotionMs) + ' ms to motion · stretch ' + r.stretch.toFixed(2) +
    (r.minSpeed < 1 ? ' · slowed to ' + Math.round(100 * r.minSpeed) + ' % (' + Math.round(r.heldMs) + ' ms)' : ' · steady') +
    (r.forcedAdvances ? ' · ' + r.forcedAdvances + ' frames without coverage' : '');
}
// Resolves when the camera has arrived and its tiles are drawn. Warm-up moves of a prepared
// flight are silent, so the first moveend is the arrival.
async function moved(call) {
  // A gesture on the map ends a prepared move before it starts, without a moveend.
  const container = map.getCanvasContainer(), inputs = ['pointerdown', 'wheel', 'keydown'];
  let quit;
  const interrupted = new Promise((_, reject) => {
    quit = event => { if (event.type !== 'keydown' || /^(Arrow|[-+=_]$)/.test(event.key)) reject(new DOMException('Interrupted by input', 'AbortError')); };
    for (const type of inputs) container.addEventListener(type, quit, true);
  });
  const end = map.once('moveend');
  call();
  try { await Promise.race([end, interrupted]); }
  finally { for (const type of inputs) container.removeEventListener(type, quit, true); }
  if (!map.loaded() || !map.areTilesLoaded()) await map.once('idle');
}

async function run(id, move) {
  meter?.start();
  try {
    const text = await move();
    if (id === action) { say(text + holes()); offerReturn(); }
  } catch (error) {
    meter?.stop();
    if (id === action) say(error.name === 'AbortError' ? 'Cancelled.' : error.message);
  }
}

$('prepare').onclick = async () => {
  const id = ++action;
  clearPreparation();
  say('Preparing the flight…');
  try {
    const handle = await controller.prepare({kind: 'fly', camera: {...destination(), duration: 1600}});
    if (id !== action) { handle.cancel(); return; }
    preparedFlight = handle;
    preparationExpiry = setTimeout(() => {
      if (preparedFlight === handle) { preparedFlight = undefined; say('Preparation expired. Fly will prepare a new route.'); }
    }, 10000);
    say('Ready. Select Fly within 10 seconds.');
  } catch (error) { if (id === action) say(error.name === 'AbortError' ? 'Preparation cancelled.' : error.message); }
};
$('fly').onclick = () => {
  const id = ++action, camera = {...destination(), duration: 1600};
  const handle = preparedFlight;
  preparedFlight = undefined;
  clearTimeout(preparationExpiry);
  say(prepared() ? 'Preparing map…' : 'Moving…');
  run(id, async () => prepared()
    ? describe(await (handle ? handle.play() : map.flyToPC(camera)))
    : (await moved(() => map.flyTo(camera)), 'Native flight complete'));
};
$('jump').onclick = () => {
  const id = ++action;
  clearPreparation();
  say(prepared() ? 'Preparing map…' : 'Moving…');
  run(id, async () => prepared()
    ? describe(await map.jumpToPC(destination()))
    : (await moved(() => map.jumpTo(destination())), 'Native jump complete'));
};
$('fit').onclick = () => {
  const id = ++action;
  clearPreparation();
  say(prepared() ? 'Preparing map…' : 'Moving…');
  // The same call an app already makes. With the plugin installed it runs as a prepared flight.
  run(id, async () => { await moved(() => map.fitBounds(rhine, {padding: 40, duration: 1600})); return 'Fit complete'; });
};
$('cancel').onclick = () => { stopAll(); say('Cancelled.'); };
sync();
globalThis.map = map; // for the browser console
export {map, controller};
