import type {JumpToOptions, Map as LibreMap} from 'maplibre-gl';
import {poseCovered, type Coverage} from './coverage.js';
import {onGesture} from './input.js';
import {drawnLayers, idealTiles, type Pose} from './probe.js';
import {putCurtainNow, type Curtain} from './snapshot.js';

/** Jumps closer together than this belong to one stream, such as an app that follows a vehicle. */
const STREAM_MS = 250;

/**
 * The prepared map.jumpTo. MapLibre's own jump runs inside the call, so camera, getters and events change exactly
 * as without the plugin; only the old picture stays on top until the destination is drawn. It never holds the
 * user or the app back: a gesture, another camera call, a failed tile or the deadline reveals the live map.
 */
export class PreparedJump {
  readonly #map: LibreMap;
  readonly #coverage: Coverage;
  readonly #native: (camera: JumpToOptions, eventData?: object) => unknown;
  readonly #maxWaitMs: number;
  readonly #resizing: () => boolean;
  #last = -Infinity;
  #stream = 0;
  #jumping = false;
  #reveal?: () => void;
  readonly #waiting = new Set<() => void>();

  constructor(map: LibreMap, coverage: Coverage, native: (camera: JumpToOptions, eventData?: object) => unknown,
    maxWaitMs: number, resizing: () => boolean) {
    this.#map = map; this.#coverage = coverage; this.#native = native; this.#maxWaitMs = maxWaitMs; this.#resizing = resizing;
  }

  reveal() { this.#reveal?.(); }

  /** Resolves once no curtain hides the map. */
  revealed(signal: AbortSignal): Promise<void> {
    if (!this.#reveal) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const free = () => { signal.removeEventListener('abort', aborted); resolve(); };
      const aborted = () => { this.#waiting.delete(free); reject(signal.reason); };
      signal.addEventListener('abort', aborted, {once: true});
      this.#waiting.add(free);
    });
  }

  jump(camera: JumpToOptions, eventData?: object): void { this.run(() => this.#native(camera, eventData)); }

  /** Runs a native camera call that arrives at once, such as a flyTo with duration 0, with the old picture on top. */
  run(move: () => unknown): void {
    const map = this.#map, now = performance.now();
    this.#stream = now - this.#last < STREAM_MS ? this.#stream + 1 : 0;
    this.#last = now;
    // Two calls in a row still count as one jump to the last place; from the third on the app is animating.
    if (this.#stream > 1) this.reveal();
    let curtain: Curtain | undefined;
    if (!this.#reveal && this.#stream === 0 && !this.#jumping && !map.getContainer().ownerDocument.hidden && (map.areTilesLoaded() || this.#covered())) {
      try { curtain = putCurtainNow(map); } catch { /* no picture to keep: jump natively */ }
    }
    this.#jumping = true;
    try { move(); }
    catch (error) { curtain?.remove(); throw error; }
    finally { this.#jumping = false; }
    if (!curtain) return;
    // Still moving: MapLibre animates after all (its reduceMotion option overrides the system setting).
    if (map.isMoving() || this.#covered()) { curtain.remove(); return; }
    this.#wait(curtain);
  }

  #tiles() {
    const map = this.#map;
    return map.getStyle() ? idealTiles(map, map, drawnLayers(map)) : [];
  }

  /** Whether the current view is known to show no background. */
  #covered() {
    const tiles = this.#tiles();
    return tiles.length > 0 && poseCovered({tiles}, this.#coverage);
  }

  /** Raster tiles fade in over the background, so a view is only complete once the fade is over. */
  #fadeMs() {
    const map = this.#map, zoom = map.getZoom();
    let fade = 0;
    for (const layer of map.getStyle()?.layers ?? []) {
      if (layer.type !== 'raster' || layer.layout?.visibility === 'none' || zoom < (layer.minzoom ?? 0) || zoom >= (layer.maxzoom ?? 24)) continue;
      const own = layer.paint?.['raster-fade-duration'];
      fade = Math.max(fade, typeof own === 'number' ? own : 300);
    }
    return fade;
  }

  #wait(curtain: Curtain) {
    const map = this.#map;
    let fading: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      this.#reveal = undefined;
      clearTimeout(timer); clearTimeout(fading); gesture();
      map.off('render', check); map.off('movestart', moved); map.off('webglcontextlost', done); map.off('remove', done);
      curtain.remove();
      for (const resolve of [...this.#waiting]) { this.#waiting.delete(resolve); resolve(); }
    };
    // The view's own tiles count, not map.loaded(): an app that updates live data every frame never lets the whole map
    // rest. areTilesLoaded() covers tiles that failed; the live map then shows what MapLibre would show.
    let tiles: Pose['tiles'] | undefined;
    const complete = () => {
      tiles ??= this.#tiles();
      return tiles.length > 0 && tiles.every(({sourceId, ids}) => ids.every(id => this.#coverage.has(sourceId, id)));
    };
    const check = () => {
      if (fading !== undefined || !(map.areTilesLoaded() || complete())) return;
      const fade = this.#fadeMs();
      if (fade > 0) fading = setTimeout(done, fade); else done();
    };
    const moved = () => {
      // A second jump behind the same curtain, or a new size, needs other tiles, which have to load first.
      if (!this.#jumping && !this.#resizing()) return done();
      clearTimeout(fading); fading = undefined; tiles = undefined;
    };
    const timer = setTimeout(done, this.#maxWaitMs);
    const gesture = onGesture(map, done);
    map.on('render', check); map.on('movestart', moved); map.on('webglcontextlost', done); map.on('remove', done);
    this.#reveal = done;
    map.triggerRepaint();
  }
}
