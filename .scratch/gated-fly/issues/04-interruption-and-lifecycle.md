# 04: Interruption, overlap and teardown never cut back

**What to build:** Fly lifecycle semantics.
- User input or an external camera move ends the Fly where it is.
- Abort during warm-up restores the origin before removing the snapshot.
- A second Fly continues from the live camera.
- `cancel()`, an `AbortSignal`, `destroy()` and a style change all release listeners, snapshot and timers at every stage.

**Blocked by:** 03

**Status:** done

- [x] A pointerdown mid-flight leaves the camera at the current pose, never the origin.
- [x] Abort at each stage (probe, trace, warm-up, flight) leaves no snapshot and no extra canvases, with the camera at its pre-warm-up or current pose.
- [x] An overlapping Fly starts from the live camera and completes with 0 hole frames.
- [x] A container resize mid-flight doesn't snap back.

Also covered (tests/fly-lifecycle.spec.mjs): an external `flyTo` takes over (ours rejects, theirs completes), a drag takes over and keeps panning, a style change aborts at the current pose, and `destroy()` during warm-up leaves no canvas, probe or snapshot. The mutation guard now treats a mutant that no longer applies as a failure.
