# 03: Gated native flight with warm-up, no holes, motion within 1 s

**What to build:** an animated `flyTo` that traces the route on the probe, warms coarse tiles behind a frozen snapshot, and flies the live map natively with the coverage gate and a bounded hold. It reports `clickToMotionMs`, `stretch`, `heldMs` and `forcedAdvances`, and fires `flightprogress` and `flighthold`. The visible Map instance never changes.

**Blocked by:** 02

**Status:** done

- [x] Cold fixture flight (160 ms tiles, 720x540 and 390x844): 0 visible hole frames, click to motion ≤ 1000 ms at 720x540.
- [x] The final camera equals a native `flyTo` endpoint, including offset, padding, bearing and pitch, and an antimeridian route.
- [x] One visible WebGL renderer for the whole Fly (plus the empty-style probe), and the same Map object before and after.
- [x] Warm-up movement events carry `{preparedCamera: 'warmup'}`, and the snapshot is gone after motion starts.
- [x] With an unreachable tile source, the flight waits at most `maxHoldMs` in total, completes, and reports `forcedAdvances > 0`.
