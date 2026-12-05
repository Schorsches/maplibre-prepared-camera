# 06: Jump never strands or rewinds the user

**What to build:** keep 0.2.0's stage-and-swap Jump, with three fixes:
- A lost graphics context before reveal restores the origin.
- An origin resize resizes the stage instead of cancelling a held Jump.
- Nothing reverts after reveal.

**Blocked by:** 01

**Status:** done

- [x] A forced context loss on the stage before reveal leaves the origin interactive with a live context.
- [x] A viewport resize between `prepare` and `play` still completes the Jump, with 0 hole frames.
- [x] An error injected after reveal keeps the revealed map.

Also: origin `move` events that leave the camera unchanged (MapLibre fires them on resize) no longer cancel; a resize still cancels a prepared Fly, whose trace is sized for the old viewport. The dead revert-after-swap branch in `#abort` is gone.
