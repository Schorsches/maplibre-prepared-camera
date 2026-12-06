# Prepared Camera 0.4: one line on any existing MapLibre map

## Goal
Adopting the plugin takes one line on the app's own map, with no other code change.

## Decisions
- `preparedCamera(map, options)` adds `map.flyToPC` and `map.jumpToPC` (MapLibre signatures, extra options `prepared` and `maxHoldMs`) and, by default, replaces `map.flyTo` and `map.fitBounds` on the instance.
- `map.jumpTo` is never replaced: MapLibre's `setCenter`, `setZoom` and hash sync call it synchronously.
- The overridden `flyTo` returns the map; AbortError is swallowed (native never rejects); other errors go to the map `error` event; `prepared: false` runs native for one call.
- App `eventData` is merged into flight movement events, tagged `preparedCamera: 'flight' | 'jump'`. Warm-up movement is silent.
- Jump is a snapshot jump on the same map: freeze an interactive snapshot, set `aria-busy`, jump natively behind it, reveal once rendered. Cancel, timeout, context loss or a failed destination tile restore the origin first. An app camera call takes over without a restore.
- The two-map swap and `activechange` are gone. `new PreparedCamera(host, {createMap})` stays one release as a deprecated shim.
- The demo is one static HTML file with live OpenFreeMap or offline slow tiles generated in the browser.
