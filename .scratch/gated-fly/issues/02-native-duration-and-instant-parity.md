# 02: Fly matches MapLibre's duration and instant cases

**What to build:** `flyTo` gains a lazily created probe map. It reads MapLibre's native default duration from easing-call deltas, and detects cases where MapLibre wouldn't animate (reduced motion through the OS or the `reduceMotion` map option, `animate: false`, `maxDuration`). Those cases delegate to native `flyTo` and resolve with `mode: 'instant'`. Animated cases still use the existing path until ticket 03.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] With `duration` omitted, the reported duration is within 1 frame of a native `flyTo` measured separately.
- [ ] All four combinations of OS reduced motion × `reduceMotion` option match native behaviour, with no hang.
- [ ] The probe is created once, matches the live map's size, and is removed by `destroy()`.
