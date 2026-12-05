import type {FlyToOptions, Map as LibreMap} from 'maplibre-gl';
import type {Coverage} from './coverage.js';
import type {Pose} from './probe.js';

export interface GatedFlight {
  firstMoveAt: number;
  lastMoveAt: number;
  heldMs: number;
  forcedAdvances: number;
}

/**
 * Runs MapLibre's own flyTo on the visible map with a virtual clock: progress advances only
 * while every traced pose up to the next one is covered, so a late tile slows the flight
 * instead of showing background. Holds share a budget of maxHoldMs per flight; once it is spent, the
 * flight advances without coverage and counts each such frame in forcedAdvances.
 */
export function flyGated(live: LibreMap, flight: FlyToOptions, duration: number, poses: readonly Pose[], coverage: Coverage,
  ease: (t: number) => number, options: {maxHoldMs: number; signal: AbortSignal; eventData: object;
    onProgress: (k: number) => void; onHold: (heldMs: number, forced: boolean) => void}): Promise<GatedFlight> {
  const {signal, maxHoldMs} = options;
  const covered = (pose: Pose) => pose.tiles.every(({sourceId, minzoom, ids}) => ids.every(id => coverage.covered(sourceId, id, minzoom)));
  const firstAtOrAfter = (k: number) => { const i = poses.findIndex(p => p.k >= k - 1e-9); return i < 0 ? poses.length - 1 : i; };
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    let virtual = 0, k = 0, last = performance.now(), holdStart = 0;
    const out: GatedFlight = {firstMoveAt: 0, lastMoveAt: 0, heldMs: 0, forcedAdvances: 0};
    const finish = () => { cleanup(); live.stop(); resolve(out); };
    const aborted = () => { cleanup(); reject(signal.reason); };
    const moved = () => {
      const now = performance.now();
      if (!out.firstMoveAt) out.firstMoveAt = now;
      out.lastMoveAt = now;
      options.onProgress(k);
      if (virtual >= duration) finish();
    };
    const cleanup = () => { signal.removeEventListener('abort', aborted); live.off('move', moved); };
    signal.addEventListener('abort', aborted, {once: true});
    live.on('move', moved);
    live.flyTo({...flight, duration: 2_000_000_000, maxDuration: 0, easing: () => {
      const now = performance.now(), dt = Math.min(now - last, 50);
      last = now;
      const next = Math.min(duration, virtual + dt);
      const candidate = next >= duration ? 1 : ease(next / duration);
      let ok = true;
      for (let i = firstAtOrAfter(k), end = firstAtOrAfter(candidate); ok && i <= end; i++) ok = covered(poses[i]!);
      const holding = holdStart ? now - holdStart : 0;
      const forced = !ok && out.heldMs + holding >= maxHoldMs;
      if (ok || forced) {
        if (holdStart) { out.heldMs += holding; holdStart = 0; options.onHold(holding, forced); }
        if (forced) out.forcedAdvances++;
        virtual = next; k = candidate;
      } else if (!holdStart) holdStart = now;
      return k;
    }}, options.eventData);
  });
}
