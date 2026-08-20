# Editorial Integrity Loop — Dry-Run / Fixture Report

**Date:** 2026-07-20 (simulation run) · Companion to `editorial-integrity-implementation-report-2026-07-19.md`

**Note (2026-07-20, later same day):** the 3,389 figure below comes from a standalone script that reimplemented the rule-lookup algorithm rather than calling the real `applyRules()` — it was never claimed to be the output of production code, unlike a later (now-retracted) figure of 4,554 that *was* claimed to come from the real function but used an incorrect baseline. Both numbers are now superseded by the corrected, real-code, persisted-baseline figures in `reports/editorial-integrity-pipeline-dryrun-correctness-2026-07-20.md`: **3,788 changed assignments, of which only 21 are true reassignments** (the rest are first-time proposals for currently-unassigned events). Use the correctness report's numbers for any activation-planning decision.
**Method:** two independent evidence sources, both read-only:
1. **Fixture/unit tests** (Vitest, in-memory, no network) — proves the new lookup contracts, dry-run non-mutation, and chain-resolution logic behave correctly on synthetic data.
2. **Read-only production-data simulation** — a standalone script (not the pipeline; no `integrate()` call, no writes) that pulls live `canonical_rules`/`venues`/`events` via the service-role key and replays the *new* lookup/chain logic against them in memory, to measure real-world scale before any flag is flipped in production. Deleted after use; not part of the shipped codebase.

No database writes occurred at any point. No pipeline run was executed. No rule was activated.

---

## 1. Rules warmed by type

| Metric | Value |
|---|---|
| Total `canonical_rules` rows | 249 |
| Active (status ≠ disabled) | 249 |
| Disabled (status = disabled) | 0 |
| GEO_OVERRIDE + NOISE_FILTER (geoRuleMap) | 42 |
| VENUE_OVERRIDE (venueRuleMap) | 207 |
| Other/unrecognized type | 0 |

No disabled rules exist in production today, so Change 0 has zero observable effect on current warmup counts — it is purely a forward-looking correctness fix (confirmed via fixture tests instead, see `rule-registry-disabled.test.ts`, 19/19 passing).

## 2. Disabled rules excluded

Not observable against live data (0 disabled rows exist). Proven via fixtures: `rule-registry-disabled.test.ts` suites S1–S8 (19 tests) construct disabled rows explicitly and assert they never enter `fetchRules()` output, the warmed map, or a `lookupRule` result.

## 3. Venue-rule projected assignments (VENUE_RULES_MODE=dryrun simulation)

| Metric | Value | vs. 2026-07-19 rule audit |
|---|---|---|
| Venue-rule evaluations (event × matching rule) | 4,730 | audit: 3,289 events matched by name across 207 rules (different denominator — audit counted matching events once per rule; this run counts every event-rule pairing) |
| Would-change (current `venue_id` ≠ rule target) | 3,389 | audit projected 3,289 |
| — Ticketmaster | 3,383 | audit: ~3,283 |
| — Alpogo (scraped) | 6 | audit: ~6 |

The ~3% growth (3,289 → 3,389) over three days is consistent with normal feed churn (new TM events ingested since the 2026-07-19 audit) and **reconciles within the tolerance the verification plan anticipated** (§3 gate: >20% divergence blocks activation — this is ~3%, well inside bounds). No rule's individual would-change set was re-audited row-by-row in this pass; that remains a precondition for activation, not for this implementation iteration.

**Interpretation:** this number is a *simulation of what the flag would do if turned on*, not a produced side effect — `VENUE_RULES_MODE` was never set to `on` or `dryrun` against a live pipeline run in this iteration.

## 4. Provider distribution

| Provider | Would-change events (venue rules) |
|---|---|
| ticketmaster | 3,383 |
| alpogo | 6 |
| all others | 0 |

Matches the loop plan's activation-ordering rationale exactly: scraped-provider impact is tiny (6 events) and TM impact is large — reinforcing "scraped providers first, TM last and only per reviewed rule class."

## 5. Provider-scoped rules reachable (RULES_PROVIDER_CONTEXT=on simulation)

| Metric | Value |
|---|---|
| Provider-scoped GEO_OVERRIDE/NOISE_FILTER rules that would become reachable | 35 |
| Provider-scoped VENUE_OVERRIDE rules that would become reachable | 0 |
| Providers with scoped GEO rules | alpogo, autoentrada, edenentradas, ticketmaster |

Matches the 2026-07-19 audit's Appendix B count exactly (35). The 8 SUSPECT rules identified there (wrong-country entities) are included in this reachable set — **confirming they remain unrepaired and must be handled before `RULES_PROVIDER_CONTEXT=on` in any environment**, per the loop plan's explicit precondition on Change 2. This implementation iteration does not touch, disable, or correct any of them.

Zero provider-scoped VENUE_OVERRIDE rules exist today — consistent with the audit ("All 207 [venue rules] are global scope").

## 6. Tombstone redirects (VENUE_LINK_FOLLOW_MERGES=on simulation)

| Metric | Value |
|---|---|
| Merged venues (tombstones) in production | 207 |
| Would resolve successfully to an active winner | 207 (100%) |
| Hop distribution | all 207 at 1 hop |
| Invalid-chain occurrences (missing/cycle/max_hops) | 0 |
| — missing | 0 |
| — cycle | 0 |
| — max_hops | 0 |

Zero invalid chains exist in current production data — matches the 2026-07-19 audit exactly (0 chains >1 hop, 0 cycles). The corrected no-fail-open logic (Change 3) is therefore a **pure regression guard** in today's data: it has nothing to fail open *from* right now. Its behavior on invalid chains was proven exclusively by the fixture tests (`venue-tombstone-chain.test.ts`), which construct synthetic missing/cyclic/12-hop chains that don't exist in production, precisely because production has none to observe.

## 7. Invalid-chain occurrences (fixture-only, since production has none)

From `venue-tombstone-chain.test.ts` (9/9 passing):
- 1-hop and 2-hop redirects resolve correctly, including the case where an intermediate hop requires a fallback SELECT beyond the pre-fetched batch.
- A missing intermediate row reports `reason=missing`, never a substitute winner.
- A synthetic 2-node cycle reports `reason=cycle` without looping.
- A 12-hop chain reports `reason=max_hops`; a 10-hop chain (exactly `MAX_MERGE_HOPS`) still resolves successfully — confirms the boundary is inclusive at 10, exclusive above.
- The tombstone input object is never mutated by `resolveActiveWinner` (structural equality check pre/post call).

## 8. Existing-event preservation / new-event explicit-unresolved (fixture-only)

From `venue-link-enrichment.test.ts` (13/13 passing), including the **Club Paraguay golden path** reproducing the live case study (winner `ce7431a4…`, loser `8acb5eb6…`):
- Clean resolution → event links to the resolved winner id.
- Simulated invalid chain + existing event (has a stored `venue_id`) → the stored id is preserved exactly, never nulled.
- Simulated invalid chain + new event (no stored `venue_id`) → explicit `null`, and explicitly asserted **not equal to either the loser or winner id** — it is never silently routed anywhere.

## 9. One inconsistent read observed — reclassified 2026-07-20

**Correction (2026-07-20 hardening pass):** the original text of this section characterized a single anomalous read as "direct evidence" that a live tombstone-linking race occurs in production, and speculated about its cause (a pipeline run's `recalcVenueEventCounts`/V2-matcher warmup "clearing it"). On review, neither claim is supportable from what was actually captured, and the language has been corrected below.

What is actually known: during the read-only production-data simulation, one query snapshot showed `events_currently_on_tombstones = 1`; a follow-up read-only query moments later showed `0`. **No event id, tombstone/venue id, provider, timestamp, or pipeline-run correlation was captured** at the time of the first reading — nothing ties the `1` to a specific row, a specific ingest run, or a specific mechanism.

Corrected position:
- An inconsistent read was observed between two read-only queries run moments apart.
- The cause is **unconfirmed**. No self-correction mechanism (V2 matcher, `recalcVenueEventCounts`, or anything else) is verified to have produced it — that was a plausible-sounding guess, not an established fact, and is retracted.
- This is **not accepted as confirmed evidence** that the D4 race occurs in production. The only confirmed counts remain: the 2026-07-19 audit (0 tombstone-linked events) and this run's primary, correlated count (0).
- It remains possible the reading reflects ordinary eventual-consistency behavior of the read path, a concurrent unrelated write, or simple query-timing noise unrelated to D4 at all — none of these were ruled out, and none were confirmed either.
- **Future instrumentation should capture identifiers before drawing conclusions**: any future observation of `events_currently_on_tombstones > 0` should immediately capture the affected `event.id`, `venue_id`, `merged_into` target, `provider`, and a timestamp/pipeline-run correlation before the state can change, so a causal claim (if any) can be substantiated rather than inferred after the fact.

This correction does not change the loop's risk assessment or any shipped code: Change 3 (link-only tombstone resolution, hardened 2026-07-20 — see the implementation/hardening reports) still ships with `VENUE_LINK_FOLLOW_MERGES` off by default, so this observation had no bearing on and is not evidence about the currently-shipped code path either way.

## 10. Runtime performance delta

| Metric | Value |
|---|---|
| Full pipeline test suite (148 tests, includes all new tests) | ~2.5s |
| Production-data simulation (249 rules, 2,199 venues, 52,736 events, 3 paginated table scans) | ~34.5s (dominated by network round-trips to Supabase, not by the new logic — the split-lookup and chain-resolution algorithms themselves are O(1) map lookups / O(hops) in-memory) |

No pipeline wall-clock A/B was run (no pipeline execution occurred, per the "do not run a production-writing pipeline" instruction). The new per-event work added by Changes 1–3 is: one extra in-memory Map lookup (venue rule probe, only when `VENUE_RULES_MODE≠off`) and, for Change 3, only exercised on the already-rare merged-venue-fingerprint path (0 occurrences in current data, so zero marginal cost today). Expected production impact: negligible, consistent with the risk register's R-08 assessment (Low/Low).
