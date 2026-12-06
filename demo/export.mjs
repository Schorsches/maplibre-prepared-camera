import {readFile, writeFile} from 'node:fs/promises';
const root = new URL('../',import.meta.url);
const read = file=>readFile(new URL(file,root),'utf8');
const dataModule = text=>'data:text/javascript;base64,'+Buffer.from(text).toString('base64');
const {version} = JSON.parse(await read('node_modules/maplibre-gl/package.json'));
const cdn='https://cdn.jsdelivr.net/npm/maplibre-gl@'+version+'/dist/';
const imports={};
for(const name of ['readiness','flight','probe','coverage','warmup','gated','snapshot','index']){
  const code=(await read('dist/'+name+'.js')).replaceAll("'./readiness.js'","'prepared/readiness'")
    .replaceAll("'./flight.js'","'prepared/flight'").replaceAll("'./probe.js'","'prepared/probe'")
    .replaceAll("'./coverage.js'","'prepared/coverage'").replaceAll("'./warmup.js'","'prepared/warmup'").replaceAll("'./gated.js'","'prepared/gated'").replaceAll("'./snapshot.js'","'prepared/snapshot'");
  imports['prepared/'+name]=dataModule(code);
}
imports['maplibre-gl']=cdn+'maplibre-gl.mjs';
// node demo/export.mjs [out.html]          the OpenFreeMap demo
// node demo/export.mjs --bench [out.html]  the device benchmark
const bench = process.argv[2] === '--bench';
const args = process.argv.slice(bench ? 3 : 2);
const page = bench ? 'bench' : 'app', shell = bench ? 'demo/bench.html' : 'demo/index.html';
let app=(await read('demo/'+page+'.js')).replace("'/node_modules/maplibre-gl/dist/maplibre-gl.mjs'","'maplibre-gl'")
  .replace("'/dist/index.js'","'prepared/index'")
  .replace("const live = query.get('style') !== 'fixture';","const live = true;");
const css=await read('demo/style.css');
let html=(await read(shell))
  .replace('/node_modules/maplibre-gl/dist/maplibre-gl.css',cdn+'maplibre-gl.css')
  .replace('<link rel="stylesheet" href="/demo/style.css">','<style>'+css+'</style>')
  .replace('<a id="switch"', '<a hidden id="switch"')
  .replace('<option value="fixture">Local test tiles</option>', '')
  .replace('<script type="module" src="/demo/'+page+'.js"></script>',()=>
    '<script type="importmap">'+JSON.stringify({imports})+'</script>\n<script type="module">'+app+'</script>');
await writeFile(args[0] ?? (bench ? 'Prepared-Camera-Benchmark.html' : 'OpenFreeMap-Camera-Demo.html'),html);
