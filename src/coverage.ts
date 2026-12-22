import type {Map as LibreMap, OverscaledTileID} from 'maplibre-gl';

type TileLike = {hasData(): boolean; tileID?: OverscaledTileID};
type UnloadingSource = {unloadTile?: (tile: TileLike) => unknown};
type TileEvent = {sourceId?: string; tile?: TileLike; coord?: OverscaledTileID};

/** MapLibre draws a missing tile from an in-memory ancestor up to this many levels coarser. */
const MAX_UNDERZOOMING = 10;

/** Whether every ideal tile of a traced pose is covered: the one test both the warm-up and the flight use. */
export function poseCovered(pose: {tiles: readonly {sourceId: string; minzoom: number; ids: readonly OverscaledTileID[]}[]}, coverage: Coverage) {
  return pose.tiles.every(({sourceId, minzoom, ids}) => ids.every(id => coverage.covered(sourceId, id, minzoom)));
}

/**
 * Whether waiting can cover the pose: every tile it misses, or an ancestor, is on its way. A tile that MapLibre evicted
 * or never asked for is not requested before the camera gets there, so no amount of waiting brings it.
 */
export function poseArriving(pose: Parameters<typeof poseCovered>[0], coverage: Coverage) {
  return pose.tiles.every(({sourceId, minzoom, ids}) => ids.every(id => coverage.covered(sourceId, id, minzoom) || coverage.loading(sourceId, id, minzoom)));
}

/**
 * Knows which tiles the map holds in memory, from MapLibre's own tile events. A tile counts
 * as covered when it, or an ancestor MapLibre would draw in its place, has data.
 */
export class Coverage {
  readonly #tiles = new Map<string, Map<string, TileLike>>();
  readonly #watched = new WeakSet<object>();
  readonly #release: () => void;
  #released = false;

  constructor(map: LibreMap) {
    const note = (event: unknown) => {
      const {sourceId, tile, coord} = event as TileEvent;
      if (!sourceId || !tile || !coord) return;
      let tiles = this.#tiles.get(sourceId);
      if (!tiles) this.#tiles.set(sourceId, tiles = new Map());
      tiles.set(coord.key, tile);
      this.#watchEviction(map, sourceId);
    };
    map.on('dataloading', note);
    map.on('data', note);
    // A new style brings new sources, also under old names: nothing noted before still counts.
    const reset = () => this.#tiles.clear();
    map.on('style.load', reset);
    this.#release = () => { map.off('dataloading', note); map.off('data', note); map.off('style.load', reset); };
  }

  /** Whether this very tile, not just an ancestor, holds data. */
  has(sourceId: string, id: OverscaledTileID): boolean { return this.#tiles.get(sourceId)?.get(id.key)?.hasData() ?? false; }

  /** Whether this tile or an ancestor MapLibre would draw in its place has been requested and has no data yet. */
  loading(sourceId: string, id: OverscaledTileID, minzoom: number): boolean {
    const tiles = this.#tiles.get(sourceId);
    if (!tiles) return false;
    for (let z = id.overscaledZ; z >= Math.max(id.overscaledZ - MAX_UNDERZOOMING, minzoom); z--) {
      const tile = tiles.get(z === id.overscaledZ ? id.key : id.scaledTo(z).key);
      if (tile && !tile.hasData()) return true;
    }
    return false;
  }

  covered(sourceId: string, id: OverscaledTileID, minzoom: number): boolean {
    return this.coveredBy(sourceId, id, minzoom);
  }

  /** As covered(), counting only tiles whose key passes accept. */
  coveredBy(sourceId: string, id: OverscaledTileID, minzoom: number, accept: (key: string) => boolean = () => true): boolean {
    const tiles = this.#tiles.get(sourceId);
    if (!tiles) return false;
    if (tiles.get(id.key)?.hasData() && accept(id.key)) return true;
    for (let z = id.overscaledZ - 1; z >= Math.max(id.overscaledZ - MAX_UNDERZOOMING, minzoom); z--) {
      const key = id.scaledTo(z).key;
      if (tiles.get(key)?.hasData() && accept(key)) return true;
    }
    return false;
  }

  /**
   * MapLibre evicts tiles without an event, and an evicted raster tile still reports hasData(). Every
   * eviction goes through the source's unloadTile (part of the public Source interface), so forget the
   * tile there. This also keeps the registry from growing for the life of the map.
   */
  #watchEviction(map: LibreMap, sourceId: string) {
    const source = map.getSource(sourceId) as unknown as UnloadingSource | undefined;
    if (!source || this.#watched.has(source)) return;
    this.#watched.add(source);
    const unload = source.unloadTile;
    source.unloadTile = (tile: TileLike) => {
      const key = tile.tileID?.key, tiles = this.#tiles.get(sourceId);
      if (!this.#released && key !== undefined && tiles?.get(key) === tile) tiles.delete(key);
      return unload?.call(source, tile);
    };
  }

  release() { this.#released = true; this.#release(); this.#tiles.clear(); }
}
