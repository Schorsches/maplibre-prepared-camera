import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {rendered} from './readiness.js';

/** acceptFrame runs only for a Jump destination since 0.3.0 (Fly no longer records route frames). */
export type View = 'destination';
export type AcceptFrame = (map: LibreMap, view: View) => boolean;
export interface FlightPolicy {
  acceptFrame?: AcceptFrame;
  readiness: 'idle' | 'render';
}

export function readCamera(map: LibreMap) {
  return {center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(),
    pitch: map.getPitch(), roll: map.getRoll(), padding: map.getPadding(), elevation: map.getCenterElevation()};
}

// Applications often reuse and edit the camera object for the next search result.
export function copyCamera<T extends JumpToOptions | FlyToOptions>(camera: T): T {
  const copy = {...camera};
  const {center, padding} = camera;
  if (center) {
    if (Array.isArray(center)) copy.center = [center[0], center[1]];
    else copy.center = {lng: 'lng' in center ? center.lng : center.lon, lat: center.lat};
  }
  if (typeof padding === 'object') copy.padding = {...padding};
  if ('offset' in copy && copy.offset) {
    const p = copy.offset;
    copy.offset = Array.isArray(p) ? [p[0], p[1]] : [p.x, p.y];
  }
  return copy;
}

export function waitForView(map: LibreMap, view: View, signal: AbortSignal, end: number, policy: Pick<FlightPolicy, 'readiness' | 'acceptFrame'>) {
  const accept = policy.acceptFrame;
  return rendered(map, signal, end, policy.readiness, accept && (() => accept(map, view)));
}


// MapLibre's default camera easing is CSS ease. Use the browser's own evaluator.
export function easingFunction(map: LibreMap, flight: FlyToOptions) {
  if (flight.easing) return flight.easing;
  const effect = new KeyframeEffect(null, [], {duration:1000, easing:'ease', fill:'both'});
  const timeline = new Animation(effect, map.getContainer().ownerDocument.timeline);
  return (t: number) => {
    timeline.currentTime = 1000*t;
    return effect.getComputedTiming().progress ?? t;
  };
}

