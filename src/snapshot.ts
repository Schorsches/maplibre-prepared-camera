import type {Map as LibreMap} from 'maplibre-gl';
import {observe} from './readiness.js';

/**
 * Freezes the current view: a 2D copy of the map canvas above the map, taken inside a completed
 * render while the WebGL drawing buffer is still valid. `interactive` lets it catch input, so the
 * map underneath can't be moved while it is hidden.
 */
export async function freeze(live: LibreMap, signal: AbortSignal, deadline: number, interactive = false) {
  const canvas = live.getCanvas(), doc = canvas.ownerDocument;
  const snapshot = doc.createElement('canvas');
  snapshot.className = 'prepared-camera-snapshot';
  snapshot.setAttribute('aria-hidden', 'true');
  snapshot.width = canvas.width; snapshot.height = canvas.height;
  snapshot.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:' + (interactive ? 'auto' : 'none');
  await observe(signal, deadline, done => {
    const copy = () => { snapshot.getContext('2d')!.drawImage(canvas, 0, 0); done(); };
    live.once('render', copy);
    return () => { live.off('render', copy); };
  }, () => live.triggerRepaint());
  live.getContainer().append(snapshot);
  return snapshot;
}
