# PROTOTYPE results: gated native flyTo (throwaway)

Question: can a probe-traced, coverage-gated native `flyTo` on one live map start moving within 1 s of a cold click and render zero holes?

Verdict: **GO.**

## Fixture (delayed `no-store` tiles, magenta background marks holes)

Delay is 160 ms per tile, Chromium with SwiftShader. Each row is one cold run.

| Viewport | Variant | Duration | Click to motion | Warm-up views | Gate holds | Visible frames with holes |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 720x540 | gate and warm-up | 1600 | 614 to 725 ms | 1 | 0 | **0** |
| 720x540 | gate and warm-up | native (4377 ms) | 1199 to 1410 ms | 1 | 0 | **0** |
| 720x540 | no gate, no warm-up | 1600 | 298 ms | 0 | 0 | 5 |
| 390x844@3 | gate and warm-up | 1600 | 1192 to 1493 ms | 1 | 0 | **0** |
| 390x844@3 | no gate, no warm-up | 1600 | 282 ms | 0 | 0 | 8 |

## OpenFreeMap Liberty (live)

| Viewport | Variant | Click to motion | Warm-up views | Gate holds | Stretch |
| --- | --- | ---: | ---: | ---: | ---: |
| 720x540 | gate and warm-up | 866 to 897 ms | 1 | 0 | 1.08 to 1.19 |
| 720x540 | plain native | 290 ms | 0 | n/a | 1.19 |
| 390x844@3 | gate and warm-up | 1914 to 2257 ms | 1 | 0 | 3.6 (renderer-bound, native 3.3) |

For comparison, 0.2.0 needed 13 to 15 s at 720x540 and 37.8 s at 390x844@3. A live style has no hole ground truth, so for live runs the gate's hold and forced counts are the coverage signal.

## What the prototype settled

1. A gate on the *next* pose deadlocks: the live map only loads a pose's tiles when its camera is there. **A warm-up is required.** It snapshots the canvas, loads coarse tiles (the route's lowest zoom minus 2) in one hidden view, returns to the origin, and removes the snapshot.
2. Warm-up is done when every traced pose passes the same predicate the gate uses: each ideal tile, or one of its ancestors at any level, has data in memory. Requiring specific ancestor keys fails for raster sources with tile size 256.
3. The native default duration is `(now_b - now_a) / (t_b - t_a)` over two later easing calls. The first call alone is off by up to 25%.
4. Prefetching bytes made no measurable difference to holes or latency. It's deferred.
5. Tracing 17 steps costs about 300 ms. Fewer steps, or warm-up starting as soon as the apex is known, is the main latency lever left.

Run: `node server.cjs &` then `node measure.cjs fixture|live` (set CHROMIUM_PATH for the repo's Playwright).
