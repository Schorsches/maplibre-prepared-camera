import type {Map as LibreMap} from 'maplibre-gl';
import {observe, TransitionTimeout} from './readiness.js';
import {readCamera} from './flight.js';
import type {Coverage} from './coverage.js';
import type {Pose} from './probe.js';
import {freeze} from './snapshot.js';

/** How many zoom levels below the route's lowest zoom the warm-up loads. */
const WARM_LEVELS = 2;
/** A warm view at most this many levels above a pose still yields an ancestor MapLibre draws (its limit is 10). */
const REACH = 8;
export const WARMUP = 'warmup';
/** Event data tag of the flight's own movement events. */
export const FLIGHT = 'flight';

const MOVEMENT = /^(move|zoom|rotate|pitch|roll)(start|end)?$/;

/**
 * Warm-up moves happen behind the snapshot and end where they started, so listeners must not see them:
 * a map.once('moveend') would fire early and URL sync would flicker. MapLibre fires camera events through
 * map.fire (its camera is an evented child of the map), so the warm-up's are dropped there.
 */
function restyle(map: LibreMap) {
  // setLayerZoomRange with a layer's own range changes nothing but runs MapLibre's style update for the new zoom.
  const id = map.getLayersOrder()[0], layer = id === undefined ? undefined : map.getLayer(id);
  try { if (id !== undefined && layer) { map.setLayerZoomRange(id, layer.minzoom, layer.maxzoom); return; } } catch { /* style not loaded */ }
  map.setRenderWorldCopies(map.getRenderWorldCopies());
}

function silence(live: LibreMap) {
  const own = Object.getOwnPropertyDescriptor(live, 'fire');
  const fire = live.fire;
  Object.defineProperty(live, 'fire', {configurable: true, writable: true, value(this: LibreMap, event: unknown, ...rest: unknown[]) {
    const type = typeof event === 'string' ? event : (event as {type?: string})?.type;
    const data = (typeof event === 'string' ? rest[0] : event) as {preparedCamera?: unknown} | undefined;
    if (data?.preparedCamera === WARMUP && type && MOVEMENT.test(type)) {
      // MapLibre loads tiles for a new camera from its own move listeners, and on zoom also re-evaluates the style
      // (which sources a zoom uses). Unchanged settings run the same updates through public methods, so the warm-up
      // still loads while listeners hear nothing.
      if (type === 'zoom') restyle(this);
      else if (type === 'move' || type === 'moveend') this.setRenderWorldCopies(this.getRenderWorldCopies());
      return this;
    }
    return (fire as (...args: unknown[]) => LibreMap).call(this, event, ...rest);
  }});
  return () => { if (own) Object.defineProperty(live, 'fire', own); else delete (live as unknown as Record<string, unknown>).fire; };
}

export function uncovered(coverage: Coverage, poses: readonly Pose[]) {
  return poses.some(pose => pose.tiles.some(({sourceId, minzoom, ids}) => ids.some(id => !coverage.covered(sourceId, id, minzoom))));
}

/**
 * Loads coarse tiles for the whole route into the visible map's memory, behind a frozen
 * snapshot of the current view, so every pose has an ancestor MapLibre can draw instead of
 * background. The camera is back at its starting pose before the snapshot is removed,
 * also when the warm-up is aborted.
 */
export async function warmUp(live: LibreMap, coverage: Coverage, poses: readonly Pose[], signal: AbortSignal, deadline: number,
  eventData: object = {}) {
  const tag = {...eventData, preparedCamera: WARMUP};
  if (!uncovered(coverage, poses)) return {views: 0};
  const origin = readCamera(live);
  const snapshot = await freeze(live, signal, deadline);
  const settle = (end: number) => observe(signal, end, done => {
    const check = () => { if (live.areTilesLoaded()) done(); };
    live.on('render', check);
    return () => { live.off('render', check); };
  }, () => live.triggerRepaint());
  const apex = poses.reduce((a, b) => b.camera.zoom < a.camera.zoom ? b : a);
  const base = Math.max(0, apex.camera.zoom - WARM_LEVELS);
  const returnBudget = Math.max(0, deadline - performance.now());
  let views = 0;
  const restore = silence(live);
  try {
    for (const pose of poses) {
      if (!uncovered(coverage, poses)) break;
      if (!uncovered(coverage, [pose])) continue;
      // Deep poses far below the apex get their own, finer warm view so an ancestor stays within reach.
      live.jumpTo({...pose.camera, zoom: Math.max(base, pose.camera.zoom - REACH), elevation: undefined}, tag);
      views++;
      try { await settle(deadline); }
      catch (error) { if (error instanceof TransitionTimeout) break; throw error; }
    }
  } finally {
    live.jumpTo({...origin}, tag);
    // Out of time: fly anyway. The gate holds where coverage is missing and reports forced frames.
    try { if (!signal.aborted) await settle(performance.now() + returnBudget).catch(error => { if (!(error instanceof TransitionTimeout)) throw error; }); }
    finally { snapshot.remove(); restore(); }
  }
  return {views};
}
