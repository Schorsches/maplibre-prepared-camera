# 04: Interruption, overlap and teardown never cut back

**What to build:** Fly lifecycle semantics.
- User input or an external camera move ends the Fly where it is.
- Abort during warm-up restores the origin before removing the snapshot.
- A second Fly continues from the live camera.
- `cancel()`, an `AbortSignal`, `destroy()` and a style change all release listeners, snapshot and timers at every stage.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] A pointerdown mid-flight leaves the camera at the current pose, never the origin.
- [ ] Abort at each stage (probe, trace, warm-up, flight) leaves no snapshot and no extra canvases, with the camera at its pre-warm-up or current pose.
- [ ] An overlapping Fly starts from the live camera and completes with 0 hole frames.
- [ ] A container resize mid-flight doesn't snap back.
