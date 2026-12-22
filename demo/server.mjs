import http from 'node:http';
import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const assets = new Set(['demo/index.html','demo/app.js','demo/bench.html','demo/bench.js','demo/style.css','demo/tiles.js','dist/index.js','dist/readiness.js','dist/flight.js','dist/probe.js','dist/coverage.js','dist/warmup.js','dist/gated.js','dist/governor.js','dist/input.js','dist/route.js','dist/jump.js','dist/snapshot.js',
  ...['maplibre-gl.mjs','maplibre-gl-shared.mjs','maplibre-gl-worker.mjs','maplibre-gl.css'].map(p=>'node_modules/maplibre-gl/dist/'+p)]);
const mime = {js:'application/javascript',mjs:'application/javascript',html:'text/html',css:'text/css',pbf:'application/x-protobuf',png:'image/png'};
http.createServer(async (req,res) => {
  try {
    const url = new URL(req.url,'http://localhost');
    let path = url.pathname.substring(1) || 'demo/index.html';
    const match = /^tiles\/(\d+)\/(\d+)\/(\d+)\.(png|pbf)$/.exec(path);
    if (match) {
      const ms = Math.min(5000, Math.max(0,Number(url.searchParams.get('delay')) || 0));
      await new Promise(resolve=>setTimeout(resolve,ms));
      if (res.destroyed) return;
      if (url.searchParams.get('fail') === '1') {res.writeHead(503).end();return;}
      path = 'demo/fixtures/grid.'+match[4];
    } else if (!assets.has(path)) {res.writeHead(404).end();return;}
    const file = process.env.MAPLIBRE_DIST && path.startsWith('node_modules/maplibre-gl/dist/')
      ? join(process.env.MAPLIBRE_DIST, path.split('/').pop()) : new URL(path,root);
    const bytes = await readFile(file);
    res.writeHead(200,{'Content-Type':mime[path.split('.').pop()], 'Cache-Control':match?'no-store':'no-cache'}).end(bytes);
  } catch {res.writeHead(500).end();}
}).listen(Number(process.env.PORT ?? 4177),'127.0.0.1',()=>console.log('Open http://127.0.0.1:'+(process.env.PORT ?? 4177)));
