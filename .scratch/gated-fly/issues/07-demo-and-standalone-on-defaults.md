# 07: Demo and standalone page on plugin defaults

**What to build:**
- The local demo and the exported OpenFreeMap page use plugin defaults, with canvas-only mode removed.
- They show live click-to-motion, stretch and held time.
- BENCHMARK.md is rewritten with honest, sourced numbers.

**Blocked by:** 04, 05, 06

**Status:** done

- [x] The standalone HTML regenerates byte-identically from `demo/export.mjs`.
- [x] Demo Fly and Jump work on fixture and live styles with default options.
- [x] BENCHMARK.md separates CI (software rendering) results from real-device results.
