import type {Map as LibreMap, OverscaledTileID} from 'maplibre-gl';

type TileLike = {hasData(): boolean};
type TileEvent = {sourceId?: string; tile?: TileLike; coord?: OverscaledTileID};

/** MapLibre draws a missing tile from an in-memory ancestor up to this many levels coarser. */
const MAX_UNDERZOOMING = 10;

/**
 * Knows which tiles the map holds in memory, from MapLibre's own tile events. A tile counts
 * as covered when it, or an ancestor MapLibre would draw in its place, has data.
 */
export class Coverage {
  readonly #tiles = new Map<string, Map<string, TileLike>>();
  readonly #release: () => void;

  constructor(map: LibreMap) {
    const note = (event: unknown) => {
      const {sourceId, tile, coord} = event as TileEvent;
      if (!sourceId || !tile || !coord) return;
      let tiles = this.#tiles.get(sourceId);
      if (!tiles) this.#tiles.set(sourceId, tiles = new Map());
      tiles.set(coord.key, tile);
    };
    map.on('dataloading', note);
    map.on('data', note);
    this.#release = () => { map.off('dataloading', note); map.off('data', note); };
  }

  covered(sourceId: string, id: OverscaledTileID, minzoom: number): boolean {
    const tiles = this.#tiles.get(sourceId);
    if (!tiles) return false;
    if (tiles.get(id.key)?.hasData()) return true;
    for (let z = id.overscaledZ - 1; z >= Math.max(id.overscaledZ - MAX_UNDERZOOMING, minzoom); z--)
      if (tiles.get(id.scaledTo(z).key)?.hasData()) return true;
    return false;
  }

  release() { this.#release(); this.#tiles.clear(); }
}
