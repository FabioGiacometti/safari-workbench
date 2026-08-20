# 24 — Club Paraguay Tombstone Re-Link Incident (2026-08-03)

Investigation triggered by a map showing two "Club Paraguay Guemes" pins in Córdoba, despite the merge-following work completed in Loop 2B (this same session's earlier work).

## Summary

The venue table itself was never wrong. One active winner venue (`Club Paraguay`, `ce7431a4-ea85-4be2-bed6-56cf656cf69e`) existed throughout, with both losers (`Club Paraguay Guemes`, `8e88756a-...`; `Club Paraguay`/unknown-city, `8acb5eb6-...`) correctly merged into it. What broke: **8 events** had their `venue_id` written back onto the `8e88756a-...` tombstone, at `2026-08-03T14:40:00 UTC` — producing the second, incorrect pin on the map.

## Root cause

`VENUE_LINK_FOLLOW_MERGES` — the flag that makes `syncVenuesShadow()` follow a merged venue's `merged_into` chain to the active winner instead of writing to the tombstone directly (activated in Loop 2B, earlier this session) — **is only set inside `.github/workflows/ingest.yml`'s generated `.env.local`** (added directly into that file's `printf` statement during Loop 2B). It was never added to the repository's own `.env.example` or to the real local `.env.local` files developers actually use.

Any `npm run pipeline` run executed **locally**, using the repo's normal local environment, therefore runs with the flag unset — silently reproducing the exact pre-Loop-2B legacy behavior: `syncVenuesShadow()`'s `if (!followMerges)` branch calls `updateVenue()` directly on the tombstone.

## Evidence trail

1. Traced the 8 affected events' `scraped_at`: all `2026-08-03T14:40:00.35x UTC`, millisecond-identical — one batch write.
2. Downloaded and searched the full log of the day's only GitHub Actions run (the Phase 8 controlled dispatch, `run 30821893748`, completed `14:28:06 UTC`) — **none of the 8 event titles or IDs appear anywhere in it**, and its own single redirect for this exact fingerprint (`club-paraguay-guemes::cordoba`) completed correctly (`winner=ce7431a4...`). This run did not cause the incident and finished 12 minutes before the bad write occurred.
3. Confirmed via `pipeline/integrate.js`/`backend/venues.js` code reading: `findAtRiskEventIds()`/preservation logic (the only other path that could return a stale stored `venue_id`) explicitly logged `0 of 96 preserved` in that run — ruling out the preserve mechanism as well.
4. Read one affected row in full: `city_resolution_mode: "manual_override"`, dates in the past (2026-06-19 through 2026-07-25) — consistent with a **local pipeline run reusing an old/cached Alpogo raw snapshot** that still contained these long-expired listings, executed without `npm run collect` first and without the flag set.
5. Confirmed directly: `VENUE_LINK_FOLLOW_MERGES` is absent from both `.env.example` and the real local `.env.local` — the only place it existed was the CI workflow file itself.

**Conclusion:** the deployed, scheduled pipeline (GitHub Actions) has been and remains correct. This was a side effect of a local, manual pipeline execution using an incomplete local environment — not a regression in any code shipped this session.

## Fix applied

1. **Data correction** (read-verify-write-verify, targeted): confirmed the exact 8 affected event IDs, confirmed the winner venue was still valid and unmerged, then updated `venue_id` only (no other field) on exactly those 8 rows to the winner's ID. Post-write verification: 0 events remain on the tombstone, winner's event count 72 → 80. Spot-checked `effective_lat`/`effective_lng` on one row — correctly recomputed via the existing DB trigger to the winner venue's corrected coordinates.
2. **Config fix, to prevent recurrence**: added `VENUE_LINK_FOLLOW_MERGES=on` to `.env.example` (documented, with an explanation and a pointer to this report) and to the real local `.env.local`, so future local `npm run pipeline` runs no longer silently diverge from CI's behavior.

## Files changed

- `safari/.env.example` — added `VENUE_LINK_FOLLOW_MERGES=on` with explanatory comment.
- `safari/.env.local` — same addition (not git-tracked; a local machine setting only).
- No application code changed.

## Verdict

**RESOLVED.** Root cause identified (local/CI environment drift, not a code defect), 8 affected events corrected, and the underlying gap that allowed it (the flag being CI-only, undocumented for local use) closed.
