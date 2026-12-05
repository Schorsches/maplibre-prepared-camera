# 01: Tests that see what the user sees

**What to build:** a Playwright harness on the fixture server that fails whenever a user would see a hole, a blank or frozen map, wrong pacing, or a wrong endpoint during a Fly. It samples holes on every render from the live canvas, and from the warm-up snapshot while that's shown. It takes screenshots at the start, middle and end. It records click-to-first-move and stretch, and ships a mutation-guard script. Recording-specific 0.2.0 tests are marked for removal, but stay green until ticket 05.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A shared helper reports `{renders, framesWithHoles, clickToMotionMs, stretch, endCamera, canvases}` for any Fly call.
- [ ] Against today's plain native `flyTo` on cold tiles, the helper reports holes (proves it can fail).
- [ ] A screenshot-based check detects a hidden or blank map (verified with a deliberately broken build).
- [ ] The mutation-guard script runs the suite against patched builds and fails if any mutant survives.
