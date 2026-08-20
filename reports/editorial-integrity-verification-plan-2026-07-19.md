# Editorial Integrity Loop — Verification & Rollback Plan

**Date:** 2026-07-19 · Companion to `editorial-integrity-loop-plan-2026-07-19.md`. **Plan only — nothing implemented.**

Verification runs at four layers: unit, integration (fixture pipeline), dry-run/compare instrumentation, and production (read-only SQL + browser). Every activation step in the sequencing ladder must pass its layer before the next step.

---

## 1. Unit tests (Safari repo, `pipeline/test/`)

| Test | Asserts |
|---|---|
| `rules-split-lookup` | VENUE_OVERRIDE rule matches on `venue_hint`, never on `raw_location`; GEO_OVERRIDE matches on `raw_location`, never on `venue_hint`; NOISE_FILTER rides the geo path. |
| `rules-both-types-fire` | Event matching one geo rule + one venue rule gets `final_geo_id` from the geo rule and `final_venue_id` from the venue rule; `applied_rules.length === 2`; `resolution_mode='manual_override'`. |
| **Global-rule fallback test** | Provider `alpogo` probe with no `alpogo`-scoped rule falls through to the global (`''`) rule; with both present, provider-scoped wins. |
| **Provider-scoped rule test** | Rule scoped `edenentradas` fires only when `providerName='edenentradas'`; `undefined` provider reproduces current behavior byte-identically (D2 flag off). |
| `dryrun-no-mutation` | With `VENUE_RULES_MODE=dryrun`, `RuleApplicationResult` deep-equals the flag-off result; a `[rule:venue:dryrun]` log line is emitted with `event`, `rule_id`, `current_venue`, `would_assign`. |
| `disabled-rule-filtered` (Change 0, ported from branch) | Rule with `status='disabled'` absent from warmed maps. |
| **Merged-tombstone regression test** | Fixture: venue L merged into W; event with L's fingerprint → linked to `W.id` + `W.fingerprint`; L's row not updated (`updated_at` unchanged). |
| `tombstone-chain-2hop` | A→B→C chain links to C; `hops=2` logged. |
| **Cycle-protection test** | Synthetic A→B→A fixture (constructed directly in the test DB — unreachable via RPC, guard must still hold): link falls open to current behavior, `[venue:chain_invalid]` warning emitted, ingest does not throw. |
| `chain-too-deep` / `chain-missing-row` | >10 hops or dangling `merged_into` → fail-open + warning. |
| **Club Paraguay golden-path test** | Fixture reproducing live records (winner `ce7431a4` active, loser `8acb5eb6` merged, rule 267 "Club Paraguay"): (a) flag off → no rule effect; (b) dryrun → logs would-assign to `ce7431a4`, no change; (c) on → scraped event `venue_hint="Club Paraguay"` gets `final_venue_id=ce7431a4`; (d) event with loser's fingerprint links to winner (D4). Guards the exact case-study regression surface. |

## 2. Integration tests (fixture pipeline run)

- Golden `latest.json` fixtures per provider class (1 scraped, 1 TM) run through `integrate()` against a seeded test schema: assert event rows' `venue_id`, `geo_entity_id`, `city_resolution_mode` under each flag combination (off/off, dryrun/on, on/on).
- Regression: full fixture run with all flags **off** produces byte-identical event rows vs current main (no accidental behavior change from refactoring).

## 3. Dry-run / compare-mode output (pre-activation gate)

- One full production pipeline cycle with `VENUE_RULES_MODE=dryrun`, `RULES_PROVIDER_CONTEXT=on` (dryrun logs only).
- Deliverable: a diff report — per rule id: events that would change, current vs would-be venue, provider split. Must reconcile with the audit's `projected_changes` (tolerance: feed churn between audit date and run date).
- Gate: any rule whose dry-run set exceeds its audit projection by >20% or touches a provider it shouldn't (e.g. TM while TM flag off) blocks activation pending explanation.

## 4. Read-only production SQL checks (before and after each activation step)

```sql
-- T1: no events on tombstones (D4 steady-state; expected 0 before and after)
select count(*) from events e join venues v on v.id = e.venue_id where v.merged_into is not null;

-- T2: tombstones stop mutating (capture max(updated_at) of merged venues; must not advance post-deploy)
select max(updated_at) from venues where merged_into is not null;

-- T3: assignment-change ledger per activation step (run pre/post, diff)
select venue_id, count(*) from events where lower(trim(venue_name)) = lower('<rule text>') group by venue_id;

-- T4: resolution_failed clusters after D2 activation (expect the 5 to shrink or be reclassified)
select id, raw_value, provider, status from resolution_conflicts where status = 'resolution_failed';

-- T5: disabled rules honored (0 rows means filter works; run after disabling a canary rule)
--     compare warmed-rule count logged by pipeline vs: 
select count(*) from canonical_rules where status <> 'disabled';
```

## 5. Workbench browser verification

- Conflictos tab: queue loads; previously `resolution_failed` clusters transition after the first post-D2 pipeline run; resolving a new ORPHAN_CITY conflict creates a provider-scoped rule that demonstrably fires on the next run (end-to-end editorial loop closed — the loop's namesake outcome).
- VenueCandidates tab: list/approve/merge/rollback unaffected (no API change); merged venues show event_count 0 and stay that way across ingest runs.
- Rule management: disable a canary rule via `disable_rule`, confirm next pipeline warmup excludes it (log line count) and Workbench shows status=disabled.

## 6. Safari public-app regression checks

- `/api/events` (global + `?city=cordoba` + radius mode): response shape unchanged; spot-diff top-50 event ids pre/post deploy with flags off (must be identical), then with scraped-provider activation (only the ≈6 predicted non-TM events may differ in `venueId`).
- `/api/nearby`: unchanged (no code in path touched).
- `/venue/:id` for tombstone `8acb5eb6` (Club Paraguay loser): still 302 → winner; winner page renders.
- venueGenres enrichment: events re-linked to winners now pick up winner genres (observable improvement, not regression).

## 7. Rollback plan (per change, no data migration anywhere)

| Change | Rollback | Residual state after rollback | Cleanup needed? |
|---|---|---|---|
| 0 (status filter) | revert commit | none (rules were dead anyway pre-loop) | no |
| 1 (D1 split lookup) | `VENUE_RULES_MODE=off` (env, no deploy) | events assigned while `on` keep those assignments until their next ingest re-asserts fingerprint linking | optional: re-run affected providers' ingest to accelerate reversion |
| 2 (D2 provider context) | `RULES_PROVIDER_CONTEXT=off` | geo labels written while `on` revert on next ingest of affected events | no |
| 3 (D4 winner-linking) | `VENUE_LINK_FOLLOW_MERGES=off` | winner-links persist — these are exactly the links `merge_venue_pair` writes, i.e. correct by definition | no |
| Rule repairs/disables (operator) | `enable_rule` / rule edit — every action audited in `editorial_actions` | fully reversible via RPCs | no |

Rollback drill (required before first activation): in staging or a flag-off production window, toggle each flag on→off and verify T1–T3 return to baseline within one ingest cycle.

## 8. Acceptance summary (loop is "done" when)

1. All unit + integration tests green, including the five named tests (Club Paraguay golden path, merged-tombstone regression, provider-scoped, global-fallback, cycle-protection).
2. Dry-run report produced, reconciled with audit, high-risk rules signed off or disabled.
3. Scraped-provider activation live: the ≈6 predicted changes occurred, nothing else moved; T1=0; T2 static.
4. ≥1 `resolution_failed` cluster demonstrably healed by a now-firing provider-scoped rule.
5. TM activation decision made *separately*, per rule class, with its own dry-run evidence — explicitly out of this loop's completion criteria.
