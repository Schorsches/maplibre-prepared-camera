# MapLibre Prepared Camera

Gap-free camera moves for MapLibre GL JS 6.21 or a later 6.x release, added to an existing map with one line.

```ts
import {preparedCamera} from 'maplibre-prepared-camera';
preparedCamera(map); // map.flyTo and map.fitBounds now fly without background holes
```

- **Fly.** Your existing `map.flyTo(...)` and `map.fitBounds(...)` calls keep their signature and their return value. A hidden probe traces the route, a short warm-up behind a frozen snapshot loads coarse tiles for the whole route, and a coverage gate slows MapLibre's own `flyTo` only where a pose would otherwise show background. Lower-detail tiles from coarser zoom levels may appear briefly; background holes don't. Motion typically starts within 1 s of the call.
- **Jump.** `map.jumpToPC(...)` freezes the current view, jumps the same map behind the snapshot and reveals the destination once it's fully rendered. The Map object, markers, popups, controls and listeners stay as they are.

## Try it

Open **Prepared-Camera-Demo.html** in a WebGL2-capable browser, from any static web host or straight from disk. It loads MapLibre 6.21.0 from jsDelivr; the plugin is inlined.

- **Tiles:** OpenFreeMap (online), or **Offline slow tiles** generated in the browser with an adjustable delay per tile. Offline tiles need no tile server, and their magenta background makes missing coverage visible.
- **Camera:** Prepared or Native, to compare the same moves with and without the plugin.
- **Fly**, **Jump**, **Fit Upper Rhine** (a plain `map.fitBounds` call) and **Prepare flight**. With offline tiles, the status line counts the frames that showed holes.

Rebuild the page with `npm run build && node demo/export.mjs`. For local development, use Node.js 22 or newer:

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:4177/). The local server adds **Local test tiles**, served with a delay ([raster, 220 ms](http://127.0.0.1:4177/?style=fixture&type=raster&delay=220)).

## Install

The archive includes an installable npm tarball. MapLibre is a peer dependency. The plugin ships ESM and TypeScript declarations and has no other runtime dependencies.

```sh
npm install maplibre-gl@^6.21.0 ./maplibre-prepared-camera-0.5.0.tgz
```

## Use it

```ts
import {Map} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {preparedCamera} from 'maplibre-prepared-camera';

const map = new Map({container: 'map', style: 'https://tiles.openfreemap.org/styles/liberty', center: [8.37, 49.19], zoom: 10});
const camera = preparedCamera(map);

map.flyTo({center: [13.405, 52.52], zoom: 11});            // unchanged app code, now prepared
map.fitBounds([[7.5, 47.6], [8.7, 50.1]], {padding: 40});   // prepared too

const result = await map.flyToPC({center: [4.352, 50.847], zoom: 13}); // same options, resolves with metrics
await map.jumpToPC({center: [8.4037, 49.0069], zoom: 13});              // snapshot jump
```

**What changes on the map.**

| Method | With the plugin |
| --- | --- |
| `map.flyTo(options, eventData?)` | Prepared flight. Returns the map synchronously, like MapLibre. Calls MapLibre applies at once (`animate: false`, `duration: 0`, the operating system's reduced-motion setting) stay synchronous and native. An interrupted flight doesn't throw (neither does MapLibre's). If preparing fails before anything moves (for example, the style isn't parsed within `maxWaitMs`), it flies natively and logs a warning; a failure after that fires the map's `error` event. |
| `map.fitBounds(bounds, options?, eventData?)` | Prepared flight to the fitted camera. `linear: true` stays native. |
| `map.flyToPC(options, eventData?)` | Same options as `flyTo`. Returns a promise of the [result](#policy-and-failure-behavior). Rejects with `AbortError` when interrupted. |
| `map.jumpToPC(options, eventData?)` | Same options as `jumpTo`. Resolves when the destination is rendered. |
| `map.stop()` | Also cancels a flight that is still being prepared or warmed up. |
| `map.jumpTo`, `setCenter`, `setZoom`, `easeTo`, hash sync | Untouched. MapLibre calls `jumpTo` synchronously from its own setters, so it stays native. |

**Extra options** on `flyTo`, `fitBounds`, `flyToPC` and `jumpToPC`: `prepared: false` runs MapLibre's native method for that one call; `maxHoldMs` overrides the plugin option for one flight.

**TypeScript.** Importing the plugin adds `flyToPC` and `jumpToPC` to MapLibre's `Map` type.

**Keep the native `flyTo`.** `preparedCamera(map, {override: false})` adds only `flyToPC` and `jumpToPC`. `camera.uninstall()` restores the original methods; removing the map does this too.

### Events and event data

Movement events keep their usual order, and your `eventData` arrives on every one of them, plus `preparedCamera: 'flight'` or `'jump'`. The warm-up moves are hidden from listeners entirely, so URL sync, analytics and `map.once('moveend')` see only the real flight.

```ts
map.flyTo({center, zoom}, {source: 'search'});
map.on('moveend', (e) => { if (e.source === 'search') track(e); });
```

The controller fires `flightprepare {covered, total}` while the warm-up loads the route (poses covered so far, for a progress line), `flightprogress {k}` on every flight frame, and `flighthold {heldMs, forced, reason}` when the flight is back at native pace after slowing down for a late tile (values in `event.detail`).

### Prepare a search result before selection

Start preparing when a result becomes likely, for example after keyboard focus settles. Play the handle when the user confirms. For a Fly, `prepare` measures the native duration and traces the route; the warm-up and the flight run on `play()`, because they move the visible camera. A new request supersedes the old one.

```ts
const intent = new AbortController();
const pending = camera.prepare({kind: 'fly', camera: {center: [4.352, 50.847], zoom: 13, duration: 1400}}, intent.signal);

// On selection
const {mode, clickToMotionMs, stretch, heldMs, forcedAdvances} = await (await pending).play();
```

Handle rejected preparation promises when starting work in the background. Aborting the signal, the handle's `cancel()` or `camera.cancel()` releases speculative work. A held handle expires after `holdMs`. Repeated `play()` calls on one handle share a promise.

### Interruption

- Touch, scroll, keyboard input or any other camera call ends a Fly where it is; `flyToPC` rejects with an `AbortError` and the new motion continues untouched.
- A second Fly started mid-flight continues from the live camera.
- `cancel()`, an `AbortSignal` or `uninstall()` stops a Fly at any stage. Aborting during the warm-up restores the original view before the snapshot is removed.
- A style change aborts a Fly at its current pose.
- A transition started from the flight's final `moveend` doesn't cancel the finished one.
- A newer `flyToPC`, `jumpToPC` or prepared `flyTo` replaces a pending one and starts from where the camera is; it isn't jumped back first.
- During a Jump, the frozen view is on top and takes pointer input. A tap, scroll or key press, `cancel()`, a timeout (`maxWaitMs`), a lost graphics context or a failed destination tile puts the original view back behind the snapshot before it is removed, so a half-loaded destination is never shown. The promise rejects with `AbortError`, `TimeoutError` or `Error`. An app camera call during the Jump, including an animation such as `easeTo`, wins without a restore. Removing the map ends the Jump at once. The map container carries `aria-busy="true"` while a Jump is pending.

## Policy and failure behavior

| Option | Default | Effect |
| --- | --- | --- |
| override | true | Replace `map.flyTo` and `map.fitBounds`. `false` adds only `flyToPC` and `jumpToPC`. |
| maxWaitMs | 5000 | Deadline for a Jump to render, and for tracing a Fly. |
| maxPrepareMs | 15000 | Deadline for the Fly warm-up after `play()`: how long route tiles may load behind the frozen view before the flight starts. A warm-up that runs out of time flies anyway; the flight then slows down where tiles are late. |
| maxHoldMs | 2000 | Total time one Fly may lose to slowing down for late tiles. Once spent, the flight eases back to native pace and counts uncovered frames in `forcedAdvances`. |
| holdMs | 10000 | Lifetime of a prepared handle before `play()`. A flight that is playing never expires. |
| readiness | idle | Jump: wait for a fresh MapLibre idle event, including fade and placement. Select render for continuously repainting styles. |
| acceptFrame(map, view) | omitted | Jump: optional synchronous content check at the destination (`view` is `'destination'`). |

**Result.** `play()`, `map.flyToPC()` and `map.jumpToPC()` resolve to:

| Field | Meaning |
| --- | --- |
| mode | `jump`, `flight`, or `instant` when MapLibre itself would not animate (reduced motion, `animate: false`, an exceeded `maxDuration`) and the plugin ran native `flyTo`. |
| durationMs | Flight duration as MapLibre resolves it (speed, curve and screenSpeed when `duration` is omitted). |
| clickToMotionMs | From the `flyTo` or `play` call to the first camera move. |
| stretch | Visible motion time divided by `durationMs`. |
| heldMs | Real time lost to slowing down for late tiles. 0 means native pace throughout. |
| minSpeed | Lowest speed reached, from 0 (stopped) to 1 (native pace). |
| forcedAdvances | Frames that showed a pose without coverage. Nonzero means the user may have seen background. |
| samplesReady | Traced poses for a flight; 0 otherwise. |
| preparationMs | Time spent in `prepare`. |

**Reduced motion.** Fly behaves exactly like MapLibre's `flyTo` under the same settings, including the `reduceMotion` map option and the operating-system preference.

### Changes in 0.5.0

- A Fly no longer stops dead for a late tile: it slows down smoothly and speeds up again. `heldMs` now counts the time lost to slowing down, and the new `minSpeed` field gives the lowest speed.
- The warm-up has its own deadline, `maxPrepareMs` (15 s), instead of `maxWaitMs` (5 s), and fires `flightprepare` with its progress. It loads one level above the route's apex instead of two.
- `holdMs` no longer aborts a flight that is already playing.

### Migration from 0.3.0

- Create the map yourself and call `preparedCamera(map)`. Replace `navigation.flyTo(...)` with `map.flyTo(...)` (or `map.flyToPC(...)` where you await the result) and `navigation.jumpTo(...)` with `map.jumpToPC(...)`. Replace `destroy()` with `camera.uninstall()` and `map.remove()`.
- A Jump no longer replaces the Map. Drop `onActiveChange` and `activechange` rebinding; markers, controls, listeners and MapLibre's `hash` option now just work.
- Warm-up movement events are no longer delivered, so `e.preparedCamera !== 'warmup'` filters can go. The flight's own events carry `preparedCamera: 'flight'`.
- `new PreparedCamera(host, {createMap})` still works for this release as a deprecated wrapper. It doesn't replace `map.flyTo`, and its `map` never changes.

### Migration from 0.2.0

- MapLibre GL JS 6.21 or later is required (older releases don't draw cached ancestors in place of a loading tile, so the coverage gate's promise wouldn't hold). An older map makes `preparedCamera` throw a `RangeError`.
- Remove `flightWaitMs` and `syncCameraDuringPlayback`. Passing either now throws a `TypeError`.
- Replace `preparationprogress` and `flightframe` listeners with `flightprogress` and `flighthold`.
- `acceptFrame` runs only for a Jump destination.
- The PNG frame recording, its 64 MiB budget and the canvas-only demo mode are gone.

## How a Fly works

1. **Probe.** A persistent hidden map with an empty style and the live map's size, zoom and pitch limits, bounds and projection runs the same `flyTo` to read MapLibre's duration and to detect instant cases. It then steps through the arc synchronously with `map.redraw()` and records each pose with the tiles that would cover it, per tiled source (vector and raster; not image, video, canvas or `raster-dem`).
2. **Warm-up.** If any pose has neither its tiles nor an ancestor up to 10 levels coarser in memory, the plugin freezes a snapshot of the current view, moves the live camera to one level above the route's apex zoom (or at most eight levels above a deeper pose, within MapLibre's placeholder reach) until every pose is covered, returns to the start and removes the snapshot. Coverage that comes only from tiles outside the start view counts as stale, for example on a repeated flight: those tiles wait in MapLibre's out-of-view cache, where only adding a tile counts as use, so the flight's own new tiles could evict them before the camera arrives, and nothing would load them again. The warm-up visits them too, which puts them back at the fresh end of the cache. A repeated flight therefore starts a little later than a first one would with everything cached (about 0.2 s instead of 0.07 s in the CI benchmark), but it stays covered.
   Done means what the flight checks: once back at the start, every pose is covered in live memory. Poses whose tiles were evicted meanwhile are visited again, up to three rounds within `maxPrepareMs`. The view stays frozen meanwhile, and `flightprepare` reports progress. One level, not more: coarser vector tiles are not cheaper (an OpenFreeMap z3 tile is about 550 KB, a z5 tile about 300 KB).
3. **Paced flight.** Native `flyTo` runs with an easing on a virtual clock whose speed a governor sets. It looks one second of flight ahead: when a traced pose there is not covered yet, it eases down so it could stop before that pose, and eases back up once the tile arrives. Speed changes at most from full to zero in 400 ms, so the flight stays one smooth motion and never stops dead or jumps. The final traced pose is applied at the end, so a resize mid-flight doesn't shift the endpoint.

**Phones and slow networks.** Coarse route tiles can take many seconds on a slow mobile link. The plugin waits for them before the flight starts, so the wait is up front, behind the frozen view, instead of in the middle of the flight. Show the `flightprepare` progress if it may take long. In an emulated slow phone link (400 ms latency, 200 KB/s, 4x CPU) against OpenFreeMap, a cold Germersheim to Berlin flight now starts after 9 to 15 s and flies at native pace throughout. 0.4.0 started after 5 s and then stopped mid-flight for 2 s.

**What "no holes" means.** Every ideal tile of every pose, or an ancestor within MapLibre's placeholder range, holds data in the live map's memory. Tiles MapLibre has evicted from its cache don't count. A cache too small to hold even the warm-up's own tiles can still cost coverage; `forcedAdvances` reports it. MapLibre sizes that cache from the viewport and its `maxTileCacheZoomLevels` map option (default 5); a `maxTileCacheSize` option can only make it smaller. If coverage can't be reached within `maxPrepareMs` and `maxHoldMs`, `forcedAdvances` says so. So does a tile lost less than about 70 ms of flight ahead: the flight would have to stop dead to avoid it, and it passes smoothly instead. Empty vector tiles (a provider-level 404 that MapLibre treats as empty data) and deliberately transparent layers are not detected. The demo turns HTTP tile errors into source errors through a protocol handler.

## Reproduce the tests

```sh
npm ci
npx playwright install chromium
npm test
npm run mutation-guard
OPENFREEMAP_LIVE=1 npm test
```

The default suite uses synthetic local vector and raster tiles with controllable latency and no-store responses, samples every rendered frame for background holes, and takes screenshots during each flight. `npm run mutation-guard` checks that breaking any guarded behaviour (the gate, the warm-up and its silence, the snapshot, the final pose, style changes, the `flyTo` and `fitBounds` overrides, event data, the Jump restore and failure handling) makes the suite fail. The opt-in test contacts OpenFreeMap, runs a real jump and a real flight, and checks that symbols are rendered at both destinations. CHROMIUM_PATH selects an installed Chromium binary. OPENFREEMAP_CURL=1 routes the live test’s OpenFreeMap requests through the system curl client for environments that require a proxy. MAPLIBRE_DIST points the local server at another installed v6 distribution for compatibility testing. `demo/bench.html` (or `node demo/export.mjs --bench` for a standalone page) measures real devices; see BENCHMARK.md.

Build the npm archive with npm pack. Rebuild the standalone demo with `npm run build` followed by `node demo/export.mjs`.

## References

- [MapLibre GL JS releases](https://github.com/maplibre/maplibre-gl-js/releases/tag/v6.21.0)
- [MapLibre camera implementation used for the compatibility check](https://github.com/maplibre/maplibre-gl-js/blob/v6.21.0/src/ui/camera.ts)
- [MapLibre map events](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/)
- [Discussion of public tile prefetch and renderer cache ownership](https://github.com/maplibre/maplibre-gl-js/issues/7542)
- [AbelVM/maplibre-preload](https://github.com/AbelVM/maplibre-preload)
- [OpenFreeMap](https://openfreemap.org/)
