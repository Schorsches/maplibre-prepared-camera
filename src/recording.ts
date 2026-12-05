import type {FlyToOptions, Map as LibreMap} from 'maplibre-gl';
import {observe} from './readiness.js';
import {readCamera, waitForView, type FlightPolicy} from './flight.js';

type Frame = {progress: number; image: Blob};
export interface Recording {
  frames: Frame[];
  duration: number;
  width: number;
  height: number;
}
const fps = 30;
const byteLimit = 64 * 1024 * 1024;

// MapLibre's default camera easing is CSS ease. Use the browser's own evaluator.
function easingFunction(map: LibreMap, flight: FlyToOptions) {
  if (flight.easing) return flight.easing;
  const effect = new KeyframeEffect(null, [], {duration:1000, easing:'ease', fill:'both'});
  const timeline = new Animation(effect, map.getContainer().ownerDocument.timeline);
  return (t: number) => {
    timeline.currentTime = 1000*t;
    return effect.getComputedTiming().progress ?? t;
  };
}

async function nativeDuration(map: LibreMap, flight: FlyToOptions, signal: AbortSignal, deadline: number) {
  if (flight.duration !== undefined) return flight.duration;
  // Let MapLibre resolve speed, curve and screenSpeed for the current projection and viewport.
  const start = performance.now();
  let moved = false;
  await observe(signal, deadline, done => {
    const move = () => { if (performance.now()-start > 4) moved = true; };
    map.on('move', move); map.on('moveend', done);
    return () => { map.off('move', move); map.off('moveend', done); };
  }, () => map.flyTo({...flight}));
  return moved ? performance.now()-start : 0;
}

async function capture(map: LibreMap, signal: AbortSignal, deadline: number, policy: FlightPolicy,
  copy: HTMLCanvasElement, context: CanvasRenderingContext2D, view: 'route'|'origin'|'destination') {
  // Read inside the completed render/idle callback, while the WebGL framebuffer is still valid.
  // PNG encoding then runs against the separate 2D backing store.
  await observe(signal, deadline, (done, fail) => {
    const check = () => {
      try {
        if (!map.loaded() || !map.areTilesLoaded() || (policy.acceptFrame && !policy.acceptFrame(map,view))) return;
        context.drawImage(map.getCanvas(), 0, 0, copy.width, copy.height);
        done();
      } catch (error) { fail(error); }
    };
    map.on(policy.readiness, check);
    return () => { map.off(policy.readiness, check); };
  }, () => map.triggerRepaint());
  let blob: Blob | null = null;
  await observe(signal,deadline,(done,fail)=>{
    copy.toBlob(result=>{
      blob=result;
      if (result) done(); else fail(new Error('The browser could not capture the flight frame.'));
    },'image/png');
    return ()=>{};
  },()=>{});
  return blob! as Blob;
}

export async function recordFlight(map: LibreMap, flight: FlyToOptions, origin: ReturnType<typeof readCamera>,
  signal: AbortSignal, deadline: number, policy: FlightPolicy, progress: (ready: number,total: number)=>void): Promise<Recording | undefined> {
  const reduced = map.getContainer().ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (flight.animate===false || flight.duration===0 || (reduced && !flight.essential)) return;
  map.jumpTo({...origin});
  const duration = await nativeDuration(map,flight,signal,deadline);
  signal.throwIfAborted();
  if (!Number.isFinite(duration) || duration<0) throw new RangeError('Invalid flight duration');
  if (duration===0 || (flight.maxDuration && duration>flight.maxDuration)) return;
  const count = Math.min(240,Math.max(3,Math.ceil(duration/1000*fps)));
  const canvas = map.getCanvas();
  const copy = canvas.ownerDocument.createElement('canvas');
  const scale = Math.min(1,Math.sqrt(2_000_000/(canvas.width*canvas.height)));
  copy.width=Math.max(1,Math.round(canvas.width*scale));
  copy.height=Math.max(1,Math.round(canvas.height*scale));
  const context=copy.getContext('2d');
  if (!context) throw new Error('A 2D canvas is required for covered playback.');
  context.globalCompositeOperation='copy';
  const ease=easingFunction(map,flight);
  const frames: Frame[]=[];
  let bytes=0;
  try {
    // Trace the route once with the native camera. The capture pass can then move
    // directly between adjacent poses and retain their shared tiles and labels.
    map.jumpTo({...origin});
    const poses=[{camera:readCamera(map),k:0}];
    let step = 1;
    let appliedStep = 0;
    let k = 0;
    await observe(signal,deadline,(done,fail)=>{
      const moved=()=>{
        if (appliedStep!==step) return;
        try {
          poses.push({camera:readCamera(map),k});
          if (++step>count) done();
        } catch(error) {fail(error);}
      };
      map.on('move',moved);
      return ()=>{map.off('move',moved);};
    },()=>map.flyTo({...flight,duration:2_000_000_000,maxDuration:0,easing:()=>{
      appliedStep=step;
      k=step>=count ? 1 : ease(step/count);
      return k;
    }}));
    signal.throwIfAborted();
    map.stop();
    for(let i=0;i<poses.length;i++) {
      signal.throwIfAborted();
      const {camera,k}=poses[i]!;
      if (!Number.isFinite(k)) throw new RangeError('Flight easing must return a finite number');
      map.jumpTo(camera);
      const view=i===0?'origin':i===count?'destination':'route';
      const image=await capture(map,signal,deadline,policy,copy,context,view);
      bytes+=image.size;
      if(bytes>byteLimit) throw new RangeError('Prepared flight exceeded the 64 MiB image budget.');
      frames.push({progress:k,image});
      progress(i+1,count+1);
    }
    const size={width:copy.width,height:copy.height};
    map.jumpTo({...origin});
    await waitForView(map,'origin',signal,deadline,policy);
    return {frames,duration,...size};
  } finally { copy.width=copy.height=0; }
}

type Picture = {source: CanvasImageSource; close(): void};
async function decode(blob: Blob): Promise<Picture> {
  if(typeof createImageBitmap==='function'){
    const bitmap=await createImageBitmap(blob);
    return {source:bitmap,close:()=>bitmap.close()};
  }
  const image=new Image(), url=URL.createObjectURL(blob);
  try {
    image.src=url;
    await image.decode();
    return {source:image,close:()=>{image.removeAttribute('src');}};
  } finally {URL.revokeObjectURL(url);}
}

export async function playRecording(map: LibreMap, movie: Recording, flight: FlyToOptions, signal: AbortSignal,
  destination: ReturnType<typeof readCamera>, maxWaitMs: number, policy: FlightPolicy & {syncCameraDuringPlayback: boolean}, tag: object, interrupted: () => void, presented: (i:number,total:number)=>void) {
  const native=map.getCanvas(), overlay=native.ownerDocument.createElement('canvas');
  overlay.width=movie.width; overlay.height=movie.height;
  overlay.className='prepared-camera-frame';
  overlay.setAttribute('aria-hidden','true');
  overlay.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  const ctx=overlay.getContext('2d');
  if(!ctx) throw new Error('Canvas playback is unavailable');
  ctx.globalCompositeOperation='copy';
  const before=native.style.opacity;
  let closed=false;
  const queue=new Map<number,Promise<Picture>>();
  const get=(i:number)=>{
    let pending=queue.get(i);
    if(!pending){
      pending=decode(movie.frames[i]!.image).then(picture=>{
        if(closed){picture.close();throw new DOMException('Playback ended','AbortError');}
        return picture;
      });
      // Cancellation may finish playback before a queued promise is consumed.
      pending.catch(()=>{});
      queue.set(i,pending);
    }
    return pending;
  };
  let k=0;
  let watching = true;
  const stopped = () => queueMicrotask(()=>{ if(watching && !signal.aborted) interrupted(); });
  try {
    const limit=movie.frames.length;
    const window=native.ownerDocument.defaultView!;
    const interval=movie.duration/(limit-1);
    let nextAt=performance.now();
    for(let i=0;i<limit;i++){
      signal.throwIfAborted();
      const picture=await get(i);
      signal.throwIfAborted();
      if(i+1<limit) get(i+1);
      if(i+2<limit) get(i+2);
      signal.throwIfAborted();
      if(i>0){
        // Always show every prepared position. Slow decode or backgrounding cannot skip the arc.
        await observe(signal,Infinity,done=>{
          let id=0;
          const tick=(now:number)=>{if(now>=nextAt-1) done();else id=window.requestAnimationFrame(tick);};
          id=window.requestAnimationFrame(tick);
          return ()=>window.cancelAnimationFrame(id);
        },()=>{});
      }
      signal.throwIfAborted();
      k=movie.frames[i]!.progress;
      ctx.drawImage(picture.source,0,0);
      picture.close();queue.delete(i);
      if(i===0){
        native.after(overlay);
        native.style.opacity='0';
        // Keep the actual camera, markers and application movement events on the native arc.
        if (policy.syncCameraDuringPlayback) {
          map.flyTo({...flight,duration:2_000_000_000,maxDuration:0,easing:()=>k},{preparedCamera:tag});
          map.on('moveend',stopped);
        }
      }
      presented(i,limit);
      nextAt=Math.max(nextAt+interval,performance.now()+Math.min(interval,6));
    }
    signal.throwIfAborted();
    watching=false;
    map.off('moveend',stopped);
    if (policy.syncCameraDuringPlayback) map.stop();
    // Resolve the exact endpoint, including any pixel offset, before returning to live pixels.
    map.jumpTo({...destination},{preparedCamera:tag});
    await waitForView(map,'destination',signal,performance.now()+maxWaitMs,policy);
  } finally{
    watching=false;
    map.off('moveend',stopped);
    native.style.opacity=before;
    overlay.remove();
    closed=true;
    for(const pending of queue.values()) pending.then(p=>p.close(),()=>{});
    queue.clear();
  }
}
