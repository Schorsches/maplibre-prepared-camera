import type {FlyToOptions, JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {poseArriving, poseCovered, type Coverage} from './coverage.js';
import {govern, LOOKAHEAD_MS, startGovernor} from './governor.js';
import type {Pose} from './probe.js';

/** MapLibre's default easing starts a flight at about 40 % of its average speed. A soft start eases into it instead. */
const SOFT_START_MS = 400;

export interface GatedFlight {
  firstMoveAt: number;
  lastMoveAt: number;
  /** Real time lost to slowing down for late tiles: the sum of (1 - speed) over the flight's frames. */
  heldMs: number;
  /** Frames that showed a pose without coverage. */
  forcedAdvances: number;
  /** Lowest speed reached, 0 to 1. */
  minSpeed: number;
}

/**
 * Runs MapLibre's own flyTo on the visible map with a virtual clock whose speed a governor sets: when a
 * traced pose within the lookahead is not covered yet, the flight eases down so it can stop before it,
 * and eases back up once the tile arrives. Speed never jumps, so the flight stays one smooth motion.
 * Slowing down costs time from a budget of maxHoldMs per flight; once it is spent, the flight eases back
 * to native pace and counts each frame that shows a pose without coverage in forcedAdvances.
 */
export function flyGated(live: LibreMap, flight: FlyToOptions, duration: number, poses: readonly Pose[], coverage: Coverage,
  ease: (t: number) => number, options: {maxHoldMs: number; softStart: boolean; signal: AbortSignal; eventData: object;
    onProgress: (k: number) => void; onHold: (heldMs: number, forced: boolean) => void; onTakenOver: () => void;
    /** Called once the flight has reached its end, before the final camera events fire. */
    onFinish: () => void;
    /** The map's own flyTo, which the plugin may have replaced on the instance. */
    nativeFlyTo: (options: FlyToOptions, eventData: object) => unknown;
    nativeJumpTo: (options: JumpToOptions, eventData: object) => unknown;
    /** True once the traced route no longer describes the map (its style changed): fly on at native pace. */
    ungated: () => boolean}): Promise<GatedFlight> {
  const {signal, maxHoldMs} = options;
  const covered = (pose: Pose) => poseCovered(pose, coverage);
  const firstAtOrAfter = (k: number) => { const i = poses.findIndex(p => p.k >= k - 1e-9); return i < 0 ? poses.length - 1 : i; };
  const progress = (t: number) => t >= duration ? 1 : ease(t / duration);
  /**
   * Traced-flight milliseconds from virtual time v to the start of the first segment that ends at an uncovered pose
   * within the lookahead, or Infinity: a frame inside that segment would show the uncovered pose's tiles. Only poses
   * whose tiles are on their way count: slowing down for any other loses time and still shows the gap.
   */
  const gapFrom = (v: number) => {
    if (options.ungated()) return Infinity;
    const horizon = Math.min(duration, v + LOOKAHEAD_MS);
    for (let i = firstAtOrAfter(progress(v)), end = firstAtOrAfter(progress(horizon)); i <= end; i++) {
      if (covered(poses[i]!) || !poseArriving(poses[i]!, coverage)) continue;
      const edge = i > 0 ? poses[i - 1]!.k : 0;
      if (edge <= progress(v) + 1e-9) return 0;
      // The easing is monotonic: find when the flight reaches the segment's start.
      let lo = v, hi = horizon;
      for (let n = 0; n < 20 && hi - lo > 0.5; n++) { const mid = (lo + hi) / 2; if (progress(mid) >= edge - 1e-9) hi = mid; else lo = mid; }
      return lo - v;
    }
    return Infinity;
  };
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let virtual = 0, k = 0, last = performance.now(), episode = 0, episodeForced = false;
    let pace = startGovernor(gapFrom(0), maxHoldMs);
    const out: GatedFlight = {firstMoveAt: 0, lastMoveAt: 0, heldMs: 0, forcedAdvances: 0, minSpeed: pace.speed};
    let done = false, resized = false, sinceStart = 0;
    const softStartMs = options.softStart ? Math.min(SOFT_START_MS, duration / 2) : 0;
    // A resize mid-flight shifts MapLibre's own endpoint, so the traced final pose is applied last.
    const finish = () => {
      done = true; cleanup();
      if (episode > 0) options.onHold(episode, episodeForced);
      options.onFinish();
      live.stop();
      // Only when the endpoint moved: every extra camera change is another moveend for listeners.
      const end = poses.at(-1)!.camera, now = live.getCenter();
      if (resized && (Math.abs(now.lng - end.center.lng) > 1e-9 || Math.abs(now.lat - end.center.lat) > 1e-9 || Math.abs(live.getZoom() - end.zoom) > 1e-9 ||
        Math.abs(live.getBearing() - end.bearing) > 1e-9 || Math.abs(live.getPitch() - end.pitch) > 1e-9))
        // The probe has no terrain, so its elevation is not the live map's.
        options.nativeJumpTo({...end, elevation: undefined}, options.eventData);
      resolve(out);
    };
    const aborted = () => { cleanup(); reject(signal.reason); };
    // Our segment ended without finishing: something else (input, another camera call) took the camera.
    const ended = (event: unknown) => {
      if (done || (event as {preparedCamera?: unknown}).preparedCamera !== (options.eventData as {preparedCamera?: unknown}).preparedCamera) return;
      cleanup(); options.onTakenOver(); reject(new DOMException('The camera was moved', 'AbortError'));
    };
    const moved = () => {
      const now = performance.now();
      // MapLibre fires move on every frame, also while the gate holds at the start; motion begins when k does.
      if (!out.firstMoveAt && k > 0) out.firstMoveAt = now;
      out.lastMoveAt = now;
      options.onProgress(k);
      if (virtual >= duration) finish();
    };
    const resize = () => { resized = true; };
    const cleanup = () => { signal.removeEventListener('abort', aborted); live.off('resize', resize); live.off('move', moved); live.off('moveend', ended); };
    signal.addEventListener('abort', aborted, {once: true});
    live.on('resize', resize);
    live.on('move', moved);
    live.on('moveend', ended);
    options.nativeFlyTo({...flight, duration: 2_000_000_000, maxDuration: 0, easing: () => {
      const now = performance.now(), dt = Math.min(now - last, 50);
      last = now;
      const before = pace.lostMs;
      pace = govern(pace, dt, gapFrom(virtual), maxHoldMs);
      // Smoothstep, so that speed and acceleration both start at zero.
      sinceStart += dt;
      const s = softStartMs > 0 ? Math.min(1, sinceStart / softStartMs) : 1;
      const next = Math.min(duration, virtual + pace.speed * s * s * (3 - 2 * s) * dt);
      const candidate = progress(next);
      let ok = true;
      for (let i = firstAtOrAfter(k), end = firstAtOrAfter(candidate); ok && i <= end; i++) ok = covered(poses[i]!);
      if (candidate > k && !ok) { out.forcedAdvances++; if (pace.speed < 1) episodeForced = true; }
      // A slowdown episode lasts while the flight runs below native pace; report it once it is back.
      if (pace.speed < 1) episode += pace.lostMs - before;
      else if (episode > 0) { options.onHold(episode, episodeForced); episode = 0; episodeForced = false; }
      out.heldMs = pace.lostMs; out.minSpeed = pace.minSpeed;
      virtual = next; k = candidate;
      return k;
    }}, options.eventData);
  });
}
