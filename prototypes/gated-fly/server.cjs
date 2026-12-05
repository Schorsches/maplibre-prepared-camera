// PROTOTYPE server: page, module, MapLibre dist and delayed fixture tiles on one origin.
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const root = path.resolve(__dirname, '../..'), here = __dirname;
const types = {html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', pbf: 'application/x-protobuf'};
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'); let file;
  const m = /^\/tiles\/\d+\/\d+\/\d+\.pbf$/.exec(u.pathname);
  if (m) { await new Promise(r => setTimeout(r, Math.min(5000, +u.searchParams.get('delay') || 0))); file = path.join(root, 'demo/fixtures/grid.pbf'); }
  else if (u.pathname === '/' ) file = path.join(here, 'page.html');
  else if (u.pathname === '/gated-fly.js') file = path.join(here, 'gated-fly.js');
  else if (u.pathname.startsWith('/ml/')) file = path.join(root, 'node_modules/maplibre-gl/dist', path.basename(u.pathname));
  if (!file || !fs.existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, {'content-type': types[file.split('.').pop()], 'cache-control': 'no-store'}).end(fs.readFileSync(file));
}).listen(+process.env.PORT || 4190, '127.0.0.1');
