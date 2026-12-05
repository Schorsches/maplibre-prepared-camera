# 08: Live OpenFreeMap test and real-device benchmark on defaults

**What to build:**
- An opt-in live test with plugin defaults (Germersheim to Berlin) that logs click-to-motion, stretch, held time and forced advances.
- A standalone benchmark script for real devices that runs cold and warm, across short, medium, long, pitched and globe routes, and records missed frames and peak memory.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] `OPENFREEMAP_LIVE=1` passes with defaults and reports `forcedAdvances === 0`.
- [ ] The benchmark script prints a comparable table per device. Instructions cover desktop GPU, Android and iPhone.
