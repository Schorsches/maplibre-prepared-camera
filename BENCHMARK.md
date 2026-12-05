# Prepared Camera 0.2.0 verification

Test date: 5 December 2026. Runtime: Chromium 143 with SwiftShader WebGL2 on Linux. The mobile-sized tests use a 390 × 844 CSS-pixel browser viewport. The embedded map occupies part of that viewport. Physical Android GPU memory, battery use, Firefox and Safari were outside this run.

## Cold-cache frame coverage

The fixture server serves real PBF and PNG tiles with no-store caching and a 160 ms delay per request. A magenta map background identifies uncovered pixels. The tiles contain green land and contrasting roads. Tests check the full image of **each frame actually presented** for transparency or visible magenta. They also check that the land color covers more than half of each image, the presentation surface matches the WebGL canvas, and the live canvas is masked during playback.

| One-second flight from Germersheim to Berlin | Vector fixture | Raster fixture |
| --- | ---: | ---: |
| Prepared positions, including endpoints | 31 | 31 |
| Distinct displayed images | 31 | 31 |
| Pixel observations, all frames combined | 5,506,592 | 5,506,592 |
| Missing pixel observations | 0 | 0 |

An additional comparison used the same route and a 1.2-second animation. In one MapLibre 6.21.0 run, 45 of 74 native rendered frames showed background at all 35 probe positions. The prepared animation displayed 37 images and the full-pixel check found zero gaps. The native comparison samples render callbacks. Frame counts and timings depend on scheduling and hardware.

Preparation in the controlled one-second flight took about four seconds for vectors and six seconds for raster tiles in a 6.21.0 run. Preparation keeps the origin visible and can start before navigation is confirmed.

## Compatibility and failure cases

The 19 controlled checks cover native arc and offset geometry, antimeridian travel, reduced motion, mutable options, handle expiry, supersession, user gestures, timeout, disposal, custom protocols, globe projection, continuously repainting styles, source failure, and preserving the visible origin after a failed handoff. The checked HTTP transport in the demo also tests that a missing vector tile rejects a flight before playback.

The suite passed against the browser distributions of MapLibre GL JS 6.0.0, 6.15.0 and 6.21.0. The optional live test and exported HTML use 6.21.0. Only these versions were individually exercised.

## What coverage means here

The fixture has known content everywhere and allows an exhaustive per-pixel check. A public vector basemap can contain valid empty source layers, oceans and intentionally transparent content. Live tests verify real motion, symbols and error handling. They do not provide independent ground truth for every tile in a third-party dataset. The demo checks HTTP tile status, and applications can supply an acceptFrame predicate for their own data.

## Downloadable OpenFreeMap demo

The exported HTML was opened as a local file in Chromium. With the default Prepared camera, the tester clicked Fly for the default destination, Berlin, from Germersheim. It recorded the actual presentation canvas at each draw. All 49 images had distinct thumbnail hashes and the interval from the first draw to the last was 1,599 ms for a requested 1,600 ms flight. Preparation in this run took 25.7 seconds. CDN and OpenFreeMap resources were retrieved through the environment’s HTTP proxy with a per-run request cache. This is a functional integration measurement, not an estimate of ordinary network latency or of a phone’s frame rate.
