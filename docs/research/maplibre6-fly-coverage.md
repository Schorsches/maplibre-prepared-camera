# MapLibre GL JS 6: facts for a gated native flyTo with prefetch

Source: the installed `maplibre-gl@6.21.0` build, `node_modules/maplibre-gl/dist/maplibre-gl-dev.mjs` (cited as `dev:<line>`) and `maplibre-gl.d.ts` (cited as `dts:<line>`). Versions 6.0.0 and 6.15.0 weren't re-read; see the last section.

## 1. `Map.coveringTiles(options)`

- It's public and documented in `dts:13596-13609`. It calls the same `coveringTiles(projectedCamera, worldCoordinateHelper, options)` as the tile manager (`dev:59965-59967`), using the map's current camera and viewport.
- The tile manager adds more options when it calls the function (`dev:42919-42928`): `minzoom`, `maxzoom` (with `_zoomLevelsToOverscale` for vector), `roundZoom` (raster true, vector false), `reparseOverscaled`, `terrain`, `calculateTileZoom` and `maxContentElevation`. A caller gets identical results by passing the source's own `tileSize`, `minzoom`, `maxzoom`, `roundZoom`, `reparseOverscaled` and `calculateTileZoom`. The typed options (`dts:8153-8170`) list only the first four, but the function reads the rest at runtime.
- Sources with a single `tileID` (image, video, canvas) and the terrain source use other paths (`dev:42917`, `dev:42929`). A gate should skip them.
- Results depend on viewport size, so a probe map has to match the live map's container size.

## 2. Tile lifecycle seen from public events

- `dataloading` with `{tile, coord}` fires when a tile is first added (`dev:43025-43045`).
- `data` with `{tile, coord}` fires when a tile finishes loading (`dev:42760-42763`), and on a 404 when the tile is in view (`dev:42677-42681`).
- `dataabort` fires when a loading tile is dropped (`dev:42691-42694`).
- Eviction has no event, but it unloads the `Tile` object. `tile.hasData()` reads `state` as `loaded`, `reloading` or `expired` (`dev:41163-41165`), so holding the `Tile` reference from the `data` event and reading `hasData()` stays correct after eviction.
- Errors other than 404 fire `error` with `{tile}`. A vector 404 becomes an empty, loaded tile (`dev:33617`). `areTilesLoaded()` counts `errored` tiles as loaded (`dev:43249-43252`).

## 3. Placeholders, and what "no holes" means

- For each ideal tile without data, MapLibre first retains loaded descendants down to `maxOverzooming = 3` levels (`dev:42801-42825`). It then walks up to `maxUnderzooming = 10` levels of ancestors, down to the source's `minzoom` (`dev:43002-43016`).
- An ancestor counts only if it is in view, was requested, or is in the out-of-view cache (`dev:43010`). Tiles whose bytes sit only in a network or protocol cache are not used as placeholders.
- **Version note (checked later in the minified builds):** the out-of-view-cache clause (`|| this._outOfViewCache.has(a)`) is new in 6.21.0. In 6.0.0 to 6.20.0 a cached ancestor is pulled in only when the ideal tile has already finished loading, so tiles warmed into the cache don't serve as placeholders there. A 6.15.0 run of the gated flight showed holes in 56 of 113 frames.
- **No-holes condition for a pose** (conservative, ignoring descendants): for every ideal tile `t` of every tiled source, `t` or one of its ancestors (`t.scaledTo(z)` for `z` from `t.overscaledZ-1` down to `max(zoom-10, minzoom)`) has a `Tile` in the map's memory with `hasData()`.

## 4. Camera scheduler

- `CameraMovementScheduler` (`dev:57051-57200`) calls `easing(t)` once per render frame with `t = min((now()-startTime)/duration, 1)` (`dev:57059-57064`), then `onFrame(k)` and the `move` event (`dev:57127-57135`).
- `startTime` is `now()` at `scheduleSegment`, which runs synchronously inside `flyTo` (`dev:57090-57101`). This lets a probe read the native default duration from the first easing call as `(performance.now() - callTime) / t`, using the same clock.
- `stop()` interrupts and fires the end events with the segment's `eventData` (`dev:58432-58435`, `dev:57108-57113`).
- A segment started from a listener replaces the running one; its end events are queued first (`dev:57040-57048`).

## 5. `flyTo` path and duration

- `dev:58318-58425`: `rho = min(curve, sqrt(wMax/u1*2))`, path functions `w(s)` and `u(s)`, length `S`, duration `1000*S/V` with `V = screenSpeed/rho` or `speed` (default 1.2, curve 1.42).
- If the move has no path length, it delegates to `easeTo` (`dev:58382-58388`).
- `maxDuration` that is exceeded sets the duration to 0 (`dev:58394`).
- Reduced motion: `flyTo` delegates to `easeTo` unless `essential` (`dev:58319`). `easeTo` sets the duration to 0 when reduced motion applies (`dev:57783`). The map option `reduceMotion` overrides the media query process-wide (`dev:59750`, `dev:2853-2861`).
- Projection-specific motion comes from `getCameraMotions(context).flyTo` (`dev:58338`). Porting it would duplicate globe code, so tracing a probe map with an empty style gives exact parity instead.

## 6. Requests

- `addProtocol(name, loadFn)` handlers receive `(params, abortController)` and return `{data, cacheControl?, expires?}` (`dts:17945-17970`).
- `transformRequest(url, resourceType)` can rewrite tile URLs to a protocol. The tile cache key is the tile ID, not the URL (`dev:43025-43045`), so rewriting doesn't change the cache.
- `cancelPendingTileRequestsWhileZooming` defaults to false (`dev:59748`). When it's true, unrequested parents aren't retained (`dev:43014`).

## 7. Upstream issue #7542 (public prefetch)

Not re-read in this pass, because the research agent stopped before fetching it. The 0.2.0 README cites it for public tile prefetch and renderer cache ownership. No public API in 6.21.0 loads tiles into a map without moving its camera (nothing in `dts` beyond `coveringTiles`).

## Design implications

1. **Trace with a probe, don't port the maths.** A persistent hidden probe map with an empty style and the live map's size runs `flyTo(options)` once to read the duration from the first easing call. It then runs a stepping trace (`k = n/N` per frame), recording the pose and `coveringTiles` per source at each step. The live flight's eased `k` trails `n/N`, so the probe stays ahead. The gate holds when it hasn't.
2. **Gate on in-memory coverage.** Keep `Tile` references from `data` and `dataloading` events per source key. A pose passes when each ideal tile, or an ancestor, `hasData()`. Check every traced step between the current `k` and the candidate `k`.
3. **Prefetch to cut parse latency, not as a coverage proof.** Bytes in a protocol cache make MapLibre's own requests answer immediately. Coverage is still decided by the in-memory gate.
4. **Bounded holds.** Errored or empty tiles can block a strict gate forever. Cap each hold (default 2 s), then proceed and report it in the result.
5. **Instant cases follow MapLibre.** Detect them by calling native `flyTo` on the probe: if the move completes synchronously, the live map does a plain native `flyTo`.

## Unverified / version differences

- 6.0.0 to 6.20.0 lack the cached-ancestor rule above, so 0.3.0 requires 6.21.0.
- `Map.redraw()` (public in 6.0.0, 6.15.0 and 6.21.0) runs the render task queue synchronously, which advances a running camera animation by one easing call. The probe uses it to trace a whole route in one task.
- Terrain (`raster-dem`) coverage and `calculateTileZoom` on pitched maps aren't covered by the gate predicate yet.
