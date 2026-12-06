// node demo/export.mjs [out.html]          the demo (OpenFreeMap or offline slow tiles)
// node demo/export.mjs --bench [out.html]  the device benchmark
// Each page is a single static HTML file: MapLibre loads from jsDelivr, the plugin is inlined.
import {readFile, readdir, writeFile} from 'node:fs/promises';
const root = new URL('../', import.meta.url);
const read = file => readFile(new URL(file, root), 'utf8');
const dataModule = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64');
const {version} = JSON.parse(await read('node_modules/maplibre-gl/package.json'));
const cdn = 'https://cdn.jsdelivr.net/npm/maplibre-gl@' + version + '/dist/';
const modules = (await readdir(new URL('dist/', root))).filter(f => f.endsWith('.js')).sort().map(f => f.slice(0, -3));
const imports = {'maplibre-gl': cdn + 'maplibre-gl.mjs', 'demo/tiles': dataModule(await read('demo/tiles.js'))};
for (const name of modules)
  imports['prepared/' + name] = dataModule((await read('dist/' + name + '.js')).replace(/'\.\/(\w+)\.js'/g, "'prepared/$1'"));
const bench = process.argv[2] === '--bench';
const args = process.argv.slice(bench ? 3 : 2);
const page = bench ? 'bench' : 'app', shell = bench ? 'demo/bench.html' : 'demo/index.html';
const app = (await read('demo/' + page + '.js'))
  .replace("'/node_modules/maplibre-gl/dist/maplibre-gl.mjs'", "'maplibre-gl'")
  .replace("'/dist/index.js'", "'prepared/index'")
  .replace("'/demo/tiles.js'", "'demo/tiles'")
  .replace("const modes = ['live', 'offline', 'fixture'];", "const modes = ['live', 'offline'];");
const html = (await read(shell))
  .replace('/node_modules/maplibre-gl/dist/maplibre-gl.css', cdn + 'maplibre-gl.css')
  .replace('<link rel="stylesheet" href="/demo/style.css">', '<style>' + await read('demo/style.css') + '</style>')
  .replace(/<option value="fixture">[^<]*<\/option>/, '')
  .replace('<script type="module" src="/demo/' + page + '.js"></script>', () =>
    '<script type="importmap">' + JSON.stringify({imports}) + '</script>\n<script type="module">' + app + '</script>');
await writeFile(args[0] ?? (bench ? 'Prepared-Camera-Benchmark.html' : 'Prepared-Camera-Demo.html'), html);
