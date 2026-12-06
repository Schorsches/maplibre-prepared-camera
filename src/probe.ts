import type {FlyToOptions, JumpToOptions, Map as LibreMap, OverscaledTileID} from 'maplibre-gl';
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
        interactive: false, attributionControl: false, ...limits(live), ...readCamera(live)});
    } catch (error) { element.remove(); throw error; }
  }

  /** Resolves with the flight duration MapLibre would use, or undefined when it would not animate. */
  async measure(live: LibreMap, flight: FlyToOptions, signal: AbortSignal, deadline: number): Promise<number | undefined> {
    await styleReady(this.map, signal, deadline);
    this.#sync(live);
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
    // The first call is skewed by setup time.
    const [a, b] = [samples[1]!, samples.at(-1)!];
    const duration = (b[0] - a[0]) / (b[1] - a[1]);
    if (!Number.isFinite(duration) || duration <= 0) throw new RangeError('Invalid flight duration');
    return duration;
  }

  /**
   * Steps the probe along MapLibre's own path and records the ideal tiles of every tiled source the
   * live style draws at each pose. Map.redraw() runs MapLibre's camera frame synchronously, so the
   * whole trace takes one task instead of one animation frame per pose.
   */
  async trace(live: LibreMap, flight: FlyToOptions, duration: number, ease: (t: number) => number,
    signal: AbortSignal): Promise<Pose[]> {
    signal.throwIfAborted();
    const count = Math.max(8, Math.min(48, Math.round(duration / 100)));
    this.#sync(live);
    const layers = drawnLayers(live), poses: Pose[] = [];
    const record = (k: number) => poses.push({k, camera: readCamera(this.map), tiles: idealTiles(this.map, live, layers)});
    this.map.jumpTo(readCamera(live));
    record(0);
    let target = 0;
    this.map.flyTo({...flight, duration: 2_000_000_000, maxDuration: 0, easing: () => target});
    try {
      for (let step = 1; step <= count; step++) {
        target = step >= count ? 1 : ease(step / count);
        this.map.redraw();
        record(target);
      }
    } finally { this.map.stop(); }
    return poses;
  }

  /** The ideal tiles of the live style at an arbitrary camera, as the live map would request them there. */
  tilesAt(live: LibreMap, camera: JumpToOptions, layers: readonly DrawnLayer[]): Pose['tiles'] {
    this.#sync(live);
    const before = readCamera(this.map);
    this.map.jumpTo(camera);
    try { return idealTiles(this.map, live, layers); } finally { this.map.jumpTo(before); }
  }

  /** Clamping and projection change a flight's path and duration, so the probe follows the live map's. */
  #sync(live: LibreMap) {
    const p = this.map, l = limits(live);
    if (p.getMinZoom() !== l.minZoom) p.setMinZoom(l.minZoom);
    if (p.getMaxZoom() !== l.maxZoom) p.setMaxZoom(l.maxZoom);
    if (p.getMinPitch() !== l.minPitch) p.setMinPitch(l.minPitch);
    if (p.getMaxPitch() !== l.maxPitch) p.setMaxPitch(l.maxPitch);
    if (String(p.getMaxBounds()?.toArray()) !== String(l.maxBounds?.toArray())) p.setMaxBounds(l.maxBounds ?? null);
    if (p.getRenderWorldCopies() !== l.renderWorldCopies) p.setRenderWorldCopies(l.renderWorldCopies);
    const projection = live.getProjection();
    if (JSON.stringify(projection ?? null) !== JSON.stringify(p.getProjection() ?? null)) p.setProjection(projection ?? {type: 'mercator'});
  }

  remove() {
    try { this.map.remove(); } finally { this.#element.remove(); }
  }
}

function limits(live: LibreMap) {
  return {minZoom: live.getMinZoom(), maxZoom: live.getMaxZoom(), minPitch: live.getMinPitch(), maxPitch: live.getMaxPitch(),
    maxBounds: live.getMaxBounds(), renderWorldCopies: live.getRenderWorldCopies()};
}

export type DrawnLayer = {source: string; minzoom: number; maxzoom: number};

/** Layers that draw from a source, read once per trace (getStyle() copies the whole style). */
export function drawnLayers(live: LibreMap): DrawnLayer[] {
  const out: DrawnLayer[] = [];
  for (const layer of live.getStyle().layers) {
    if (!('source' in layer) || typeof layer.source !== 'string') continue;
    if (layer.layout && 'visibility' in layer.layout && layer.layout.visibility === 'none') continue;
    out.push({source: layer.source, minzoom: layer.minzoom ?? 0, maxzoom: layer.maxzoom ?? 24});
  }
  return out;
}

function idealTiles(probe: LibreMap, live: LibreMap, layers: readonly DrawnLayer[]): Pose['tiles'] {
  const zoom = probe.getZoom();
  const used = new Set<string>();
  for (const layer of layers) if (layer.minzoom <= zoom && layer.maxzoom > zoom) used.add(layer.source);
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
