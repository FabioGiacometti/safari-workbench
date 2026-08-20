# Editorial Integrity Loop — Pipeline Dry-Run Correctness Report

**Date:** 2026-07-20 (second hardening pass, same day as the first)
**Branch:** `feat/editorial-integrity-loop`, continuing from commit `5a6a5b2`
**Status: DRY-RUN TOOLING CORRECTED AND EXTENDED. NOT MERGED. NOT PUSHED. NOT DEPLOYED. NO RULE ACTIVATED. NO PRODUCTION DATA OR ENVIRONMENT VARIABLE MODIFIED.**

This report corrects a real measurement bug in the 2026-07-20 hardening pass's dry-run harness and adds a second, complementary harness that proves the complete pipeline orchestration — not just isolated function calls — never attempts a write. It supersedes the numeric claims in `editorial-integrity-hardening-report-2026-07-20.md` §6 and the earlier `editorial-integrity-dryrun-fixture-report-2026-07-19.md`.

---

## 1. The retracted claim

The first hardening pass's component-level harness (`scripts/editorial-integrity-dryrun.mjs`) called the real `applyRules()` with a synthetic `venueRes` whose `top_candidate` was hardcoded to `undefined` for **every** event, regardless of what that event's `events.venue_id` actually held in the database. Because `applyRules()`'s own `would_change` computation is `venueRule.venue_id && venueRule.venue_id !== venueRes.top_candidate` (`rule-engine.js:117`), every event that matched a venue rule was scored against a blank slate — `current_venue=null` was logged even for events that already had a persisted, correct venue assignment.

**Corrected position, stated plainly:**
- **4,554 (the first hardening pass's headline number) is the count of venue-rule evaluations classified as changes against a synthetic unresolved Stage-3 baseline.** It does not represent a diff against current production assignments.
- **It must not be used for activation planning.** Any future decision about which rules are safe to activate must use the corrected, persisted-baseline numbers in §3 below, or a fresh run of the corrected harness.
- **The 2026-07-19 audit's ~3,289 and the first 2026-07-20 dry-run report's ~3,389 remain the best available persisted-assignment projections** produced before this correction — they were computed by joining rule text against `events.venue_name` and comparing against `events.venue_id` directly in SQL/JS, which is methodologically closer to correct than the first real-code harness's blank-slate comparison, even though neither ran the actual `applyRules()` function. This correction's §3 numbers, from the real function with the real baseline, now supersede both.

---

## 2. What was wrong, and the fix

**File:** `scripts/editorial-integrity-dryrun.mjs`

| | Before (retracted) | After (this report) |
|---|---|---|
| `venueRes` passed to `applyRules()` | `{ top_candidate: undefined, ... }` for every event, always | `persistedVenueRes(event.id, event.venue_id)` — `top_candidate` is the event's actual persisted `venue_id`; only genuinely unassigned events (`venue_id IS NULL`) get `top_candidate: undefined` |
| Ledger output | None — only aggregate counts, sourced from `getVenueRuleDryRunStats()` | Full per-event ledger: `event_id, provider, venue_hint, current_venue_id, proposed_venue_id, rule_id, would_change` — one row per event that matched a venue rule (§3) |
| Invariant check | None | Every ledger row asserts `would_change === (proposed_venue_id !== current_venue_id)` **at generation time** — the harness throws immediately if this ever diverges from `applyRules()`'s own internal decision, not just in a test |

The fix is a one-line change in spirit (`persistedVenueRes` instead of `emptyVenueRes`) but required rebuilding the harness's output shape to carry the ledger, since the previous version only exposed aggregate counts and had no way to distinguish "first-time assignment" from "reassignment."

---

## 3. Corrected assignment diff (component-level, real `applyRules()`, live data, 2026-07-20)

Run: `node --env-file=.env.local scripts/editorial-integrity-dryrun.mjs --json`, `safe: true`, 0 write attempts, elapsed 34.4s, against 53,114 live events.

| Metric | Value |
|---|---|
| Total evaluated events | 53,114 |
| Events with a matching VENUE_OVERRIDE rule | 4,668 |
| Unchanged assignments (`current_venue_id === proposed_venue_id`) | 880 |
| **Changed assignments** | **3,788** |
| — of which: currently-unassigned events receiving a first-time proposal (`current_venue_id === null`) | **3,767 (99.4% of changes)** |
| — of which: **true reassignments** (currently assigned to venue A, rule proposes venue B) | **21 (0.6% of changes)** |
| Changes by provider | ticketmaster: 3,787 · alpogo: 1 |

**This is the headline correction:** the vast majority of what looks like "3,788 changed assignments" is not risk in the sense of *overturning* an existing, presumably-correct assignment — it is **filling in venue links for events that currently have none**. Only 21 events would have their *existing* venue assignment overridden.

### 3.1 Every true reassignment, traced to its rule

All 21 true reassignments trace to exactly 4 rules — **the same 4 rules the 2026-07-19 audit already flagged unsafe**, independently confirmed here from live production data via the real `applyRules()` function:

| Rule | Audit category (2026-07-19) | True reassignments this run | Venue hint |
|---|---|---|---|
| 213 | CROSS_COUNTRY_RISK | 2 | Centro Cultural Teatro I |
| 258 | CROSS_COUNTRY_RISK | 11 | Teatro Milán |
| 282 | AMBIGUOUS_NAME | 4 | TEATRO SERGIO MAGAÑA |
| 286 | AMBIGUOUS_NAME | 4 | Centro Cultural Teatro II |

Zero true reassignments come from any rule outside this set of 4. This is strong, direct corroboration of the audit's risk classification: the rules it identified as unsafe by static analysis are precisely — and only — the rules that would actually move an existing assignment if activated today.

---

## 4. Reconciliation against prior projections

| Source | Metric | Value | Divergence from this report's §3 |
|---|---|---|---|
| 2026-07-19 audit | Events matched by rule text, current ≠ target | ~3,289 | This report's "changed" (3,788) is ~15% higher — within normal feed churn over ~1 day, and the audit's methodology (text-match against `events.venue_name`, not a call into `applyRules()`) does not distinguish first-time-assignment from reassignment the way this report's ledger does, so the two numbers answer closely related but not identical questions |
| First 2026-07-20 dry-run report (standalone reimplemented-algorithm simulation) | Would-change | ~3,389 | Same order of magnitude; same caveat — not the real function |
| First 2026-07-20 hardening report (real-code harness, **retracted this pass**) | "Would-change" against blank-slate baseline | 4,554 | **Not comparable — different question (blank-slate vs. persisted-baseline)**; retracted, see §1 |
| **This report** (real-code harness, corrected persisted baseline) | Changed assignments | **3,788** (3,767 first-time + 21 reassignment) | **Authoritative** — real function, real baseline |

**Per-rule divergence explanation, not generic feed-churn hand-waving (requirement 5):** the count of events with a matching venue rule grew from ~3,996 (first orchestration-corrected run, taken mid-session) to 4,668 (final run, ~40 minutes later) purely because live Ticketmaster ingestion continued during this iteration's work — every rule's count grew roughly proportionally (e.g. rule 155 "Aztlán Feria de Chapultepec" went 88→140, rule 157 "Nuevo Teatro Libanés" went 70→104), consistent with new matching events being appended to the feed, not with any change in rule-matching logic. No single rule's count moved disproportionately to the others, which would have been the signature of a logic change rather than ordinary feed growth. The **21 true reassignments and their 4 source rules were identical in composition across every run performed during this session** (multiple runs, ~30 minutes apart) — that stability, not the raw event-count growth, is the evidence that should be trusted for activation-safety judgments.

---

## 5. Integration orchestration dry run (new — requirement 3)

The component-level harness (§3) calls `applyRules()`, `resolveActiveWinner()`, and `decideVenueLink()` as isolated functions. It does not prove the complete pipeline — Stage 1 normalize → `buildEventSpatialState` → `applyRules` → `finalizeGeo` → venue link decision → merged-venue resolution → event enrichment → final row construction → `upsertEvents` — behaves correctly end-to-end, or that nothing along that path attempts a write.

**New script:** `scripts/editorial-integrity-orchestration-dryrun.mjs` runs the **real, completely unmodified** `pipeline/integrate.js`'s `integrate(providerName)` — the actual pipeline entry point — against real locally-cached provider raw data (`data/raw/<provider>/latest.json`, the same files `pipeline/run.js` reads), with:

1. The same fail-closed Supabase adapter as the component harness, installed on the shared `backend/db.js` singleton before any pipeline module is imported.
2. A **new** fail-closed `fetch()` guard, hostname-scoped to `nominatim.openstreetmap.org` and `photon.komoot.io` (the two geocoding services `pipeline/lib/geocode.js` calls directly via `fetch`) — because `integrate()`'s Stage-1 geocoding pre-pass makes real outbound HTTP calls for any venue+city pair not already in the warmed cache, and that is an external effect this dry run must never produce, distinct from (but as serious as) a database write.

No pipeline logic is duplicated — see §7.

### 5.1 A design bug found and fixed while building this

The first version of the fetch guard blocked **all** outbound `fetch()` calls, not just the two geocoding hosts. It broke immediately, because `@supabase/supabase-js`'s REST transport is itself built on global `fetch()` — the guard was blocking the harness's own legitimate reads (warming rules, geo entities, venues cache) before `integrate()` even started. Fixed by scoping the block to an explicit hostname allow-deny-list (`BLOCKED_GEOCODE_HOSTS`), verified by re-running and confirming zero Supabase-host URLs ever appear in `fetch_attempts`.

### 5.2 Results — providers with local raw data

| Provider | `integrate()` reached | Write/fetch attempts | Outcome |
|---|---|---|---|
| `alpogo` | Stage-1 geocoding pre-pass, for a venue not in the warmed cache ("Espacio Simona") | 1 write (`pipeline_runs` insert) + 1 fetch (Nominatim) | Correctly aborted before reaching persistence — proves the geocode guard works exactly like the write guard: the real function's own uncaught propagation path (`geocodeMissingVenues` → `integrate()`) surfaces the block as a genuine error, `eventsUpserted: 0` |
| `autoentrada` | Same — Stage-1 geocoding pre-pass, for "Centro Cultural Leonardo Favio" | 1 write + 1 fetch | Same outcome |
| `plazadelamusica` | Full path through to persistence (hardcoded coords, no geocoding needed per `integrate.js`'s provider registry) | 4 writes: `pipeline_runs` insert, `venue_mutations` insert, `venues` update, `events` upsert | Reached and blocked the real `events.upsert()` call — proves the complete Stage 1→6 path executes and only stops at the actual persistence boundary |
| `ticketmaster` | Full path through to persistence (TM supplies coordinates directly, `venues: () => []`, no geocoding) | 2 writes: `pipeline_runs` insert, `events` upsert | Reached the persistence boundary; **captured 2,431 real final rows** — see §6 |

**Every run: `safe: false`, exit code 1** (as required — any write or fetch attempt is never a pass) **and zero writes or fetches actually reached the network** (all were intercepted before the call left the process).

---

## 6. Persisted-row diff (requirement 3/5 — captured final rows vs. current DB rows)

For Ticketmaster (the provider that reached the deepest into the persistence path with the largest local dataset), the intercepted `events.upsert()` call's payload — built by the real, unmodified `backend/queries.js`'s `upsertEvents()` — was captured and diffed against the currently-stored rows for the same event ids.

| Metric | Value |
|---|---|
| Total captured rows (what would have been upserted) | 2,431 |
| New rows (event id not currently in the table) | 0 |
| Unchanged rows (identical to current, within tolerance) | 2,415 |
| **Changed rows** | **16** |

Field-level diff tolerance matches `backend/venues.js`'s own `valuesEquivalent()` exactly (lat/lng within 0.000005, geo_confidence within 0.001) — an earlier version of this diff, before the tolerance was added, reported 102 "changed" rows, nearly all of which were floating-point JSON round-trip noise (e.g. `lng: -46.7199747` vs `-46.71997469999999`, the same value serialized twice). With the tolerance applied, the 16 remaining changes are genuine, human-legible drift:

- `tm-LvZ18QpU4TF7ICOZv35jt`: venue fingerprint changed from `rio::las-vegas` to `the-composers-room::las-vegas`, with a ~4 km coordinate shift — a real venue-identity correction.
- `tm-G5vHZbM5EcIHG` and `tm-LvZ18QQORfv21aZZHEEc1`: city/geo_entity drift from "Cumberland" to "Durban" (UK) — looks like a TM-side city relabel between the last real ingest and this local raw snapshot.
- Three rows show `venue_fingerprint: "szene::vienna" → null` — the venue "szene" in Vienna would lose its fingerprint link entirely under a fresh run of the real pipeline against this raw snapshot; flagged as worth investigating separately, not something this dry-run iteration diagnoses further.
- The remaining rows are minor coordinate refinements (tens of meters) or city relabels consistent with ordinary upstream TM data drift, not identity bugs introduced by this loop's code.

This diff was produced entirely from real, captured production output — no row was constructed by this script.

---

## 7. Component-level vs. orchestration-level vs. persisted-diff vs. write-safety — explicitly distinguished

| Layer | Script | What it proves | What it does NOT prove |
|---|---|---|---|
| **1. Component-level real-code harness** | `scripts/editorial-integrity-dryrun.mjs` | The real `applyRules()`, `resolveActiveWinner()`, `decideVenueLink()` produce correct decisions when given correct inputs (including the corrected persisted-baseline `venueRes`) | That the rest of the pipeline (normalize, Stage 2 geo, `finalizeGeo`, enrichment, row construction) correctly *constructs* those inputs, or that the full path never attempts a write |
| **2. Integration orchestration dry run** | `scripts/editorial-integrity-orchestration-dryrun.mjs` | The real, unmodified `integrate()` runs end-to-end (Stage 1 through the persistence boundary) against real raw data with zero writes/fetches ever reaching the network | The exact numeric would-change count under `applyRules`'s dryrun mode across the full live dataset — this run is naturally scoped to whatever local raw snapshot exists, not the full 53k-event live table |
| **3. Persisted-assignment diff** | Component harness's `full_ledger` (§3) + orchestration harness's `persisted_row_diff` (§6) | Two independent, cross-checking views of "what would change": one from calling `applyRules()` directly against every live event (broad, rule-focused), one from capturing `integrate()`'s actual final upsert payload for one provider (narrow, whole-row-focused) | A merged, deduplicated single number — the two layers measure overlapping but not identical things (§3 covers all 53k events register-wide; §6 covers only the ~2,431 events in the local TM raw snapshot) and should be read as corroborating, not summed |
| **4. Write-attempt safety result** | Both harnesses' `safe`/`write_block` fields, backed by `scripts/lib/fail-closed-supabase.mjs`'s `computeSafety()` | Every write and fetch attempt across every layer above was intercepted before reaching the network; `safe=true` requires zero attempts of any kind, and a caught-and-swallowed error inside production code (the normal case) still fails the verdict | That production code never *tries* to write — several runs in this report show it does (that's expected: `integrate()` is designed to write on a real run); this layer only proves those attempts never escaped |

---

## 8. Tests

All of the following are new or corrected in this pass (34 tests, `pipeline/test/`):

| Requirement | Test | File |
|---|---|---|
| Persisted event venue_id becomes venueRes.top_candidate | 1 test | `real-applyRules-dryrun-projection.test.ts` |
| Current == target → would_change=false | 1 test (+ existing coverage) | `real-applyRules-dryrun-projection.test.ts` |
| Current ≠ target → would_change=true | 1 test (+ existing coverage) | `real-applyRules-dryrun-projection.test.ts` |
| Persisted null → genuinely unresolved | 3 tests | `real-applyRules-dryrun-projection.test.ts` |
| Final persistence row diff uses current DB row as baseline | 8 tests (incl. float-tolerance cases) | `orchestration-dryrun-diff.test.ts` |
| Real orchestration path does not duplicate applyRules logic | 5 structural tests (source-inspection) | `orchestration-dryrun-diff.test.ts` |
| Blocked write attempt causes safe=false and non-zero exit, even swallowed | 6 tests | `fail-closed-supabase.test.ts` |
| Zero write attempts required for a successful dry run | 2 tests | `fail-closed-supabase.test.ts` |
| Category classification (event_persistence, venue_mutation, mutation_log, discrepancy, conflict, pipeline_run_tracking, rule_management, write_rpc, other) | 2 tests | `fail-closed-supabase.test.ts` |

**Verification run:** `npx vitest run pipeline/test/` → 214/214 passed. Full repo: same 18 pre-existing `src/test/` failures as every prior run this session (unrelated files, untouched). `eslint` clean on all touched/new files. `tsc --noEmit -p .` clean. `npm run build` succeeds.

---

## Summary — corrected numbers for activation planning

- **3,788 events would change assignment** if `VENUE_RULES_MODE=on` for all providers today (not 4,554 — that number is retracted).
- **3,767 of those are first-time proposals for currently-unassigned events** — low-risk by construction, since there is no existing assignment to overturn.
- **21 are true reassignments**, and every one of them traces to exactly 4 rules (213, 258, 282, 286) — the same 4 the 2026-07-19 audit independently flagged as CROSS_COUNTRY_RISK/AMBIGUOUS_NAME from static analysis, now confirmed live by the real function.
- **The 8 SUSPECT provider-scoped GEO rules remain unrepaired and reachable under `RULES_PROVIDER_CONTEXT=on`** — unchanged from prior reports, not addressed by this correction.
- Both dry-run harnesses ran clean: **zero writes, zero fetches reached the network across every run in this report.**
