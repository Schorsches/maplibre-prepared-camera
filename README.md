# MapLibre Prepared Camera

A TypeScript plugin for jumps and flights to a known destination in MapLibre GL JS 6. The current view stays on screen and responds to input while MapLibre renders the destination. A jump reveals that rendered frame. For a flight, it traces MapLibre’s camera arc, renders every view needed for playback and presents those views in order. The current map remains interactive during preparation.

## Try it with OpenFreeMap

Open the supplied **OpenFreeMap-Camera-Demo.html** in a WebGL2-capable browser with internet access. Select **Native** or **Prepared**, choose Berlin or Brussels, and use **Jump** or **Fly**. The first map opens around Germersheim. **Prepare flight** lets you pay the preparation cost before pressing **Fly**. The standalone page loads MapLibre 6.21.0 from jsDelivr and map resources from OpenFreeMap.

For a local comparison, use Node.js 22 or newer and run the following from the source directory.

```sh
npm ci
npm run demo
```

Open [the demo](http://127.0.0.1:4177/). **Use delayed test tiles** switches to an offline, deterministic tile source. Magenta makes missing coverage visible. Use separate page loads when comparing cold runs. Example [raster test with 220 ms delay](http://127.0.0.1:4177/?style=fixture&type=raster&delay=220).

## Install in an application

The archive includes an installable npm tarball. MapLibre is a peer dependency. The plugin ships ESM and TypeScript declarations and has no additional runtime dependencies.

```sh
npm install maplibre-gl@6.21.0 ./maplibre-prepared-camera-0.2.0.tgz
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

Start preparing when a result becomes likely, for example after keyboard focus settles. Play the handle when the user confirms the result. A new request supersedes the old one. Supply an AbortSignal if the search UI has its own lifecycle.

```ts
const intent = new AbortController();
const pending = navigation.prepare({
  kind: 'fly',
  camera: {center: [4.352, 50.847], zoom: 13, duration: 1400}
}, intent.signal);

// On selection
const prepared = await pending;
const {mode, reason, samplesReady, preparationMs} = await prepared.play();
```

Handle rejected preparation promises when starting work in the background. Aborting the signal, calling the handle’s cancel method, or calling navigation.cancel() releases speculative work. A held handle expires after holdMs. Repeated play calls on one handle share a promise. Use navigation.destroy() when unmounting.

### Map identity and application state

**The visible Map instance changes on a successful transition.** Read it from navigation.map. A hidden renderer needs a second WebGL context, worker-side state and tile memory during preparation. During a flight the controller retains the origin for recovery until the destination is ready to take over. An idle controller owns one map. This design works with no-store tiles and keeps decoded tiles, labels and GPU resources in the renderer that displays them.

Use the factory for style configuration, runtime images, custom layers, sources, markers and controls that each map should have. Keep their authoritative data in the application. Cancel outstanding preparation before changing that data. Keep URL hash updates, geolocation watches, analytics and application camera listeners on the active renderer. MapLibre’s built-in hash option in both factories would allow hidden preparation to update the visible URL. The factory should leave it disabled in this integration.

```ts
function bindActive(map: Map) {
  const sub = map.on('moveend', () => updateUrlFrom(map.getCenter(), map.getZoom()));
  return () => sub.unsubscribe();
}
let unbind = bindActive(navigation.map);
const detach = navigation.onActiveChange((map) => {
  unbind();
  unbind = bindActive(map);
  // A prepared jump has already reached its destination at this point.
  updateUrlFrom(map.getCenter(), map.getZoom());
});
// On unmount: detach(); unbind(); navigation.destroy();
```

Use ordinary MapLibre camera methods for gestures, continuous tracking and small moves where tile-loading gaps are acceptable. Prepared navigation suits explicit changes such as a search result, bookmark or tour stop. Applications that require a permanent Map object need an integration change before using this plugin.

## Policy and failure behavior

| Option | Default | Effect |
| --- | --- | --- |
| maxWaitMs | 5000 | Deadline for initial destination readiness, playback admission and destination handoff. |
| flightWaitMs | 120000 | Additional time to prepare the entire flight. Expiry rejects the request while the origin remains visible. |
| syncCameraDuringPlayback | true | Keep live markers and camera listeners synchronized during playback. The canvas-only OpenFreeMap demo selects false to avoid duplicate WebGL drawing. In that mode the live camera moves at handoff. |
| holdMs | 10000 | Lifetime of a prepared handle before playback. |
| readiness | idle | Wait for a fresh MapLibre idle event, including fade and placement. Select render for continuously repainting styles. Both gates also check loaded() and areTilesLoaded(). |
| acceptFrame(map, view) | omitted | Optional synchronous content check at each origin, route and destination viewpoint. |

**Migration from 0.1.0.** Remove routeBudgetMs, routeSamples and onRouteTimeout. The captured frame count replaces the old sparse sampling count in samplesReady. An ordinary animated flyTo either prepares a flight or reports failure. Explicitly instant options and the platform’s reduced-motion preference retain their MapLibre semantics. The demo gives source initialization 45 seconds and full flight preparation four minutes. It automatically offers a return destination after arrival.

## Flight presentation

1. A hidden MapLibre renderer resolves the destination, then traces the native arc at regular positions in time. Native geometry takes account of projection, zoom, pitch, bearing, padding and pixel offsets. The caller’s easing or MapLibre’s default CSS ease determines each sample.
2. The renderer visits those poses in order. At each pose it waits for readiness and the optional content check, copies the map canvas while its WebGL framebuffer is valid, and encodes a lossless PNG. The plugin targets 30 positions per second with at most 241 frames including endpoints. Captures retain up to two million pixels per frame and 64 MiB of compressed data per flight.
3. Playback shows the prepared views over the staged map’s WebGL canvas. With camera synchronization enabled, the real map camera follows the native arc underneath, with DOM markers and controls managed by MapLibre. A short decode queue limits the number of decoded pictures in memory. Slow decoding or painting can extend the requested duration. Every prepared position is presented in order.
4. The destination frame stays visible until the interactive destination has rendered. A source error during playback restores the retained origin. User input cancels speculation or takes control of the active map. Call destroy() to release both renderers.

**Coverage and latency.** A completed render proves that MapLibre has settled the requested resources. Empty successful responses, source extents, deliberately transparent layers and missing features require knowledge of the style or provider to distinguish. The OpenFreeMap demo checks HTTP tile status using a protocol handler so an HTTP 404 is surfaced as a source error. For another service, use its own transport rules and acceptFrame when the product requires specific content. The recorded imagery reflects the style and feature state at preparation time. Cancel prepared handles when those change.

The tradeoff for gap-free playback is time before motion and temporary memory. The plugin emits preparationprogress with ready and total, then flightframe with index and total. Both events carry values in event.detail. A prior prepare() call is available for search results, bookmarks and tours where the destination is known ahead of confirmation.

## Reproduce the tests

```sh
npm ci
npx playwright install chromium
npm test
OPENFREEMAP_LIVE=1 npm test
```

The default suite uses synthetic local vector and raster tiles with controllable latency and no-store responses. The opt-in test contacts OpenFreeMap, runs a real jump and a real flight, and checks that symbols are rendered at both destinations. CHROMIUM_PATH selects an installed Chromium binary. OPENFREEMAP_CURL=1 routes the live test’s OpenFreeMap requests through the system curl client for environments that require a proxy. MAPLIBRE_DIST points the local server at another installed v6 distribution for compatibility testing.

Build the npm archive with npm pack. Rebuild the standalone demo with npm run build followed by node demo/export.mjs.

## References

- [MapLibre GL JS releases](https://github.com/maplibre/maplibre-gl-js/releases/tag/v6.21.0)
- [MapLibre camera implementation used for the compatibility check](https://github.com/maplibre/maplibre-gl-js/blob/v6.21.0/src/ui/camera.ts)
- [MapLibre map events](https://maplibre.org/maplibre-gl-js/docs/API/type-aliases/MapEventType/)
- [Discussion of public tile prefetch and renderer cache ownership](https://github.com/maplibre/maplibre-gl-js/issues/7542)
- [AbelVM/maplibre-preload](https://github.com/AbelVM/maplibre-preload)
- [OpenFreeMap](https://openfreemap.org/)
