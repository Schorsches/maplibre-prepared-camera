import {test, expect} from '@playwright/test';

async function open(page, query='') {
  await page.goto('/?style=fixture&'+query);
  await page.waitForFunction(()=>document.querySelector('#status')?.textContent.includes('Local test tiles'));
  await page.evaluate(async () => {
    const {controller} = await import('/demo/app.js');
    window.camera = controller;
    window.target = {center:[13.405,52.52],zoom:11};
    const out = document.createElement('canvas');
    out.width=7; out.height=5;
    const ctx = out.getContext('2d',{willReadFrequently:true});
    const last = new WeakMap();
    window.frames = [];
    window.flightAudit = [];
    const output = document.createElement('canvas');
    const pixelRead = output.getContext('2d',{willReadFrequently:true});
    controller.addEventListener('flightframe', ({detail})=>{
      const layer=document.querySelector('.prepared-camera-frame');
      const gl=controller.map.getCanvas();
      const bounds=layer.getBoundingClientRect(), liveBounds=gl.getBoundingClientRect();
      output.width=layer.width;output.height=layer.height;
      pixelRead.drawImage(layer,0,0);
      const pixels=pixelRead.getImageData(0,0,output.width,output.height).data;
      let missing=0,hash=2166136261,land=0;
      for(let j=0;j<pixels.length;j+=4){
        if(pixels[j+3]!==255 || (pixels[j]>170 && pixels[j+1]<130 && pixels[j+2]>150)) missing++;
        if(pixels[j]===55 && pixels[j+1]===133 && pixels[j+2]===113) land++;
        hash=Math.imul(hash^pixels[j],16777619);
      }
      flightAudit.push({index:detail.index,missing,hash,land,pixels:pixels.length/4,
        covers:Math.abs(bounds.width-liveBounds.width)<1.1 && Math.abs(bounds.height-liveBounds.height)<1.1 && Math.abs(bounds.left-liveBounds.left)<1 && Math.abs(bounds.top-liveBounds.top)<1 && getComputedStyle(gl).opacity==='0'});
    });
    // Sample the just-drawn WebGL buffer before the browser discards it.
    const {Map} = await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const realFire=Map.prototype.fire;
    Map.prototype.fire=function(e,...args) {
      if(e.type==='render') {
        ctx.drawImage(this.getCanvas(),0,0,7,5);
        const {data} = ctx.getImageData(0,0,7,5);
        let missing=0;
        for(let i=0;i<data.length;i+=4) if(data[i]>180 && data[i+1]<110 && data[i+2]>160) missing++;
        last.set(this,missing);
        if(this===controller.map&&!document.querySelector('.prepared-camera-frame')) frames.push(missing);
      }
      return realFire.call(this,e,...args);
    };
    controller.addEventListener('activechange',e=>frames.push(last.get(e.detail.map) ?? 35));
  });
}
for (const type of ['vector','raster']) {
  test(type+' cold jump keeps the destination covered at cutover',async({page})=>{
    await open(page,'type='+type+'&delay=220');
    const results=await page.evaluate(async()=>{
      frames.length=0;
      const map=camera.map;
      const settled=map.once('idle');
      map.jumpTo(target);
      await settled;
      const native=frames.slice();
      const reset=map.once('idle');
      map.jumpTo({center:[8.37,49.19],zoom:10});
      await reset;
      frames.length=0;
      const result=await camera.jumpTo(target);
      return {native,prepared:frames.slice(),result,oldMapReplaced:map!==camera.map,canvases:document.querySelectorAll('.maplibregl-canvas').length};
    });
    console.log(type,JSON.stringify(results));
    expect(Math.max(...results.native)).toBe(35);
    expect(results.prepared.length).toBeGreaterThan(0);
    expect(Math.max(...results.prepared)).toBe(0);
    expect(results.oldMapReplaced).toBe(true);
    expect(results.canvases).toBe(1);
  });
}
test('reduced motion preserves fly offset and skips route work',async({page})=>{
  await page.emulateMedia({reducedMotion:'reduce'});
  await open(page);
  const r=await page.evaluate(()=>camera.flyTo({...target,offset:[35,15]}));
  expect(r.reason).toBe('instant'); expect(r.samplesReady).toBe(0);
});
test('new intent invalidates prepared handles, play is idempotent',async({page})=>{
  await open(page,'delay=20');
  const result=await page.evaluate(async()=>{
    const old=await camera.prepare({kind:'jump',camera:target});
    const newer=await camera.prepare({kind:'jump',camera:{center:[4.35,50.85],zoom:9}});
    const stale=await old.play().catch(e=>e.name);
    const first=newer.play(), second=newer.play();
    await first;
    return {stale,same:first===second,center:camera.map.getCenter().lng};
  });
  expect(result).toEqual({stale:'AbortError',same:true,center:4.35});
});
test('timeout preserves interactive origin and releases stage',async({page})=>{
  await open(page,'maxWaitMs=70&delay=350');
  const result=await page.evaluate(async()=>{
    const original=camera.map;
    const error=await camera.jumpTo(target).catch(e=>e.name);
    return {error,same:camera.map===original,count:document.querySelectorAll('.maplibregl-canvas').length};
  });
  expect(result).toEqual({error:'TimeoutError',same:true,count:1});
});
test('tile failure preserves origin',async({page})=>{
  await open(page,'failStage=1&delay=20');
  const result=await page.evaluate(async()=>{
    const original=camera.map;
    try {await camera.jumpTo(target);return false;}catch {return original===camera.map;}
  });
  expect(result).toBe(true);
});
test('signal and subsequent user interaction discard speculative work',async({page})=>{
  await open(page,'delay=50');
  const result=await page.evaluate(async()=>{
    const s=new AbortController();
    const pending=camera.flyTo(target,s.signal).catch(e=>e.name);
    s.abort();
    const a=await pending;
    const h=await camera.prepare({kind:'jump',camera:target});
    camera.map.getCanvas().dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
    const b=await h.play().catch(e=>e.name);
    camera.destroy(); camera.destroy();
    return {a,b,count:document.querySelectorAll('.maplibregl-canvas').length};
  });
  expect(result).toEqual({a:'AbortError',b:'AbortError',count:0});
});
test('antimeridian flight finishes on the intended world copy',async({page})=>{
  await open(page,'delay=25&maxWaitMs=8000');
  const data=await page.evaluate(async()=>{
    await camera.jumpTo({center:[179,20],zoom:5});
    const result=await camera.flyTo({center:[-179,21],zoom:6,duration:400});
    return {result,lng:camera.map.getCenter().lng};
  });
  expect(data.result.mode).toBe('flight');
  expect((data.lng+360)%360).toBeCloseTo(181);
});
test('a prepared flight keeps its original coordinate if the caller edits the input',async({page})=>{
  await open(page,'delay=30&maxWaitMs=6000');
  const end=await page.evaluate(async()=>{
    const opts={center:[13.405,52.52],zoom:11,duration:300};
    const h=await camera.prepare({kind:'fly',camera:opts});
    opts.center[0]=1; opts.zoom=8;
    await h.play();
    return [camera.map.getCenter().lng,camera.map.getZoom()];
  });
  expect(end[0]).toBeCloseTo(13.405);expect(end[1]).toBeCloseTo(11);
});
test('a held transition expires and leaves the origin intact',async({page})=>{
  await open(page,'delay=15&holdMs=60');
  const data=await page.evaluate(async()=>{
    const original=camera.map;
    const h=await camera.prepare({kind:'jump',camera:target});
    await new Promise(resolve=>setTimeout(resolve,130));
    return {error:await h.play().catch(e=>e.name),same:original===camera.map};
  });
  expect(data).toEqual({error:'AbortError',same:true});
});
test('continuously repainting globe with an application protocol can use the render gate',async({page})=>{
  await open(page,'delay=10');
  const data=await page.evaluate(async()=>{
    const {Map,addProtocol,removeProtocol}=await import('/node_modules/maplibre-gl/dist/maplibre-gl.mjs');
    const {PreparedCamera}=await import('/dist/index.js');
    camera.destroy();
    let loaded=0;
    addProtocol('localgrid',async(params,ac)=>{
      const u=new URL(params.url);
      const response=await fetch('/tiles'+u.pathname+'.pbf?delay=30',{signal:ac.signal});
      const data=await response.arrayBuffer();
      loaded++;
      return {data};
    });
    let count=0;
    const c=new PreparedCamera(document.querySelector('#map'),{readiness:'render',
      acceptFrame:(map,view)=>view!=='destination'||map.queryRenderedFeatures({layers:['land']}).length>0,
      createMap:(container,initial)=>{
        const m=new Map({container,center:[8.3,49.1],zoom:2,...initial,style:{
          version:8,projection:{type:'globe'},sources:{s:{type:'vector',tiles:['localgrid://tiles/{z}/{x}/{y}']}},
          layers:[{id:'land',type:'fill',source:'s','source-layer':'land',paint:{'fill-color':'#378571'}}]}});
        if(count++) m.repaint=true;
        return m;
      }});
    try {
      await c.map.once('idle');
      const r=await c.jumpTo({center:[139.7,35.7],zoom:3});
      return {mode:r.mode,loaded,lng:c.map.getCenter().lng};
    } finally {c.destroy();removeProtocol('localgrid');}
  });
  expect(data.mode).toBe('jump');expect(data.loaded).toBeGreaterThan(0);expect(data.lng).toBeCloseTo(139.7);
});
