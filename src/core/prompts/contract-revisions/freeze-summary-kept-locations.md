# A freeze summary says when it left locations out

The freeze recorder's per-version tally had no bound and reached 48 MB, and rewriting a file that size could end the app with "JavaScript heap out of memory".
It now keeps the 2,000 locations with the most stall time for each version, so "Every captured location" is no longer always true.

When a version had more locations than that, its `freeze-recorded` wake now says it lists the ones with the most time, how many stalls, how much time and how much processor time the dropped ones held, and that a listed location may have stopped the app more often than its line says.
A version within the bound reads exactly as before.

- Home: the `freeze-recorded` wake (`src/core/orchestrator/noticeWakes.ts`).
- Fixed context cost: 0 tokens (conditional wake text only).
