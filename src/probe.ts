import type {FlyToOptions, JumpToOptions, Map as LibreMap, OverscaledTileID} from 'maplibre-gl';
import {styleReady} from './readiness.js';
import {readCamera} from './flight.js';

/** Added in MapLibre 6.23. */
type SnapOffset = {getZoomSnapOffset?(): number; setZoomSnapOffset?(offset: number): unknown};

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

  /**
   * Resolves with the flight duration MapLibre would use, or undefined when it would not animate. MapLibre applies a
   * flight at once when it takes longer than maxDuration, so bisecting that option finds its own duration without
   * waiting for frames or depending on the browser's timer resolution.
   */
  async measure(live: LibreMap, flight: FlyToOptions, signal: AbortSignal, deadline: number): Promise<number | undefined> {
    await styleReady(this.map, signal, deadline);
    this.#sync(live);
    const start = readCamera(live);
    const animates = (options: FlyToOptions) => {
      let instant = false;
      this.map.jumpTo(start);
      const ended = () => { instant = true; };
      this.map.on('moveend', ended);
      try { this.#flyTo(live, {...options, easing: () => 0}); } finally { this.map.off('moveend', ended); }
      this.map.stop();
      return !instant;
    };
    if (!animates(flight)) return undefined;
    if (flight.duration !== undefined) return flight.duration;
    let low = 0, high = 1000;
    while (!animates({...flight, maxDuration: high})) {
      low = high; high *= 2;
      if (high > 1e9) throw new RangeError('Invalid flight duration');
    }
    while (high - low > 0.5) {
      const middle = (low + high) / 2;
      if (animates({...flight, maxDuration: middle})) high = middle; else low = middle;
    }
    return high;
  }

  /**
   * Steps the probe along MapLibre's own path and records the ideal tiles of every tiled source the live style draws
   * at each eased progress in ks. Map.redraw() runs MapLibre's camera frame synchronously, so the whole trace takes
   * one task instead of one animation frame per pose.
   */
  trace(live: LibreMap, flight: FlyToOptions, ks: readonly number[]): Pose[] {
    this.#sync(live);
    const layers = drawnLayers(live), poses: Pose[] = [];
    this.map.jumpTo(readCamera(live));
    let target = 0;
    this.#flyTo(live, {...flight, duration: 2_000_000_000, maxDuration: 0, easing: () => target});
    try {
      for (const k of ks) {
        target = k;
        this.map.redraw();
        poses.push({k, camera: readCamera(this.map), tiles: idealTiles(this.map, live, layers)});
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

  /** zoomSnap rounds a flight's target. Off again at once: it would also round the cameras the probe jumps to. */
  #flyTo(live: LibreMap, flight: FlyToOptions) {
    const p = this.map;
    p.setZoomSnap(live.getZoomSnap());
    (p as SnapOffset).setZoomSnapOffset?.((live as SnapOffset).getZoomSnapOffset?.() ?? 0);
    try { p.flyTo(flight); } finally { p.setZoomSnap(0); }
  }

  /** Clamping, field of view and projection change a flight's path, duration or tiles, so the probe follows the live map's. */
  #sync(live: LibreMap) {
    const p = this.map, l = limits(live);
    if (p.getMinZoom() !== l.minZoom) p.setMinZoom(l.minZoom);
    if (p.getMaxZoom() !== l.maxZoom) p.setMaxZoom(l.maxZoom);
    if (p.getMinPitch() !== l.minPitch) p.setMinPitch(l.minPitch);
    if (p.getMaxPitch() !== l.maxPitch) p.setMaxPitch(l.maxPitch);
    if (String(p.getMaxBounds()?.toArray()) !== String(l.maxBounds?.toArray())) p.setMaxBounds(l.maxBounds ?? null);
    if (p.getRenderWorldCopies() !== l.renderWorldCopies) p.setRenderWorldCopies(l.renderWorldCopies);
    if (p.getVerticalFieldOfView() !== live.getVerticalFieldOfView()) p.setVerticalFieldOfView(live.getVerticalFieldOfView());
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

export function idealTiles(probe: LibreMap, live: LibreMap, layers: readonly DrawnLayer[]): Pose['tiles'] {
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
