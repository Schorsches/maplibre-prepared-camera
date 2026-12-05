import type {Map as LibreMap} from 'maplibre-gl';
import {observe, TransitionTimeout} from './readiness.js';
import {readCamera} from './flight.js';
import type {Coverage} from './coverage.js';
import type {Pose} from './probe.js';

/** How many zoom levels below the route's lowest zoom the warm-up loads. */
const WARM_LEVELS = 2;
/** A warm view at most this many levels above a pose still yields an ancestor MapLibre draws (its limit is 10). */
const REACH = 8;
export const WARMUP = 'warmup';

export function uncovered(coverage: Coverage, poses: readonly Pose[]) {
  return poses.some(pose => pose.tiles.some(({sourceId, minzoom, ids}) => ids.some(id => !coverage.covered(sourceId, id, minzoom))));
}

/**
 * Loads coarse tiles for the whole route into the visible map's memory, behind a frozen
 * snapshot of the current view, so every pose has an ancestor MapLibre can draw instead of
 * background. The camera is back at its starting pose before the snapshot is removed,
 * also when the warm-up is aborted.
 */
export async function warmUp(live: LibreMap, coverage: Coverage, poses: readonly Pose[], signal: AbortSignal, deadline: number) {
  if (!uncovered(coverage, poses)) return {views: 0};
  const origin = readCamera(live);
  const canvas = live.getCanvas(), doc = canvas.ownerDocument;
  const snapshot = doc.createElement('canvas');
  snapshot.className = 'prepared-camera-snapshot';
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.width = canvas.width; snapshot.height = canvas.height;
  snapshot.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none';
  // Copy inside a completed render, while the WebGL drawing buffer is still valid.
  await observe(signal, deadline, done => {
    const copy = () => { snapshot.getContext('2d')!.drawImage(canvas, 0, 0); done(); };
    live.once('render', copy);
    return () => { live.off('render', copy); };
  }, () => live.triggerRepaint());
  live.getContainer().append(snapshot);
  const settle = (end: number) => observe(signal, end, done => {
    const check = () => { if (live.areTilesLoaded()) done(); };
    live.on('render', check);
    return () => { live.off('render', check); };
  }, () => live.triggerRepaint());
  const apex = poses.reduce((a, b) => b.camera.zoom < a.camera.zoom ? b : a);
  const base = Math.max(0, apex.camera.zoom - WARM_LEVELS);
  const returnBudget = Math.max(0, deadline - performance.now());
  let views = 0;
  try {
    for (const pose of poses) {
      if (!uncovered(coverage, poses)) break;
      if (!uncovered(coverage, [pose])) continue;
      // Deep poses far below the apex get their own, finer warm view so an ancestor stays within reach.
      live.jumpTo({...pose.camera, zoom: Math.max(base, pose.camera.zoom - REACH), elevation: undefined}, {preparedCamera: WARMUP});
      views++;
      try { await settle(deadline); }
      catch (error) { if (error instanceof TransitionTimeout) break; throw error; }
    }
  } finally {
    live.jumpTo({...origin}, {preparedCamera: WARMUP});
    // Out of time: fly anyway. The gate holds where coverage is missing and reports forced frames.
    try { if (!signal.aborted) await settle(performance.now() + returnBudget).catch(error => { if (!(error instanceof TransitionTimeout)) throw error; }); }
    finally { snapshot.remove(); }
  }
  return {views};
}
