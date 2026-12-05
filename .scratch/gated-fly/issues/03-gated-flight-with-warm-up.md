# 03: Gated native flight with warm-up, no holes, motion within 1 s

**What to build:** an animated `flyTo` that traces the route on the probe, warms coarse tiles behind a frozen snapshot, and flies the live map natively with the coverage gate and a bounded hold. It reports `clickToMotionMs`, `stretch`, `heldMs` and `forcedAdvances`, and fires `flightprogress` and `flighthold`. The visible Map instance never changes.

**Blocked by:** 02

**Status:** ready-for-agent

- [ ] Cold fixture flight (160 ms tiles, 720x540 and 390x844): 0 visible hole frames, click to motion ≤ 1000 ms at 720x540.
- [ ] The final camera equals a native `flyTo` endpoint, including offset, padding, bearing and pitch, and an antimeridian route.
- [ ] One visible WebGL renderer for the whole Fly (plus the empty-style probe), and the same Map object before and after.
- [ ] Warm-up movement events carry `{preparedCamera: 'warmup'}`, and the snapshot is gone after motion starts.
- [ ] With an unreachable tile source, the flight holds at most `maxHoldMs` per stall, completes, and reports `forcedAdvances > 0`.
