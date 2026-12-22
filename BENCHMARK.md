# Prepared Camera measurements

The audit tables were measured with 0.3.0 on 5 December 2026; 0.4.0 changes how the plugin attaches, not the flight, and the benchmark below was rerun with 0.7.0 on 22 December 2026. Unless a row says otherwise, everything below ran in one Linux container: Chromium with SwiftShader (software WebGL2), MapLibre GL JS 6.21.0, plugin defaults. Software rendering is slower and steadier than a GPU, so these numbers describe CI behaviour, not phones. The last section has the first results from a real phone and explains how to add more.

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
| short | cold | 364 ms | 1761 ms | 1.11 | 0 | 0 | 118 | 0 | 11.1 MiB |
| short | warm | 100 ms | 1761 ms | 1.11 | 0 | 0 | 118 | 0 | 12.1 MiB |
| medium | cold | 416 ms | 4466 ms | 1.04 | 0 | 0 | 280 | 0 | 18.2 MiB |
| medium | warm | 150 ms | 4466 ms | 1.04 | 0 | 0 | 280 | 0 | 25.7 MiB |
| long | cold | 399 ms | 5377 ms | 1.04 | 0 | 0 | 335 | 0 | 28.0 MiB |
| long | warm | 133 ms | 5377 ms | 1.04 | 0 | 0 | 335 | 0 | 29.3 MiB |
| pitched | cold | 447 ms | 5686 ms | 1.03 | 0 | 0 | 353 | 0 | 34.5 MiB |
| pitched | warm | 333 ms | 5686 ms | 1.03 | 0 | 0 | 353 | 0 | 36.3 MiB |
| globe | cold | 521 ms | 6862 ms | 1.03 | 0 | 0 | 424 | 0 | 35.9 MiB |
| globe | warm | 398 ms | 6862 ms | 1.03 | 0 | 0 | 424 | 0 | 37.6 MiB |

Medians of 10 runs with 0.7.0 on 22 December 2026, two at a time. No run held or forced a frame on any route; click to motion ranged from 348 to 565 ms cold and 83 to 417 ms warm. Stretch is above 1 because of the soft start, which adds about 0.2 s to every flight (0.6.0: 0.99 to 1.00).

## Emulated phone on a slow link

Chromium phone emulation (390 x 844 at device pixel ratio 3, touch), CPU throttled 4x, network throttled to 400 ms latency and 200 KB/s, live OpenFreeMap tiles, the demo's Germersheim to Berlin flight and back, 4 flights in a row. This is an emulation in the same container, not a real device.

| Version | Click to motion | Held | Forced frames | Lowest speed |
| --- | ---: | ---: | ---: | ---: |
| 0.4.0 | 7.2 to 10.3 s | 2023 to 2075 ms on every flight | 21 to 34 | stopped |
| 0.5.0 | 0.8 to 14.8 s (first flight longest) | 0 | 0 | native pace throughout |
| 0.6.0 | 1.0 to 15.3 s (first flight longest) | 0 | 0 | native pace throughout |
| 0.7.0 | 0.7 to 14.2 s | 0 | 0 | native pace throughout |

The emulation renders about 10 frames per second. Below 20 the flight's clock runs slower than real time instead of skipping ahead, so these flights take longer than asked: stretch 1.7 with 0.6.0 and 1.8 to 2.2 with 0.7.0.

In 0.4.0 the warm-up's coarse tiles (an OpenFreeMap z3 tile is about 550 KB) took 21 to 28 s to load, so the 5 s warm-up deadline cancelled them and the flight stopped dead mid-route. 0.5.0 waits for the route behind the frozen view (up to `maxPrepareMs`, 15 s), warms one level above the apex instead of two, and slows down smoothly instead of stopping if a tile is still late.

**Warm runs re-touch cached coverage.** Before this change a warm run skipped the warm-up whenever every pose was covered at the start (about 66 ms to motion). The coarse tiles providing that coverage sit at the old end of MapLibre's out-of-view cache (30 tiles at 720 x 540), so in about 1 of 10 runs the flight's own tiles evicted one before the camera got there, and the `long` warm row held the full 2000 ms and forced 14 to 18 frames. The warm-up now also visits coverage that rests on tiles outside the start view. 25 consecutive benchmark runs afterwards: no hold and no forced frame on any route, `long` warm at 167 to 233 ms to motion. `tests/gated-fly.spec.mjs` reproduces the old stall deterministically with `maxTileCacheSize: 26`.

The heap figure is `performance.memory` (Chromium only) and grows across routes because the page runs them in sequence; it excludes GPU memory.

## Live OpenFreeMap, one run

`OPENFREEMAP_LIVE=1 npx playwright test tests/openfreemap.spec.mjs`, plugin defaults, Germersheim to Berlin at zoom 11 over 1.6 s: 538 ms to motion, stretch 1.02, 0 ms held, 0 forced advances, 22 symbols rendered at Berlin. Requests went through this environment's HTTP proxy, so this is a functional check, not a latency estimate.

## Compared with 0.2.0

Measured in the same container during the 0.2.0 review: 13 to 15.5 s before any motion at 720 x 540 (11 s with a warm cache), a `RangeError` after 32.8 s at 1440 x 900 at 2x, and 37.8 s with 54 MiB of PNG frames at 390 x 844 at 3x. 0.3.0 records no frames and keeps one visible renderer, plus a hidden probe map with an empty style.

## Compatibility

The suite passes on MapLibre GL JS 6.21.0 and 6.23.1. Releases 6.0.0 to 6.20.0 draw a loading tile's ancestor from the out-of-view cache only after the tile itself has finished, so the warm-up's coarse tiles would not fill in, and a 6.15.0 run showed holes in 56 of 113 frames with the gate reporting full coverage. On maps older than 6.21 the plugin therefore warns once and leaves every move native. Firefox and Safari haven't been run.

## What "no holes" means here

Every ideal tile of every traced pose, or an ancestor within MapLibre's placeholder range, holds data in the live map's memory before the flight reaches that pose. Lower-detail tiles from coarser zoom levels do appear briefly. The fixture has content everywhere, so the per-frame check is exhaustive there. On a public basemap, valid empty tiles, oceans and transparent layers can't be told apart from a hole without knowing the data; the demo turns HTTP tile errors into source errors through a protocol handler.

## Real devices

Pixel 9 Pro XL, Chrome, Wi-Fi, 0.7.0, live OpenFreeMap tiles, 22 December 2026. The demo's moves, one run each, in this order, with 1.6 s requested per flight. The numbers are the demo's status line.

| Move | Click to motion | Stretch | Slowed down | Uncovered frames reported |
| --- | ---: | ---: | --- | ---: |
| Fly, Germersheim to Berlin | 485 ms | 1.11 | no | 0 |
| Fly, Berlin to Brussels | 385 ms | 1.11 | no | 0 |
| Jump, Brussels to Germersheim | 624 ms until the destination was drawn | | | |

The stretch is the soft start (up to 0.2 s of 1.6 s). Both flights meet the targets below. With an earlier version, the same person reported a flight on this demo that stood still for 2015 ms and moved 13 frames without coverage (stretch 2.26). This is a single session on a fast connection; a mobile network, an iPhone and the full benchmark page are still untested.

Run the benchmark on each device, cold (fresh page load) and as delivered:

- **Desktop GPU:** `npm run build && npm run demo`, open `http://127.0.0.1:4177/demo/bench.html`, choose OpenFreeMap (or **Offline slow tiles** to take the network out of the measurement), select **Run benchmark**, then **Copy JSON**.
- **Android (Chrome) and iPhone (Safari 16.4 or later):** `npm run build && node demo/export.mjs --bench`, host `Prepared-Camera-Benchmark.html` on any static server reachable from the phone (or open it from local storage), and run it there. Read the table on the page, or attach Chrome remote debugging (`chrome://inspect`) or Safari Web Inspector to read `console.table`.

Targets for the device runs: under 1 s to motion, stretch at most 1.5, `forcedAdvances` 0. Record the device, browser version, network and whether it was the first load.
