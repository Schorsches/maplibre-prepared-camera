# 06: Jump never strands or rewinds the user

**What to build:** keep 0.2.0's stage-and-swap Jump, with three fixes:
- A lost graphics context before reveal restores the origin.
- An origin resize resizes the stage instead of cancelling a held Jump.
- Nothing reverts after reveal.

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] A forced context loss on the stage before reveal leaves the origin interactive with a live context.
- [ ] A viewport resize between `prepare` and `play` still completes the Jump, with 0 hole frames.
- [ ] An error injected after reveal keeps the revealed map.
