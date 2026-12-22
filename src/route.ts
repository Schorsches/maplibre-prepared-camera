import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {readCamera} from './flight.js';
import {drawnLayers, idealTiles, type Pose, type Probe} from './probe.js';
import {silence, WARMUP} from './warmup.js';

/** Enough poses for any real route; a flight around the world held at street level stays bounded. */
const MAX_POSES = 400;
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * Math.PI / 360)) / (2 * Math.PI);

/** Evenly spaced in time, about every 100 ms of the flight. */
export function samples(duration: number, ease: (t: number) => number): number[] {
  const count = Math.max(8, Math.min(48, Math.round(duration / 100)));
  return Array.from({length: count + 1}, (_, i) => i === 0 ? 0 : i === count ? 1 : ease(i / count));
}

/** How far the view travels between two poses, in pixels at the finer of their zooms. */
function travel(a: Pose, b: Pose): number {
  const turn = Math.abs(a.camera.center.lng - b.camera.center.lng) % 360, x = Math.min(turn, 360 - turn) / 360;
  const y = mercatorY(a.camera.center.lat) - mercatorY(b.camera.center.lat);
  return Math.hypot(x, y) * 512 * 2 ** Math.max(a.camera.zoom, b.camera.zoom);
}

/**
 * An app can correct every camera through transformConstrain or transformCameraUpdate, and MapLibre has no getter for
 * either. So ask the live map: put its camera on every traced pose, read back where it really ends up and take that as
 * the pose. It all happens in one task and ends at the start, so nothing is drawn, loaded or announced.
 */
function conform(live: LibreMap, poses: readonly Pose[], eventData: object, jumpTo: (camera: JumpToOptions, eventData: object) => unknown) {
  const origin = readCamera(live), layers = drawnLayers(live), tag = {...eventData, preparedCamera: WARMUP};
  const restore = silence(live, false);
  try {
    for (const pose of poses) {
      const {center, zoom, bearing, pitch, roll} = pose.camera;
      jumpTo({...pose.camera, elevation: undefined}, tag);
      const real = readCamera(live);
      // The same place may come back in another world copy, and the same bearing as 180 or -180.
      const world = (center.lng - real.center.lng) / 360, turn = (bearing - real.bearing) / 360;
      if (near(world, Math.round(world)) && near(center.lat, real.center.lat) && near(zoom, real.zoom) && near(turn, Math.round(turn)) &&
        near(pitch, real.pitch) && near(roll, real.roll)) continue;
      pose.camera = real;
      pose.tiles = idealTiles(live, live, layers);
    }
  } finally {
    try { jumpTo({...origin}, tag); } finally { restore(); }
  }
}

/**
 * The route the visible map will really take. A map that may not zoom out (minZoom, transformConstrain) pans fast
 * at a high zoom, so evenly timed poses can lie several screens apart, with tiles between them nobody asked for.
 * Poses are added until neighbours overlap by half a screen.
 */
export function finishRoute(live: LibreMap, probe: Probe, flight: FlyToOptions, traced: readonly Pose[], eventData: object,
  jumpTo: (camera: JumpToOptions, eventData: object) => unknown): Pose[] {
  const canvas = live.getCanvas(), reach = Math.max(64, Math.min(canvas.clientWidth, canvas.clientHeight) / 2);
  let poses = [...traced], added: readonly Pose[] = poses;
  while (added.length > 0) {
    conform(live, added, eventData, jumpTo);
    // Per pose, where to look between it and the one before.
    const between = poses.map((b, i) => {
      const a = poses[i - 1];
      if (!a || Math.abs(b.k - a.k) < 1e-4) return [];
      const parts = Math.min(8, Math.ceil(travel(a, b) / reach));
      return Array.from({length: Math.max(0, parts - 1)}, (_, n) => a.k + (b.k - a.k) * (n + 1) / parts);
    });
    const ks = between.flat();
    if (poses.length + ks.length > MAX_POSES) break;
    const more = ks.length > 0 ? probe.trace(live, flight, ks) : [];
    let next = 0;
    poses = poses.flatMap((pose, i) => [...more.slice(next, next += between[i]!.length), pose]);
    added = more;
  }
  return poses;
}
