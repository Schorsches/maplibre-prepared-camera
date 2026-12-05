import type {FlyToOptions, Map as LibreMap} from 'maplibre-gl';
import {observe, styleReady} from './readiness.js';
import {readCamera} from './flight.js';

/**
 * A hidden map with an empty style and the visible map's size. MapLibre itself answers
 * how a flight would run there: whether it animates and for how long.
 */
export class Probe {
  readonly map: LibreMap;
  readonly #element: HTMLDivElement;

  constructor(host: HTMLElement, live: LibreMap) {
    const element = host.ownerDocument.createElement('div');
    element.className = 'prepared-camera-probe';
    element.inert = true;
    element.setAttribute('aria-hidden', 'true');
    element.style.cssText = 'position:absolute;inset:0;visibility:hidden;pointer-events:none';
    host.append(element);
    this.#element = element;
    const MapClass = live.constructor as new (options: object) => LibreMap;
    try {
      this.map = new MapClass({container: element, style: {version: 8, sources: {}, layers: []},
        interactive: false, attributionControl: false, ...readCamera(live)});
    } catch (error) { element.remove(); throw error; }
  }

  /** Resolves with the flight duration MapLibre would use, or undefined when it would not animate. */
  async measure(live: LibreMap, flight: FlyToOptions, signal: AbortSignal, deadline: number): Promise<number | undefined> {
    await styleReady(this.map, signal, deadline);
    this.map.jumpTo(readCamera(live));
    let instant = false, inCall = false, finish = () => {};
    const samples: [number, number][] = [];
    await observe(signal, deadline, done => {
      finish = done;
      const ended = () => { if (inCall) instant = true; };
      this.map.on('moveend', ended);
      return () => { this.map.off('moveend', ended); if (this.map.isMoving()) this.map.stop(); };
    }, () => {
      inCall = true;
      this.map.flyTo({...flight, easing: (t: number) => {
        samples.push([performance.now(), t]);
        // Two later calls give the duration exactly; the first call is skewed by setup time.
        if (flight.duration !== undefined || samples.length >= 3) queueMicrotask(finish);
        return 0;
      }});
      inCall = false;
      if (instant) finish();
    });
    if (instant) return undefined;
    if (flight.duration !== undefined) return flight.duration;
    const [a, b] = [samples[0]!, samples.at(-1)!];
    const duration = (b[0] - a[0]) / (b[1] - a[1]);
    if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('Invalid flight duration');
    return duration;
  }

  remove() {
    try { this.map.remove(); } finally { this.#element.remove(); }
  }
}
