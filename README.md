# MapLibre Prepared Camera

Gap-free camera moves for MapLibre GL JS 6.21 or a later 6.x release, added to an existing map with one line. On MapLibre 4, 5 and older 6.x releases the plugin warns once and leaves the map's own moves alone.

```ts
import {preparedCamera} from 'maplibre-prepared-camera';
preparedCamera(map); // map.flyTo, map.fitBounds and map.jumpTo now move without background holes
```

- **Fly.** Your existing `map.flyTo(...)` and `map.fitBounds(...)` calls keep their signature and their return value. A hidden probe traces the route, a short warm-up behind a frozen snapshot loads coarse tiles for the whole route, and a coverage gate slows MapLibre's own `flyTo` only where a pose would otherwise show background. Lower-detail tiles from coarser zoom levels may appear briefly; background holes don't. Motion typically starts within 1 s of the call.
- **Jump.** Your existing `map.jumpTo(...)` calls stay synchronous: the camera, its getters and its events change inside the call. Only the old picture stays on screen until the destination is drawn. `map.jumpToPC(...)` does the same as a promise, and goes back if the destination can't be loaded.
- **Same life cycle.** A prepared move ends early only where MapLibre would end its own: a gesture, `map.stop()` or another camera call. Resizing the map, changing its style, scrolling the page or typing in a control doesn't stop it.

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
npm install maplibre-gl@^6.21.0 ./maplibre-prepared-camera-0.7.0.tgz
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
| `map.flyTo(options, eventData?)` | Prepared flight. Returns the map synchronously, like MapLibre, and `map.isMoving()` is true from the call on. Calls MapLibre applies at once (`animate: false`, `duration: 0`, the operating system's reduced-motion setting) stay synchronous and get the old picture on top until the destination is drawn, like `map.jumpTo`. An interrupted flight doesn't throw (neither does MapLibre's). When the map is resized or gets a new style before the flight starts, it is prepared again. If preparing fails or takes too long, it flies natively and logs a warning. |
| `map.fitBounds(bounds, options?, eventData?)` | Prepared flight to the fitted camera. `linear: true` stays native. |
| `map.flyToPC(options, eventData?)` | Same options as `flyTo`. Returns a promise of the [result](#policy-and-failure-behavior). Rejects with `AbortError` when interrupted. |
| `map.jumpToPC(options, eventData?)` | Same options as `jumpTo`. Resolves when the destination is rendered. |
| `map.stop()`, `map.resize()`, `map.isMoving()` | Wrapped so they know about a flight that is still being prepared: `stop()` cancels it, `resize()` doesn't, and `isMoving()` reports it. |
| `map.jumpTo(options, eventData?)` | Prepared jump, synchronous as in MapLibre. The old picture, with its markers and popups, stays on top until the destination is drawn, for `maxWaitMs` at most. A gesture or another camera call reveals the live map at once. Nothing is frozen when the destination is already covered, when the current view has holes itself, in a hidden tab, or for apps that jump in quick succession (less than 250 ms apart). MapLibre's `hash` option uses it too. |
| `map.setCenter`, `setZoom`, `easeTo`, `panTo` and the other camera methods | Untouched. |

**Extra options** on every prepared method: `prepared: false` runs MapLibre's native method for that one call; `maxHoldMs` overrides the plugin option for one flight.

**TypeScript.** Importing the plugin adds `flyToPC` and `jumpToPC` to MapLibre's `Map` type.

**Keep native methods.** `preparedCamera(map, {override: {jumpTo: false}})` leaves `map.jumpTo` alone; `flyTo` and `fitBounds` work the same way. With `override: false`, only `flyToPC` and `jumpToPC` move prepared. `camera.uninstall()` restores the original methods; removing the map does this too.

### What still differs from native

- A flight eases in from standstill, which adds up to 0.2 s to it. MapLibre's own default easing starts at about 40 % of the flight's average speed, a visible jerk. `softStart: false` restores that. A flight with its own `easing` always follows it.
- `movestart` fires when the flight starts to move, not inside the `flyTo` call.
- `transformConstrain` and `transformCameraUpdate` callbacks run more often than natively, because the plugin asks them about the whole route first.
- While the warm-up runs behind the frozen view, `map.getCenter()`, `getZoom()` and similar getters report the warm-up's camera, `getMinZoom()` may report a lower limit, and `render`, `data` and `sourcedata` keep firing.
- Markers and popups stay visible and in place meanwhile. Anything drawn into the map's own canvas is part of the frozen picture.
- Wrappers that copy a map's methods when they are created keep the native ones if the plugin is installed later. Install it on the `Map` object first, or call the methods on that object.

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

- A gesture that would move the map (its handler is enabled, and it happens on the map, not on a control) or any other camera call ends a Fly where it is; `flyToPC` rejects with an `AbortError` and the new motion continues untouched.
- A second Fly started mid-flight continues from the live camera.
- `cancel()`, an `AbortSignal` or `uninstall()` stops a Fly at any stage. Aborting during the warm-up restores the original view before the snapshot is removed.
- A resize or a style change doesn't end a Fly. Before it moves, the route is prepared again; mid-flight it continues to the destination, after a style change at native pace.
- An app camera call during the warm-up starts from the view the user sees, not from the warm-up's camera.
- A handle from `prepare()` is stricter while it waits for `play()`: a camera move, a resize or a style change discards it with an `AbortError`.
- A transition started from the flight's final `moveend` doesn't cancel the finished one.
- A newer `flyToPC`, `jumpToPC` or prepared `flyTo` replaces a pending one and starts from where the camera is; it isn't jumped back first.
- During a `jumpToPC`, the frozen view is on top and takes pointer input. A tap, scroll or key press that would move the map, `cancel()`, a timeout (`maxWaitMs`), a lost graphics context or a failed destination tile puts the original view back behind the snapshot before it is removed, so a half-loaded destination is never shown. The promise rejects with `AbortError`, `TimeoutError` or `Error`. An app camera call during the Jump, including an animation such as `easeTo`, wins without a restore. Removing the map ends the Jump at once. The map container carries `aria-busy="true"` while a `jumpToPC` or a Fly's preparation is pending.

## Policy and failure behavior

| Option | Default | Effect |
| --- | --- | --- |
| override | true | Replace `map.flyTo`, `map.fitBounds` and `map.jumpTo`. `false` replaces none of them; an object such as `{jumpTo: false}` switches them one by one. |
| maxWaitMs | 5000 | Deadline for a Jump to render, and for tracing a Fly. |
| maxPrepareMs | 15000 | Deadline for the Fly warm-up after `play()`: how long route tiles may load behind the frozen view before the flight starts. A warm-up that runs out of time flies anyway; the flight then slows down where tiles are late. |
| maxHoldMs | 2000 | Total time one Fly may lose to slowing down for late tiles. Once spent, the flight eases back to native pace and counts uncovered frames in `forcedAdvances`. |
| softStart | true | Ease into a flight from standstill instead of starting at MapLibre's own speed. Flights with their own `easing` ignore it. |
| holdMs | 10000 | Lifetime of a prepared handle before `play()`. A flight that is playing never expires. |
| readiness | idle | Jump: wait for a fresh MapLibre idle event, including fade and placement. Select render for continuously repainting styles. |
| acceptFrame(map, view) | omitted | Jump: optional synchronous content check at the destination (`view` is `'destination'`). |

**Result.** `play()`, `map.flyToPC()` and `map.jumpToPC()` resolve to:

| Field | Meaning |
| --- | --- |
| mode | `jump`, `flight`, `native` when MapLibre's own move ran unprepared (`reason` is `unsupported` or `failed`), or `instant` when MapLibre itself would not animate (reduced motion, `animate: false`, an exceeded `maxDuration`) and the plugin ran native `flyTo`. |
| durationMs | Flight duration as MapLibre resolves it (speed, curve and screenSpeed when `duration` is omitted). |
| clickToMotionMs | From the `flyTo` or `play` call to the first camera move. |
| stretch | Visible motion time divided by `durationMs`. |
| heldMs | Real time lost to slowing down for late tiles. 0 means native pace throughout. |
| minSpeed | Lowest speed reached, from 0 (stopped) to 1 (native pace). |
| forcedAdvances | Frames that showed a pose without coverage. Nonzero means the user may have seen background. |
| samplesReady | Traced poses for a flight; 0 otherwise. |
| preparationMs | Time spent in `prepare`. |

**Reduced motion.** Fly behaves exactly like MapLibre's `flyTo` under the same settings, including the `reduceMotion` map option and the operating-system preference.

### Changes in 0.7.0

- Flights start softly from standstill (`softStart`, on by default).
- Flights that arrive at once (reduced motion, `duration: 0`, `animate: false`) no longer show background: the old picture stays until the destination is drawn.
- The traced route follows the map's own camera rules: `zoomSnap`, the vertical field of view, `transformConstrain` and `transformCameraUpdate`. Before, such a flight could lose up to 2 s, show background or fire `moveend` twice.
- A flight slows down only for tiles that are on their way. It no longer waits up to 2 s for tiles nobody requests, for example on steeply pitched maps whose tiles don't fit MapLibre's cache.
- Maps that may not zoom out far (`minZoom`, `maxBounds`) stay covered on long flights. The route is traced more densely where the camera moves fast, so `samplesReady` can be higher.

### Changes in 0.6.0

- `map.jumpTo` is prepared by default. Pass `override: {jumpTo: false}` to keep it native.
- A flight survives a resize, a style change, page scrolling, unrelated keys and typing in controls. Before, each of these cancelled it silently, and `flyToPC` rejected.
- `map.isMoving()` is true and `idle` waits from the `flyTo` call until the arrival.
- Markers and popups stay visible while the view is frozen.
- A flight whose preparation fails flies natively (`mode: 'native'`) instead of firing `error`.
- MapLibre versions older than 6.21 no longer throw a `RangeError`: the plugin warns once, `camera.supported` is false, and every move stays native.
- The default flight duration is computed exactly instead of measured from animation frames.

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

- MapLibre GL JS 6.21 or later is required (older releases don't draw cached ancestors in place of a loading tile, so the coverage gate's promise wouldn't hold). On an older map every move stays native since 0.6.0.
- Remove `flightWaitMs` and `syncCameraDuringPlayback`. Passing either now throws a `TypeError`.
- Replace `preparationprogress` and `flightframe` listeners with `flightprogress` and `flighthold`.
- `acceptFrame` runs only for a Jump destination.
- The PNG frame recording, its 64 MiB budget and the canvas-only demo mode are gone.

## How a Fly works

1. **Probe.** A persistent hidden map with an empty style and the live map's size, zoom and pitch limits, bounds, `zoomSnap`, field of view and projection runs the same `flyTo` to find MapLibre's duration (by bisecting `maxDuration`) and to detect instant cases. It then steps through the arc synchronously with `map.redraw()` and records each pose with the tiles that would cover it, per tiled source (vector and raster; not image, video, canvas or `raster-dem`). Poses are added where neighbours lie more than half a screen apart. Because `transformConstrain` and `transformCameraUpdate` can't be read from a map, the live camera is then put on every pose for a moment, within one task and without events or drawing, and the pose is corrected to where the map really ended up.
2. **Warm-up.** If any pose has neither its tiles nor an ancestor up to 10 levels coarser in memory, the plugin freezes a snapshot of the map picture (below markers and popups), moves the live camera to one level above the route's apex zoom (or at most eight levels above a deeper pose, within MapLibre's placeholder reach) until every pose is covered, returns to the start and removes the snapshot. `minZoom` is lifted for that time, so that the coarse tiles can load; `maxBounds` and `transformConstrain` still apply. Coverage that comes only from tiles outside the start view counts as stale, for example on a repeated flight: those tiles wait in MapLibre's out-of-view cache, where only adding a tile counts as use, so the flight's own new tiles could evict them before the camera arrives, and nothing would load them again. The warm-up visits them too, which puts them back at the fresh end of the cache. A repeated flight therefore starts a little later than a first one would with everything cached (about 0.2 s instead of 0.07 s in the CI benchmark), but it stays covered.
   The warm-up waits up to `maxPrepareMs` for the route's tiles, behind the frozen view, and `flightprepare` reports progress. One level, not more: coarser vector tiles are not cheaper (an OpenFreeMap z3 tile is about 550 KB, a z5 tile about 300 KB).
3. **Paced flight.** Native `flyTo` runs with an easing on a virtual clock whose speed a governor sets. It looks one second of flight ahead: when a traced pose there is not covered yet and its tiles are on their way, it eases down so it could stop before that pose, and eases back up once the tile arrives. Speed changes at most from full to zero in 400 ms, so the flight stays one smooth motion and never stops dead or jumps. A pose whose tiles nobody has requested doesn't slow it: they are only requested once the camera gets there, so waiting would not bring them. The final traced pose is applied at the end, so a resize mid-flight doesn't shift the endpoint.

**Phones and slow networks.** Coarse route tiles can take many seconds on a slow mobile link. The plugin waits for them before the flight starts, so the wait is up front, behind the frozen view, instead of in the middle of the flight. Show the `flightprepare` progress if it may take long. In an emulated slow phone link (400 ms latency, 200 KB/s, 4x CPU) against OpenFreeMap, a cold Germersheim to Berlin flight now starts after 9 to 15 s and flies at native pace throughout. 0.4.0 started after 5 s and then stopped mid-flight for 2 s.

**What "no holes" means.** Every ideal tile of every pose, or an ancestor within MapLibre's placeholder range, holds data in the live map's memory. Tiles MapLibre has evicted from its cache don't count. A cache too small to hold even the warm-up's own tiles can still cost coverage; `forcedAdvances` reports it. MapLibre sizes that cache from the viewport and its `maxTileCacheZoomLevels` map option (default 5); a `maxTileCacheSize` option can only make it smaller. Steep views (pitch around 75°, or a field of view of 60° and more) need so many tiles that this can happen with the default cache. If coverage can't be reached within `maxPrepareMs` and `maxHoldMs`, `forcedAdvances` says so. So does a tile lost less than about 70 ms of flight ahead: the flight would have to stop dead to avoid it, and it passes smoothly instead. Empty vector tiles (a provider-level 404 that MapLibre treats as empty data) and deliberately transparent layers are not detected. The demo turns HTTP tile errors into source errors through a protocol handler.

## Reproduce the tests

```sh
npm ci
npx playwright install chromium
npm test
npm run mutation-guard
OPENFREEMAP_LIVE=1 npm test
```

The default suite uses synthetic local vector and raster tiles with controllable latency and no-store responses, samples every rendered frame for background holes, and takes screenshots during each flight. `npm run mutation-guard` checks that breaking any guarded behaviour (the gate, the warm-up and its silence, the snapshot, the final pose, style changes, the overrides, event data, interruptions, the prepared `map.jumpTo`, the Jump restore and failure handling) makes the suite fail; it runs `JOBS` (default 3) private copies side by side. The opt-in test contacts OpenFreeMap, runs a real jump and a real flight, and checks that symbols are rendered at both destinations. CHROMIUM_PATH selects an installed Chromium binary. OPENFREEMAP_CURL=1 routes the live test’s OpenFreeMap requests through the system curl client for environments that require a proxy. MAPLIBRE_DIST points the local server at another installed v6 distribution for compatibility testing. `demo/bench.html` (or `node demo/export.mjs --bench` for a standalone page) measures real devices; see BENCHMARK.md.

Build the npm archive with npm pack. To publish a version, create a GitHub release whose tag is `v` plus the version in package.json: the Release workflow tests and publishes it. npm has to know the workflow first (package settings, Trusted publisher: this repository, `release.yml`). Rebuild the standalone demo with `npm run build` followed by `node demo/export.mjs`.

## References

- [MapLibre GL JS releases](https://github.com/maplibre/maplibre-gl-js/releases/tag/v6.21.0)
- [MapLibre camera implementation used for the compatibility check](https://github.com/maplibre/maplibre-gl-js/blob/v6.21.0/src/ui/camera.ts)
- [MapLibre map events](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/)
- [Discussion of public tile prefetch and renderer cache ownership](https://github.com/maplibre/maplibre-gl-js/issues/7542)
- [AbelVM/maplibre-preload](https://github.com/AbelVM/maplibre-preload)
- [OpenFreeMap](https://openfreemap.org/)
