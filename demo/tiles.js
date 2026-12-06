// Offline slow tiles, generated in the browser: no tile server, works from any static host or file://.
// Each raster tile is drawn on demand after an adjustable delay, so a cold camera move reveals
// missing coverage as the magenta background.
export const HOLE = '#ee42da';
let delayMs = 300;
export const setDelay = ms => { delayMs = Math.max(0, Math.min(5000, Number(ms) || 0)); };
export const getDelay = () => delayMs;

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Tile request aborted.', 'AbortError')); }, {once: true});
});

async function draw(z, x, y) {
  const size = 256, canvas = new OffscreenCanvas(size, size), ctx = canvas.getContext('2d');
  ctx.fillStyle = (x + y) % 2 ? '#2f6f62' : '#3d8574';
  ctx.fillRect(0, 0, size, size);
  ctx.strokeStyle = '#f3ddb9';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);
  ctx.fillStyle = '#ffffff';
  ctx.font = '600 22px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(z + '/' + x + '/' + y, size / 2, size / 2 + 8);
  return (await canvas.convertToBlob({type: 'image/png'})).arrayBuffer();
}

export function installSlowTiles(addProtocol, name = 'slow') {
  addProtocol(name, async (request, controller) => {
    const [z, x, y] = request.url.slice(name.length + 3).split('/').map(Number);
    await sleep(delayMs, controller.signal);
    return {data: await draw(z, x, y)};
  });
}

export const slowStyle = (name = 'slow') => ({version: 8,
  sources: {slow: {type: 'raster', tileSize: 256, maxzoom: 19, tiles: [name + '://{z}/{x}/{y}']}},
  layers: [{id: 'hole', type: 'background', paint: {'background-color': HOLE}},
    {id: 'tiles', type: 'raster', source: 'slow', paint: {'raster-fade-duration': 0}}]});

// Counts frames that showed missing coverage to the user. A frame drawn under a prepared-camera
// snapshot is hidden, so it does not count.
export function holeMeter(map) {
  const probe = document.createElement('canvas');
  probe.width = 16; probe.height = 12;
  const ctx = probe.getContext('2d', {willReadFrequently: true});
  let counting = false, frames = 0, holes = 0;
  map.on('render', () => {
    if (!counting || map.getContainer().querySelector('.prepared-camera-snapshot')) return;
    ctx.drawImage(map.getCanvas(), 0, 0, probe.width, probe.height);
    const {data} = ctx.getImageData(0, 0, probe.width, probe.height);
    frames++;
    for (let i = 0; i < data.length; i += 4)
      if (data[i] > 180 && data[i + 1] < 110 && data[i + 2] > 160) { holes++; return; }
  });
  return {start() { counting = true; frames = holes = 0; }, stop() { counting = false; return {frames, holes}; }};
}
