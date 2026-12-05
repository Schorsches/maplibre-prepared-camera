import type {FlyToOptions, Map as LibreMap, OverscaledTileID} from 'maplibre-gl';
import {observe, styleReady} from './readiness.js';
import {readCamera} from './flight.js';

/** A traced pose: eased progress, camera, and the ideal tiles of each tiled source in use there. */
export type Pose = {k: number; camera: ReturnType<typeof readCamera>; tiles: {sourceId: string; minzoom: number; ids: OverscaledTileID[]}[]};

type TiledSource = {type: string; tiles?: string[]; tileID?: unknown; tileSize: number; minzoom: number; maxzoom: number;
  roundZoom?: boolean; reparseOverscaled?: boolean; calculateTileZoom?: unknown};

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

  /**
   * Steps the probe along MapLibre's own path, one pose per frame, and records the ideal tiles
   * of every tiled source the live style draws at that pose.
   */
  async trace(live: LibreMap, flight: FlyToOptions, duration: number, ease: (t: number) => number,
    signal: AbortSignal, deadline: number): Promise<Pose[]> {
    const count = Math.max(8, Math.min(48, Math.round(duration / 100)));
    const poses: Pose[] = [];
    const record = (k: number) => poses.push({k, camera: readCamera(this.map), tiles: idealTiles(this.map, live)});
    this.map.jumpTo(readCamera(live));
    record(0);
    let step = 0, applied = 0;
    await observe(signal, deadline, (done, fail) => {
      const moved = () => {
        if (applied !== step + 1) return;
        try {
          step++;
          record(step >= count ? 1 : ease(step / count));
          if (step >= count) done();
        } catch (error) { fail(error); }
      };
      this.map.on('move', moved);
      return () => { this.map.off('move', moved); if (this.map.isMoving()) this.map.stop(); };
    }, () => this.map.flyTo({...flight, duration: 2_000_000_000, maxDuration: 0, easing: () => {
      applied = step + 1;
      return applied >= count ? 1 : ease(applied / count);
    }}));
    return poses;
  }

  remove() {
    try { this.map.remove(); } finally { this.#element.remove(); }
  }
}

function idealTiles(probe: LibreMap, live: LibreMap): Pose['tiles'] {
  const zoom = probe.getZoom();
  const style = live.getStyle();
  const used = new Set<string>();
  for (const layer of style.layers) {
    if (!('source' in layer) || typeof layer.source !== 'string') continue;
    if (layer.layout && 'visibility' in layer.layout && layer.layout.visibility === 'none') continue;
    if ((layer.minzoom ?? 0) > zoom || (layer.maxzoom ?? 24) <= zoom) continue;
    used.add(layer.source);
  }
  const tiles: Pose['tiles'] = [];
  for (const sourceId of used) {
    const source = live.getSource(sourceId) as unknown as TiledSource | undefined;
    if (!source || !source.tiles || source.tileID || source.type === 'raster-dem') continue;
    const ids = probe.coveringTiles({tileSize: source.tileSize, minzoom: source.minzoom, maxzoom: source.maxzoom,
      roundZoom: source.roundZoom, reparseOverscaled: source.reparseOverscaled,
      calculateTileZoom: source.calculateTileZoom} as Parameters<LibreMap['coveringTiles']>[0]);
    tiles.push({sourceId, minzoom: source.minzoom, ids});
  }
  return tiles;
}
