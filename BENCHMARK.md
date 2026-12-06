# Prepared Camera measurements

The audit tables were measured with 0.3.0 on 5 December 2026; 0.4.0 changes how the plugin attaches, not the flight, and the benchmark below was rerun with 0.4.0 (including the warm-run fix) on 6 December 2026. Unless a row says otherwise, everything below ran in one Linux container: Chromium with SwiftShader (software WebGL2), MapLibre GL JS 6.21.0, plugin defaults. Software rendering is slower and steadier than a GPU, so these numbers describe CI behaviour, not phones. **No real-device results exist yet**; the last section explains how to produce them.

## CI: local fixture, cold cache

The fixture server serves PBF and PNG tiles with `no-store` caching and a 160 ms delay per request. The map background is magenta, so any uncovered pixel is visible. The harness samples the live canvas on every MapLibre render (and the warm-up snapshot while it's shown) and takes a `page.screenshot` of the map every 120 ms. Germersheim to Berlin, 1.6 s requested duration, 720 x 540 unless noted. Source: `tests/audit.spec.mjs`, `tests/gated-fly.spec.mjs`.

| Run | Rendered frames with holes | Screenshots with magenta / blank | Click to first move | Stretch |
| --- | ---: | ---: | ---: | ---: |
| Native `flyTo` (reference) | 55 of 99 | 3 / 1 of 7 | 44 ms | 1.10 |
| Prepared, vector | 0 of 113 | 0 / 0 of 8 | 360 ms | 0.99 |
| Prepared, raster | 0 of 112 | 0 / 0 of 7 | 357 ms | 1.00 |
| Prepared, 390 x 844 viewport | 0 of 114 | 0 / 0 of 9 | 340 ms | 1.11 |

Stretch is visible motion time divided by the requested duration. "Click to first move" includes measuring MapLibre's duration, tracing the route and the warm-up.

**Bounded holds.** With every tile request for one route aborted and `maxHoldMs: 400`, the flight held for exactly 400 ms, then continued natively and reported `forcedAdvances: 48`, so the result tells the app the user may have seen background. Total time 1.55 s for a 0.8 s flight.

## CI: benchmark page on the fixture

`demo/bench.html` on fixture tiles (default durations, so MapLibre picks each length). Cold uses a new map with cache-busted tile URLs; warm repeats the flight on the same map. Missed frames are `move` intervals longer than 1.5 display refreshes.

| Route | Run | Click to motion | Duration | Stretch | Held | Forced | Frames | Missed | Peak JS heap |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| short | cold | 365 ms | 1761 ms | 0.99 | 0 | 0 | 106 | 0 | 10.5 MiB |
| short | warm | 150 ms | 1761 ms | 1.00 | 0 | 0 | 107 | 0 | 11.5 MiB |
| medium | cold | 416 ms | 4465 ms | 1.00 | 0 | 0 | 268 | 1 | 17.7 MiB |
| medium | warm | 200 ms | 4465 ms | 1.00 | 0 | 0 | 268 | 1 | 18.6 MiB |
| long | cold | 483 ms | 5377 ms | 1.00 | 0 | 0 | 322 | 1 | 26.7 MiB |
| long | warm | 233 ms | 5409 ms | 1.00 | 0 | 0 | 325 | 2 | 28.6 MiB |
| pitched | cold | 433 ms | 5686 ms | 1.00 | 0 | 0 | 342 | 2 | 29.7 MiB |
| pitched | warm | 383 ms | 5686 ms | 1.00 | 0 | 0 | 342 | 0 | 34.1 MiB |
| globe | cold | 465 ms | 6914 ms | 1.00 | 0 | 0 | 415 | 1 | 36.2 MiB |
| globe | warm | 399 ms | 6862 ms | 1.00 | 0 | 0 | 412 | 1 | 36.5 MiB |

**Warm runs re-touch cached coverage.** Before this change a warm run skipped the warm-up whenever every pose was covered at the start (about 66 ms to motion). The coarse tiles providing that coverage sit at the old end of MapLibre's out-of-view cache (30 tiles at 720 x 540), so in about 1 of 10 runs the flight's own tiles evicted one before the camera got there, and the `long` warm row held the full 2000 ms and forced 14 to 18 frames. The warm-up now also visits coverage that rests on tiles outside the start view. 25 consecutive benchmark runs afterwards: no hold and no forced frame on any route, `long` warm at 167 to 233 ms to motion. `tests/gated-fly.spec.mjs` reproduces the old stall deterministically with `maxTileCacheSize: 20`.

The heap figure is `performance.memory` (Chromium only) and grows across routes because the page runs them in sequence; it excludes GPU memory.

## Live OpenFreeMap, one run

`OPENFREEMAP_LIVE=1 npx playwright test tests/openfreemap.spec.mjs`, plugin defaults, Germersheim to Berlin at zoom 11 over 1.6 s: 538 ms to motion, stretch 1.02, 0 ms held, 0 forced advances, 22 symbols rendered at Berlin. Requests went through this environment's HTTP proxy, so this is a functional check, not a latency estimate.

## Compared with 0.2.0

Measured in the same container during the 0.2.0 review: 13 to 15.5 s before any motion at 720 x 540 (11 s with a warm cache), a `RangeError` after 32.8 s at 1440 x 900 at 2x, and 37.8 s with 54 MiB of PNG frames at 390 x 844 at 3x. 0.3.0 records no frames and keeps one visible renderer, plus a hidden probe map with an empty style.

## Compatibility

The suite passes on MapLibre GL JS 6.21.0. Releases 6.0.0 to 6.20.0 draw a loading tile's ancestor from the out-of-view cache only after the tile itself has finished, so the warm-up's coarse tiles would not fill in, and a 6.15.0 run showed holes in 56 of 113 frames with the gate reporting full coverage. The plugin therefore refuses maps older than 6.21 when it is installed (`RangeError`), and the peer dependency is `^6.21.0`. Firefox and Safari haven't been run.

## What "no holes" means here

Every ideal tile of every traced pose, or an ancestor within MapLibre's placeholder range, holds data in the live map's memory before the flight reaches that pose. Lower-detail tiles from coarser zoom levels do appear briefly. The fixture has content everywhere, so the per-frame check is exhaustive there. On a public basemap, valid empty tiles, oceans and transparent layers can't be told apart from a hole without knowing the data; the demo turns HTTP tile errors into source errors through a protocol handler.

## Real devices

Run the benchmark on each device, cold (fresh page load) and as delivered:

- **Desktop GPU:** `npm run build && npm run demo`, open `http://127.0.0.1:4177/demo/bench.html`, choose OpenFreeMap (or **Offline slow tiles** to take the network out of the measurement), select **Run benchmark**, then **Copy JSON**.
- **Android (Chrome) and iPhone (Safari 16.4 or later):** `npm run build && node demo/export.mjs --bench`, host `Prepared-Camera-Benchmark.html` on any static server reachable from the phone (or open it from local storage), and run it there. Read the table on the page, or attach Chrome remote debugging (`chrome://inspect`) or Safari Web Inspector to read `console.table`.

Targets for the device runs: under 1 s to motion, stretch at most 1.5, `forcedAdvances` 0. Record the device, browser version, network and whether it was the first load.
