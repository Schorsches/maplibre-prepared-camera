import type {Map as LibreMap} from 'maplibre-gl';
import {observe, TransitionTimeout} from './readiness.js';
import {readCamera} from './flight.js';
import {poseCovered, type Coverage} from './coverage.js';
import {drawnLayers, type Pose, type Probe} from './probe.js';
import {freeze} from './snapshot.js';

/**
 * How many zoom levels below the route's lowest zoom the warm-up loads. Coarser is not cheaper for vector
 * tiles: an OpenFreeMap z3 tile is about 550 KB, a z5 tile about 300 KB, so one level keeps the bytes down.
 */
const WARM_LEVELS = 1;
/** Rounds of visits: one, plus re-visits for poses whose tiles were evicted meanwhile. */
const PASSES = 3;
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
 *
 * Done means what the flight checks: once back at the start, every pose passes poseCovered against
 * live memory. Poses that lost their tiles meanwhile are visited again, within the deadline.
 */
export async function warmUp(live: LibreMap, coverage: Coverage, probe: Probe, poses: readonly Pose[], signal: AbortSignal,
  deadline: number, eventData: object = {}, onProgress: (covered: number, total: number) => void = () => {}) {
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
  let away = false;
  const back = async () => {
    live.jumpTo({...origin}, tag);
    away = false;
    // Out of time: fly anyway. The flight slows down where coverage is missing and reports forced frames.
    // The start view's tiles were on screen moments ago, so this is quick; a few seconds past the deadline at most.
    if (!signal.aborted) await settle(Math.max(deadline, performance.now() + RETURN_MS)).catch(error => { if (!(error instanceof TransitionTimeout)) throw error; });
  };
  let outOfTime = false;
  try {
    report();
    for (let pass = 0; pass < PASSES && !outOfTime; pass++) {
      if (pass > 0) {
        // Re-visit only what the flight would find uncovered now.
        const lost = poses.filter(pose => !poseCovered(pose, coverage));
        if (lost.length === 0) break;
        for (const pose of lost) settled.delete(pose);
        known.clear();
      }
      const visited = views;
      for (const pose of poses) {
        if (!poses.some(pending)) break;
        if (!pending(pose)) continue;
        // Deep poses far below the apex get their own, finer warm view so an ancestor stays within reach.
        const view = {...pose.camera, zoom: Math.max(base, pose.camera.zoom - REACH), elevation: undefined};
        const tiles = probe.tilesAt(live, view, layers), needed = staleSources(pose);
        // Below a layer's minzoom the warm view loads nothing for that source; a first flight couldn't warm it either.
        if (!tiles.some(({sourceId, ids}) => ids.length > 0 && needed.includes(sourceId))) { settled.add(pose); continue; }
        live.jumpTo(view, tag);
        away = true;
        views++;
        try { await settle(deadline); }
        catch (error) { if (error instanceof TransitionTimeout) { outOfTime = true; break; } throw error; }
        touch(tiles);
        if (pending(pose)) settled.add(pose);
        report();
      }
      if (views === visited) break;
      await back();
      report();
      if (performance.now() >= deadline) break;
    }
  } finally {
    // Also when aborted or failed: the camera is back at its start before the snapshot goes.
    try { if (away) await back(); }
    finally { snapshot.remove(); restore(); }
  }
  return {views};
}
