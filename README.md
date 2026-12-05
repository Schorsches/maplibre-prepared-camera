# MapLibre Prepared Camera

A TypeScript plugin for jumps and flights to a known destination in MapLibre GL JS 6.21 or a later 6.x release.

- **Fly** runs MapLibre's own `flyTo` on the visible map, so markers, popups, controls and listeners keep working. A hidden probe traces the route, a short warm-up behind a frozen snapshot loads coarse tiles for the whole route, and a coverage gate slows the flight only where a pose would otherwise show background. Lower-detail tiles from coarser zoom levels may appear briefly; background holes don't. Motion typically starts within 1 s of the call.
- **Jump** prepares the destination on a hidden map while the current view stays interactive, then reveals the fully rendered destination. The visible Map instance changes on a Jump.

## Try it with OpenFreeMap

Open the supplied **OpenFreeMap-Camera-Demo.html** in a WebGL2-capable browser with internet access. Select **Native** or **Prepared**, choose Berlin or Brussels, and use **Jump** or **Fly**. The first map opens around Germersheim. **Prepare flight** traces the route before you press **Fly**. The standalone page loads MapLibre 6.21.0 from jsDelivr and map resources from OpenFreeMap.

For a local comparison, use Node.js 22 or newer and run the following from the source directory.

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:4177/). **Use delayed test tiles** switches to an offline, deterministic tile source. Magenta makes missing coverage visible, and the status line reports time to motion, stretch and held time after each flight. Use separate page loads when comparing cold runs. Example [raster test with 220 ms delay](http://127.0.0.1:4177/?style=fixture&type=raster&delay=220).

## Install in an application

The archive includes an installable npm tarball. MapLibre is a peer dependency. The plugin ships ESM and TypeScript declarations and has no additional runtime dependencies.

```sh
npm install maplibre-gl@^6.21.0 ./maplibre-prepared-camera-0.3.0.tgz
```

Give the host element a nonzero height and width. Return a fresh map from the factory and apply the supplied initial camera last. Configure the style, projection, bounds, credentials, controls and application layers consistently.

```ts
import {Map} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {PreparedCamera} from 'maplibre-prepared-camera';

const navigation = new PreparedCamera(document.querySelector<HTMLElement>('#map')!, {
  createMap: (container, initialCamera) => new Map({
    container,
    style: 'https://tiles.openfreemap.org/styles/liberty',
    center: [8.37, 49.19],
    zoom: 10,
    ...initialCamera
  })
});

await navigation.jumpTo({center: [8.4037, 49.0069], zoom: 13});
await navigation.flyTo({center: [8.37, 49.19], zoom: 12, duration: 1200});
```

### Prepare a search result before selection

Start preparing when a result becomes likely, for example after keyboard focus settles. Play the handle when the user confirms the result. For a Fly, `prepare` measures the native duration and traces the route; the warm-up and the flight itself run on `play()`, because they move the visible camera. A new request supersedes the old one. Supply an AbortSignal if the search UI has its own lifecycle.

```ts
const intent = new AbortController();
const pending = navigation.prepare({
  kind: 'fly',
  camera: {center: [4.352, 50.847], zoom: 13, duration: 1400}
}, intent.signal);

// On selection
const prepared = await pending;
const {mode, clickToMotionMs, stretch, heldMs, forcedAdvances} = await prepared.play();
```

Handle rejected preparation promises when starting work in the background. Aborting the signal, calling the handle’s cancel method, or calling navigation.cancel() releases speculative work. A held handle expires after holdMs. Repeated play calls on one handle share a promise. Use navigation.destroy() when unmounting.

### Map identity and application state

**A Fly keeps the Map instance.** It emits MapLibre's normal movement events. Warm-up moves happen behind a snapshot and carry `{preparedCamera: 'warmup'}` as event data, so URL sync and analytics can skip them:

```ts
map.on('moveend', (e) => { if (e.preparedCamera !== 'warmup') updateUrlFrom(map.getCenter(), map.getZoom()); });
```

**A Jump replaces the Map instance.** A hidden renderer needs a second WebGL context, worker-side state and tile memory during preparation, and an idle controller owns one map again. Read the active map from `navigation.map` and rebind on `activechange`, which fires only for Jump.

Use the factory for style configuration, runtime images, custom layers, sources, markers and controls that each map should have. Keep their authoritative data in the application. MapLibre's built-in hash option in the factory would let a hidden Jump stage update the visible URL, so leave it disabled.

```ts
function bindActive(map: Map) {
  const sub = map.on('moveend', (e) => { if (e.preparedCamera !== 'warmup') updateUrlFrom(map.getCenter(), map.getZoom()); });
  return () => sub.unsubscribe();
}
let unbind = bindActive(navigation.map);
const detach = navigation.onActiveChange((map) => {
  unbind();
  unbind = bindActive(map);
  updateUrlFrom(map.getCenter(), map.getZoom());
});
// On unmount: detach(); unbind(); navigation.destroy();
```

### Interruption

- Touch, scroll, keyboard input or any other camera call ends a Fly where it is; the promise rejects with an `AbortError` and the new motion continues untouched.
- A second Fly started mid-flight continues from the live camera.
- `cancel()`, an `AbortSignal` or `destroy()` stops a Fly at any stage. Aborting during the warm-up restores the original view before the snapshot is removed.
- A style change aborts a Fly at its current pose.
- A transition started from the flight's final `moveend` doesn't cancel the finished one.

## Policy and failure behavior

| Option | Default | Effect |
| --- | --- | --- |
| maxWaitMs | 5000 | Deadline for Jump readiness and handoff, and for the Fly warm-up. A warm-up that runs out of time flies anyway; the gate then holds within `maxHoldMs` and reports forced frames. |
| maxHoldMs | 2000 | Total time one Fly may wait for coverage. Once spent, the flight continues natively and counts the frames in `forcedAdvances`. |
| holdMs | 10000 | Lifetime of a prepared handle before playback. |
| readiness | idle | Jump: wait for a fresh MapLibre idle event, including fade and placement. Select render for continuously repainting styles. |
| acceptFrame(map, view) | omitted | Jump: optional synchronous content check at the destination (`view` is `'destination'`). |

**Result.** `play()`, `flyTo()` and `jumpTo()` resolve to:

| Field | Meaning |
| --- | --- |
| mode | `jump`, `flight`, or `instant` when MapLibre itself would not animate (reduced motion, `animate: false`, an exceeded `maxDuration`) and the plugin ran native `flyTo`. |
| durationMs | Flight duration as MapLibre resolves it (speed, curve and screenSpeed when `duration` is omitted). |
| clickToMotionMs | From the `flyTo` or `play` call to the first camera move. |
| stretch | Visible motion time divided by `durationMs`. |
| heldMs | Total time the flight waited for coverage. |
| forcedAdvances | Frames that advanced without coverage after `maxHoldMs` was spent. Nonzero means the user may have seen background. |
| samplesReady | Traced poses for a flight; 0 otherwise. |
| preparationMs | Time spent in `prepare`. |

**Events** (values in `event.detail`): `flightprogress {k}` on every flight frame, `flighthold {heldMs, forced}` when a hold ends, and `activechange {map, previous}` after a Jump.

**Reduced motion.** Fly behaves exactly like MapLibre's `flyTo` under the same settings, including the `reduceMotion` map option and the operating-system preference.

### Migration from 0.2.0

- MapLibre GL JS 6.21 or later is required (older releases don't draw cached ancestors in place of a loading tile, so the coverage gate's promise wouldn't hold). An older map makes the constructor throw a `RangeError`.
- Remove `flightWaitMs` and `syncCameraDuringPlayback`. Passing either now throws a `TypeError`.
- Replace `preparationprogress` and `flightframe` listeners with `flightprogress` and `flighthold`.
- A Fly no longer fires `activechange` and no longer replaces `navigation.map`; only a Jump does.
- `acceptFrame` runs only for a Jump destination.
- The PNG frame recording, its 64 MiB budget and the canvas-only demo mode are gone.

## How a Fly works

1. **Probe.** A persistent hidden map with an empty style and the live map's size, zoom and pitch limits, bounds and projection runs the same `flyTo` to read MapLibre's duration and to detect instant cases. It then steps through the arc synchronously with `map.redraw()` and records each pose with the tiles that would cover it, per tiled source (vector and raster; not image, video, canvas or `raster-dem`).
2. **Warm-up.** If any pose has neither its tiles nor an ancestor up to 10 levels coarser in memory, the plugin freezes a snapshot of the current view, moves the live camera to two levels above the route's apex zoom (or at most eight levels above a deeper pose, within MapLibre's placeholder reach) until every pose is covered, returns to the start and removes the snapshot.
3. **Gated flight.** Native `flyTo` runs with an easing on a virtual clock. The clock advances only while every traced pose up to the next frame is covered, so a late tile slows the flight instead of showing background. The final traced pose is applied at the end, so a resize mid-flight doesn't shift the endpoint.

**What "no holes" means.** Every ideal tile of every pose, or an ancestor within MapLibre's placeholder range, holds data in the live map's memory. Tiles MapLibre has evicted from its cache don't count. If coverage can't be reached within `maxHoldMs`, `forcedAdvances` says so. Empty vector tiles (a provider-level 404 that MapLibre treats as empty data) and deliberately transparent layers are not detected. The demo turns HTTP tile errors into source errors through a protocol handler.

## Reproduce the tests

```sh
npm ci
npx playwright install chromium
npm test
npm run mutation-guard
OPENFREEMAP_LIVE=1 npm test
```

The default suite uses synthetic local vector and raster tiles with controllable latency and no-store responses, samples every rendered frame for background holes, and takes screenshots during each flight. `npm run mutation-guard` checks that disabling the gate or the warm-up, hiding the snapshot, skipping the final pose or ignoring style changes makes the suite fail. The opt-in test contacts OpenFreeMap, runs a real jump and a real flight, and checks that symbols are rendered at both destinations. CHROMIUM_PATH selects an installed Chromium binary. OPENFREEMAP_CURL=1 routes the live test’s OpenFreeMap requests through the system curl client for environments that require a proxy. MAPLIBRE_DIST points the local server at another installed v6 distribution for compatibility testing. `demo/bench.html` (or `node demo/export.mjs --bench` for a standalone page) measures real devices; see BENCHMARK.md.

Build the npm archive with npm pack. Rebuild the standalone demo with npm run build followed by node demo/export.mjs.

## References

- [MapLibre GL JS releases](https://github.com/maplibre/maplibre-gl-js/releases/tag/v6.21.0)
- [MapLibre camera implementation used for the compatibility check](https://github.com/maplibre/maplibre-gl-js/blob/v6.21.0/src/ui/camera.ts)
- [MapLibre map events](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/)
- [Discussion of public tile prefetch and renderer cache ownership](https://github.com/maplibre/maplibre-gl-js/issues/7542)
- [AbelVM/maplibre-preload](https://github.com/AbelVM/maplibre-preload)
- [OpenFreeMap](https://openfreemap.org/)
