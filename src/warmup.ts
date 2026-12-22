import type {JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {observe, TransitionTimeout} from './readiness.js';
import {readCamera} from './flight.js';
import {poseCovered, type Coverage} from './coverage.js';
import {drawnLayers, idealTiles, type Pose, type Probe} from './probe.js';
import {freeze} from './snapshot.js';

/**
 * How many zoom levels below the route's lowest zoom the warm-up loads. Coarser is not cheaper for vector
 * tiles: an OpenFreeMap z3 tile is about 550 KB, a z5 tile about 300 KB, so one level keeps the bytes down.
 */
const WARM_LEVELS = 1;
/** Time the return to the start may take past the deadline, so the reveal never shows holes. */
const RETURN_MS = 3000;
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

export function silence(live: LibreMap, load = true) {
  const own = Object.getOwnPropertyDescriptor(live, 'fire');
  const fire = live.fire;
  Object.defineProperty(live, 'fire', {configurable: true, writable: true, value(this: LibreMap, event: unknown, ...rest: unknown[]) {
    const type = typeof event === 'string' ? event : (event as {type?: string})?.type;
    const data = (typeof event === 'string' ? rest[0] : event) as {preparedCamera?: unknown} | undefined;
    if (data?.preparedCamera === WARMUP && type && MOVEMENT.test(type)) {
      // MapLibre loads tiles for a new camera from its own move listeners, and on zoom also re-evaluates the style
      // (which sources a zoom uses). Unchanged settings run the same updates through public methods, so the warm-up
      // still loads while listeners hear nothing.
      if (!load) return this;
      if (type === 'zoom') restyle(this);
      else if (type === 'move' || type === 'moveend') this.setRenderWorldCopies(this.getRenderWorldCopies());
      return this;
    }
    return (fire as (...args: unknown[]) => LibreMap).call(this, event, ...rest);
  }});
  return () => { if (own) Object.defineProperty(live, 'fire', own); else delete (live as unknown as Record<string, unknown>).fire; };
}

/**
 * minZoom would clamp the warm views to the route's own zoom, whose many tiles don't fit MapLibre's cache.
 * The camera is above the lifted limit again before it returns, so no camera is ever corrected by it.
 */
function liftMinZoom(live: LibreMap, zoom: number) {
  const own = live.getMinZoom();
  if (own <= zoom) return () => {};
  live.setMinZoom(zoom);
  const lifted = live.getMinZoom();
  // An app that set its own limit in the meantime keeps that.
  return () => { if (live.getMinZoom() === lifted) live.setMinZoom(own); };
}

/** Public methods an app or a control moves the camera with. */
const MOVES = ['jumpTo', 'easeTo', 'flyTo', 'fitBounds', 'fitScreenCoordinates', 'panBy', 'panTo', 'zoomTo', 'zoomIn', 'zoomOut',
  'rotateTo', 'resetNorth', 'resetNorthPitch', 'snapToNorth', 'setCenter', 'setZoom', 'setBearing', 'setPitch', 'setRoll', 'setPadding'];

/**
 * During the warm-up the hidden camera is somewhere along the route. A camera call from the app must start from
 * the view the user sees, so it first ends the warm-up and puts the camera back.
 */
function guard(live: LibreMap, takeOver: () => void) {
  const target = live as unknown as Record<string, unknown>;
  const saved: [string, unknown, PropertyDescriptor | undefined][] = [];
  const release = () => {
    for (const [name, guarded, own] of saved.splice(0)) {
      // uninstall() may have restored the map's own method in the meantime: leave that one alone.
      if (Object.getOwnPropertyDescriptor(live, name)?.value !== guarded) continue;
      if (own) Object.defineProperty(live, name, own); else delete target[name];
    }
  };
  for (const name of MOVES) {
    if (typeof target[name] !== 'function') continue;
    const guarded = (...args: unknown[]) => {
      release();
      takeOver();
      return (target[name] as (...a: unknown[]) => unknown).apply(live, args);
    };
    saved.push([name, guarded, Object.getOwnPropertyDescriptor(live, name)]);
    Object.defineProperty(live, name, {configurable: true, writable: true, value: guarded});
  }
  return release;
}

/**
 * Loads coarse tiles for the whole route into the visible map's memory, behind a frozen
 * snapshot of the current view, so every pose has an ancestor MapLibre can draw instead of
 * background. The camera is back at its starting pose before the snapshot is removed,
 * also when the warm-up is aborted.
 *
 * Coverage that rests on tiles outside the start view is stale: those tiles sit in MapLibre's
 * out-of-view cache, an LRU in which only adding a tile counts as use, so the flight's own new
 * tiles can evict them before the camera gets there (and nothing would request them again).
 * Visiting their warm view re-adds them at the fresh end of the cache, as on a first flight.
 */
export async function warmUp(live: LibreMap, coverage: Coverage, probe: Probe, poses: readonly Pose[], signal: AbortSignal,
  deadline: number, options: {eventData: object; nativeJumpTo: (camera: JumpToOptions, eventData: object) => unknown;
    /** An app camera call ended the warm-up; the camera is back at the start before the call runs. */
    onTakenOver: () => void; onProgress: (covered: number, total: number) => void}) {
  const {eventData, nativeJumpTo, onProgress} = options;
  const tag = {...eventData, preparedCamera: WARMUP};
  // Tile keys per source that are on screen or were just re-added to the cache.
  const fresh = new Map<string, Set<string>>();
  // Per pose, the sources whose coverage is missing or stale; recomputed after each touch.
  const known = new Map<Pose, string[]>();
  // Poses whose warm view cannot refresh them (it draws none of their stale sources): no point in another visit.
  const settled = new Set<Pose>();
  const touch = (tiles: Pose['tiles']) => {
    for (const {sourceId, ids} of tiles) {
      let keys = fresh.get(sourceId);
      if (!keys) fresh.set(sourceId, keys = new Set());
      for (const id of ids) keys.add(id.key);
    }
    known.clear();
  };
  const staleSources = (pose: Pose) => {
    let sources = known.get(pose);
    if (!sources) {
      sources = pose.tiles.filter(({sourceId, minzoom, ids}) => {
        const keys = fresh.get(sourceId);
        return ids.some(id => !coverage.coveredBy(sourceId, id, minzoom, key => keys?.has(key) ?? false));
      }).map(({sourceId}) => sourceId);
      known.set(pose, sources);
    }
    return sources;
  };
  const pending = (pose: Pose) => !settled.has(pose) && staleSources(pose).length > 0;
  // The start view's tiles are on screen, so MapLibre keeps them.
  touch(poses[0]!.tiles);
  if (!poses.some(pending)) return {views: 0};
  const origin = readCamera(live);
  const snapshot = await freeze(live, signal, deadline);
  const settle = (end: number) => observe(signal, end, done => {
    const check = () => { if (live.areTilesLoaded()) done(); };
    live.on('render', check);
    return () => { live.off('render', check); };
  }, () => live.triggerRepaint());
  const apex = poses.reduce((a, b) => b.camera.zoom < a.camera.zoom ? b : a);
  const base = Math.max(0, apex.camera.zoom - WARM_LEVELS);
  let views = 0;
  const layers = drawnLayers(live);
  const restore = silence(live);
  // Done: nothing left to load for the pose, by the warm-up's own test (stale cached coverage is not done yet).
  const report = () => onProgress(poses.filter(pose => settled.has(pose) || (!pending(pose) && poseCovered(pose, coverage))).length, poses.length);
  const lower = liftMinZoom(live, base);
  let away = false;
  const release = guard(live, () => {
    if (away) { away = false; nativeJumpTo({...origin}, tag); }
    lower();
    options.onTakenOver();
  });
  const back = async () => {
    away = false;
    nativeJumpTo({...origin}, tag);
    lower();
    // Out of time: fly anyway. The flight slows down where coverage is missing and reports forced frames.
    // The start view's tiles were on screen moments ago, so this is quick; a few seconds past the deadline at most.
    if (!signal.aborted) await settle(Math.max(deadline, performance.now() + RETURN_MS)).catch(error => { if (!(error instanceof TransitionTimeout)) throw error; });
  };
  try {
    report();
    for (const pose of poses) {
      if (!poses.some(pending)) break;
      if (!pending(pose)) continue;
      // Deep poses far below the apex get their own, finer warm view so an ancestor stays within reach.
      const view = {...pose.camera, zoom: Math.max(base, pose.camera.zoom - REACH), elevation: undefined};
      const tiles = probe.tilesAt(live, view, layers), needed = staleSources(pose);
      // Below a layer's minzoom the warm view loads nothing for that source; a first flight couldn't warm it either.
      if (!tiles.some(({sourceId, ids}) => ids.length > 0 && needed.includes(sourceId))) { settled.add(pose); continue; }
      away = true;
      nativeJumpTo(view, tag);
      views++;
      try { await settle(deadline); }
      catch (error) { if (error instanceof TransitionTimeout) break; throw error; }
      // What the map really shows there: an app may correct cameras (transformConstrain).
      touch(idealTiles(live, live, layers));
      if (pending(pose)) settled.add(pose);
      report();
    }
  } finally {
    // Also when aborted or failed: the camera is back at its start before the snapshot goes.
    try { if (away) { await back(); report(); } }
    finally { lower(); release(); snapshot.remove(); restore(); }
  }
  return {views};
}
