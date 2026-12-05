import {Map, addProtocol} from '/node_modules/maplibre-gl/dist/maplibre-gl.mjs';
import {PreparedCamera} from '/dist/index.js';
const $ = id => document.getElementById(id);
const query = new URLSearchParams(location.search);
const live = query.get('style') !== 'fixture';
const raster = query.get('type') === 'raster';
const delay = Number(query.get('delay') ?? 220);
const start = {center:[8.37,49.19],zoom:10};
const places = [[13.405,52.52],[4.352,50.847],[8.37,49.19]];
const status = $('status');
const tileTemplate = (ext, fail) => location.origin+'/tiles/{z}/{x}/{y}.'+ext+'?delay='+delay+'&fail='+Number(fail);
function fixture(fail) {
  return {version:8, sources:{base:raster ?
    {type:'raster',tileSize:256,tiles:[tileTemplate('png',fail)]} :
    {type:'vector',tiles:[tileTemplate('pbf',fail)]}},
    layers:[{id:'empty',type:'background',paint:{'background-color':'#ee42da'}},
    ...(raster ? [{id:'grid',type:'raster',source:'base',paint:{'raster-fade-duration':0}}] : [
      {id:'land',type:'fill',source:'base','source-layer':'land',paint:{'fill-color':'#378571','fill-antialias':false}},
      {id:'roads',type:'line',source:'base','source-layer':'roads',paint:{'line-color':'#f3ddb9','line-width':3}}])]};
}
// MapLibre permits absent vector tiles in sparse datasets. For this coverage demo,
// report an HTTP failure explicitly before it can become a successful empty tile.
const checkedProtocol='demo-checked-tile';
addProtocol(checkedProtocol,async (request, controller)=>{
  const raw=request.url.slice(checkedProtocol.length+3);
  const response=await fetch(raw,{signal:controller.signal});
  if(!response.ok) throw new Error('Tile request failed (HTTP '+response.status+').');
  return {data:await response.arrayBuffer(),cacheControl:response.headers.get('Cache-Control') ?? undefined,
    expires:response.headers.get('Expires') ?? undefined};
});
function transformRequest(url,type){
  if(type==='Tile' && (url.startsWith('https://tiles.openfreemap.org/') ||
     (!live && url.startsWith(location.origin+'/tiles/')))) return {url:checkedProtocol+'://'+url};
  return {url};
}
const options = Object.fromEntries(['maxWaitMs','holdMs','maxHoldMs']
  .filter(key=>query.has(key)).map(key=>[key,Number(query.get(key))]));

let created = 0;
const controller = new PreparedCamera($('map'),{...options,createMap(container,camera) {
  const fail = query.has('failStage') && created>0;
  created++;
  return new Map({container,style:live?'https://tiles.openfreemap.org/styles/liberty':fixture(fail),
    ...start,...camera,transformRequest,attributionControl:live?{}:false, fadeDuration:live&&!camera?300:0, maxTileCacheSize:128});
}});
if (live) { $('switch').href='/?style=fixture'; $('switch').textContent='Use delayed test tiles'; }
controller.map.on('error', event => {status.textContent=event.error.message;});
controller.map.once('idle',()=>status.textContent=live?'Ready.':'Local test tiles · '+delay+' ms delay per request. Magenta shows missing coverage.');
controller.addEventListener('flightprogress',()=>{ if(status.textContent!=='Flying…') status.textContent='Flying…'; });
controller.addEventListener('flighthold',({detail})=>{ if(detail.forced) status.textContent='Flying without full coverage…'; });
const select = () => ({center:places[Number($('place').value)], zoom:11});
let action = 0;
let preparedFlight;
let preparationExpiry;
function clearPreparation() {
  clearTimeout(preparationExpiry);
  preparedFlight?.cancel();
  preparedFlight=undefined;
}
$('prepare').onclick=async()=>{
  const id=++action;
  clearPreparation();
  status.textContent='Preparing the flight…';
  try {
    const handle=await controller.prepare({kind:'fly',camera:{...select(),duration:1600}});
    if(id!==action){handle.cancel();return;}
    preparedFlight=handle;
    preparationExpiry=setTimeout(()=>{
      if(preparedFlight===handle){preparedFlight=undefined;status.textContent='Preparation expired. Fly will prepare a new route.';}
    },10000);
    status.textContent='Ready. Select Fly within 10 seconds.';
  } catch(error) {
    if(id===action) status.textContent=error.name==='AbortError'?'Preparation cancelled.':error.message;
  }
};
function resetSelection() {
  action++;
  clearPreparation();
  controller.cancel();
  $('prepare').disabled=$('engine').value==='Native';
  status.textContent='Ready.';
}
$('engine').onchange=resetSelection;
$('place').onchange=resetSelection;
function offerReturn() {
  const select=$('place');
  select.value=select.value==='2'?'0':'2';
}
async function go(kind) {
  const id = ++action;
  try {
    const camera=select();
    if ($('engine').value==='Native') {
      controller.cancel();
      const map=controller.map;
      const idle=map.once('idle');
      if(kind==='jump') map.jumpTo(camera); else map.flyTo({...camera,duration:1600});
      status.textContent='Moving…';
      await idle;
      if(id===action) { status.textContent='Native camera complete.'; offerReturn(); }
    } else {
      status.textContent='Preparing map…';
      const handle=kind==='fly'?preparedFlight:undefined;
      preparedFlight=undefined;
      clearTimeout(preparationExpiry);
      const result=await(handle ? handle.play() : kind==='jump' ? controller.jumpTo(camera) : controller.flyTo({...camera,duration:1600}));
      if(id===action) { status.textContent=describe(result); offerReturn(); }
    }
  } catch(error) {if(id===action) status.textContent=error.name==='AbortError'?'Cancelled.':error.message;}
}
function describe(r) {
  if(r.mode!=='flight') return r.mode+' · '+Math.round(r.preparationMs)+' ms preparation';
  return 'flight · '+Math.round(r.clickToMotionMs)+' ms to motion · stretch '+r.stretch.toFixed(2)+' · held '+Math.round(r.heldMs)+' ms'+(r.forcedAdvances?' · '+r.forcedAdvances+' frames without coverage':'');
}
$('fly').onclick=()=>go('fly'); $('jump').onclick=()=>go('jump');
$('cancel').onclick=()=>{action++;clearPreparation();controller.cancel();controller.map.stop();status.textContent='Cancelled.';};
export {controller};
