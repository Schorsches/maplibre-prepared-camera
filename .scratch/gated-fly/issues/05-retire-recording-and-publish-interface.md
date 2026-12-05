# 05: Retire PNG recording and publish the 0.3.0 interface

**What to build:**
- Remove the recorded-frames Fly, `flightWaitMs`, `syncCameraDuringPlayback`, `preparationprogress` and `flightframe`.
- `prepare({kind: 'fly'})` traces only, and its `play()` runs the gated flight.
- `activechange` is dispatched only for Jump.
- Update the types and the README migration notes, and bump to 0.3.0.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] No PNG encoding or second map during any Fly (asserted through the canvas count and the absence of an overlay).
- [ ] A prepared Fly played within the hold window starts faster than an unprepared one.
- [ ] The README documents the interface, the events, the result fields and the migration from 0.2.0.
