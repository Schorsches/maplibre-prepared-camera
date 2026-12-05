# Spec: Prepared Camera 0.3.0, a gated native Fly

Status: ready-for-agent. Sources: the 0.2.0 review (verdict HOLD), research note `docs/research/maplibre6-fly-coverage.md`, and the prototype on branch `prototype/gated-fly` (`prototypes/gated-fly/RESULTS.md`, verdict GO).

## Problem Statement

A user selecting a destination expects the map to fly there at once and stay legible on the way. In 0.2.0, Fly waits 11 to 38 s before any motion and fails outright on high-density screens. Its standalone demo cuts back to the start when the user touches the map. Plain MapLibre `flyTo` starts at once but shows background holes on cold tiles. Neither meets the product requirement: a visible flight along MapLibre's native arc, with tile coverage throughout, starting within 1 s.

## Solution

Fly runs MapLibre's own `flyTo` on the one visible map, with three additions:
- A hidden probe map with an empty style traces the route ahead of the camera.
- A brief warm-up, hidden behind a frozen snapshot of the current view, loads coarse tiles for the whole route into the live map's memory, so MapLibre always has a lower-detail placeholder.
- A coverage gate slows the flight only if a pose would still show background.

Lower-detail placeholders may appear briefly; background never does. Jump keeps the 0.2.0 stage-and-swap behaviour, hardened. The visible map stays the same object during a Fly.

## User Stories

1. As a map user, I want Fly to start moving within 1 s of my click on a cold cache, so that the map feels responsive.
2. As a map user, I want no background holes in any frame of a Fly, so that the map stays legible.
3. As a map user, I accept lower-detail tiles from coarser zoom levels during the flight, so that motion isn't delayed for full detail.
4. As a map user, I want the flight to follow MapLibre's native arc and easing, so that it matches the rest of the map's motion.
5. As a map user, I want the flight to slow down rather than jump if tiles are late, so that I never see a cut.
6. As a map user, I want to stop the flight by touching, scrolling or using the keyboard, and have the map stay exactly where it was, so that I keep control.
7. As a map user, I want a second Fly started mid-flight to continue from where the camera is, so that nothing snaps back.
8. As a map user who prefers reduced motion, I want Fly to behave exactly like MapLibre's `flyTo` under the same setting, so that my preference is respected.
9. As a map user on a phone, I want Fly to work at high pixel density without image budgets, so that it never fails for lack of memory.
10. As a map user, I want the camera to finish exactly at the destination, including offset and padding, so that the target is where I expect.
11. As an app developer, I want `flyTo(options, signal)` to accept MapLibre's `FlyToOptions` unchanged, so that adoption is a one-line change.
12. As an app developer, I want the default duration to match MapLibre's own (speed, curve, screenSpeed), so that omitting `duration` behaves natively.
13. As an app developer, I want the visible Map instance to stay the same during a Fly, so that markers, popups, controls and listeners keep working.
14. As an app developer, I want MapLibre's normal movement events during a Fly, and to be able to tell warm-up moves apart through event data, so that URL sync and analytics stay correct.
15. As an app developer, I want a result with click-to-motion time, duration, stretch and held time, so that I can monitor real-world behaviour.
16. As an app developer, I want `flighthold` and `flightprogress` events, so that I can show progress or log stalls.
17. As an app developer, I want a bounded hold (`maxHoldMs`, a total budget per flight, default 2000), after which the flight proceeds natively and reports it, so that a broken tile source can't freeze the camera.
18. As an app developer, I want `cancel()`, an `AbortSignal` and `destroy()` to stop a Fly at any stage without leaving snapshots, listeners or probe maps behind.
19. As an app developer, I want aborting during warm-up to restore the original view before the snapshot is removed, so that the user never sees warm-up camera moves.
20. As an app developer, I want `prepare({kind: 'fly'})` to do the tracing ahead of confirmation, so that a confirmed Fly starts even sooner.
21. As an app developer, I want Jump to keep revealing a fully rendered destination, so that 0.2.0's working behaviour is preserved.
22. As an app developer, I want a lost graphics context during Jump preparation to restore the original map, so that the user isn't left with a dead canvas.
23. As an app developer, I want a resize, such as a soft keyboard closing, not to cancel a prepared Jump, so that search-result flows work on phones.
24. As an app developer, I want nothing to revert to the origin after a Jump has been revealed, so that the user never sees a backward cut.
25. As a maintainer, I want tests that fail when the user would see a hole, a blank screen, a freeze or wrong pacing, so that a false pass is impossible.
26. As a maintainer, I want a benchmark script for real devices (cold and warm), so that latency and stretch are measured outside software rendering.
27. As a maintainer, I want the demo and the live OpenFreeMap test to run on plugin defaults, so that published numbers describe what ships.

## Implementation Decisions

**Modules (deep, behind `PreparedCamera`):**
- **Probe:** a persistent hidden map with an empty style, the live map's size and no interaction, created lazily. It measures native duration, detects instant cases, and traces poses with their covering tiles.
- **Coverage registry:** subscribes to the live map's `dataloading` and `data` events from construction, and keeps `Tile` references per source key. It answers "is this ideal tile, or an ancestor within 10 levels and at or above the source's minzoom, holding data?"
- **Warm-up:** freezes a snapshot of the current canvas above the map, jumps the live camera to the route's apex zoom minus 2 until every traced pose is covered, returns to the origin, then removes the snapshot. Its movement events carry `{preparedCamera: 'warmup'}`.
- **Gated flight:** native `flyTo` with a huge duration and an easing driven by a virtual clock. The clock advances only while the traced poses between the current and candidate progress are covered. At the end: `stop()`, then `jumpTo` to the traced final pose.
- **Jump:** the 0.2.0 stage-and-swap, with its readiness gate.

**Decisions from the prototype:**
- *Duration.* The native default duration comes from two later easing calls on the probe: `D = (now_b - now_a) / (t_b - t_a)`. If the probe's `flyTo` ends synchronously, MapLibre would not animate (reduced motion, `animate: false`, `maxDuration`), and the live map just calls native `flyTo`.
- *Trace density.* `N = clamp(round(D / 100), 8, 48)` stepping-trace poses, stepped synchronously with `map.redraw()` (one task, not one frame per pose). Each records `coveringTiles` per tiled source, with the source's own `tileSize`, `minzoom`, `maxzoom`, `roundZoom`, `reparseOverscaled` and `calculateTileZoom`. The live eased progress trails the probe's, and the gate holds while a needed pose isn't traced yet.
- *Sources considered.* Only tiled sources: no image, video or canvas, and no `raster-dem` in 0.3.0. A source referenced only by layers that are hidden or out of their zoom range at a pose is skipped for that pose.
- *Gate predicate (prototype, trimmed):*

  ```ts
  covered(sourceId, id, minzoom) {
    if (has(sourceId, id.key)) return true;
    for (let z = id.overscaledZ - 1; z >= Math.max(id.overscaledZ - 10, minzoom); z--)
      if (has(sourceId, id.scaledTo(z).key)) return true;
    return false;
  } // has(): the Tile from the last data/dataloading event for that key reports hasData()
  ```

**Public interface (0.3.0):**
- `flyTo(options: FlyToOptions, signal?)` returns `{mode: 'flight' | 'instant', durationMs, clickToMotionMs, stretch, heldMs, forcedAdvances}`.
- `prepare({kind: 'fly'})` traces only. `play()` warms up and flies.
- New options: `maxHoldMs` (total hold budget per flight, default 2000). `maxWaitMs` keeps covering Jump readiness and warm-up.
- Removed: `flightWaitMs`, `syncCameraDuringPlayback`, PNG recording and its byte budget.
- `activechange` fires only for Jump.
- New events: `flightprogress {k}` and `flighthold {heldMs}`. `preparationprogress` and `flightframe` are removed.

**Interruption:**
- User input or an external camera change ends the Fly natively at its current pose.
- During warm-up, abort restores the origin camera before removing the snapshot.
- A new request continues from the live camera.
- `destroy()` releases the probe, listeners and snapshot.

**Jump hardening:**
- A lost graphics context is treated as an error, so the origin is restored before reveal.
- A resize of the origin resizes the stage instead of cancelling.
- Nothing reverts after reveal.

## Testing Decisions

- **Seam:** a single seam, the public `PreparedCamera` interface, driven in Chromium against the local fixture server (delayed `no-store` tiles, magenta background). No tests of internal modules.
- **A good test** asserts what the user sees and what the app receives:
  - Visible holes sampled from the live canvas on every render, and from the snapshot while it's shown.
  - `page.screenshot` at the start, middle and end, and after warm-up.
  - Timing: click to first `move`, and stretch.
  - Final camera, Map identity, live WebGL canvas count, and events.
- **Expected values** come from independent sources: a native `flyTo` of the same options for duration and arc parity, and literals for budgets.
- **Mutation guard:** a scripted check that disabling the gate or the warm-up, or hiding the snapshot, makes the suite fail.
- **Prior art:** the 0.2.0 hole-sampling harness and fixture server, and the prototype measurement script.
- **CI budgets** (fixture, 160 ms tiles, SwiftShader, 720x540): click to motion ≤ 1000 ms for a 1.6 s flight, 0 visible hole frames, one visible WebGL renderer (the empty-style probe is the only other context). Real-device latency and stretch are measured by the benchmark script, not asserted in CI.

## Out of Scope

- Byte prefetching (no measurable effect in the prototype). It may come back for sharpness.
- Terrain (`raster-dem`) coverage.
- Detecting holes from empty vector tiles (a provider-level 404 that MapLibre treats as empty data).
- A public prefetch API upstream.
- A Firefox or Safari support statement before the benchmark runs.

## Further Notes

- The gate relies on MapLibre's placeholder rule (`maxUnderzooming = 10`, ancestors in memory) and the `Tile` reference in `data` events. Every supported MapLibre version must pass the suite (`MAPLIBRE_DIST`). Only 6.21.0 retains cached ancestors as placeholders, so 0.3.0 supports 6.21+ and refuses older maps at construction.
- The prototype branch `prototype/gated-fly` holds the throwaway code and measurements.
