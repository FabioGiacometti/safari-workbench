# Editorial Integrity Loop — Hardening Report

**Date:** 2026-07-20
**Branch:** `feat/editorial-integrity-loop` (Safari repo) — starting HEAD `b70d0eb`
**Status: IMPLEMENTED ON THE SAME DEDICATED BRANCH. NOT MERGED. NOT PUSHED. NOT DEPLOYED. NO RULE ACTIVATED. NO PRODUCTION DATA MODIFIED. NO PRODUCTION ENVIRONMENT VARIABLE CHANGED.**

**⚠ Superseded content notice (2026-07-20, later same day):** §6 below ("Actual-code dry-run results") reported a headline figure of **4,554 would-change events**, computed by calling the real `applyRules()` with `venueRes.top_candidate` hardcoded to `undefined` for every event — i.e. against a blank-slate baseline, not each event's actual persisted `venue_id`. That number is **retracted** and must not be used for activation planning. The corrected figure (**3,788 changed, of which only 21 are true reassignments of an already-assigned venue**) and the reasoning behind the correction are in `reports/editorial-integrity-pipeline-dryrun-correctness-2026-07-20.md`, which also adds a second, complementary integration-orchestration-level dry run (`scripts/editorial-integrity-orchestration-dryrun.mjs`) that runs the real `integrate()` end-to-end. §6's text is left intact below for the historical record of what that run's *mechanics* proved (real-code execution, zero write attempts, the component functions wired correctly) — only the numeric would-change interpretation is superseded.

This is a narrow hardening pass on top of the 2026-07-19 Editorial Integrity Loop implementation (`b70d0eb`), addressing 7 corrections requested after review: link-only merged-venue resolution, a kept-off `VENUE_LINK_FOLLOW_MERGES` default, a real-code (not reimplemented) dry-run harness with a fail-closed write-blocking adapter, corrected evidentiary language for a prior transient observation, corrected test-failure-comparison language, and feature-flag live-read-boundary test coverage.

---

## 1. Exact files changed

| File | Type | Change |
|---|---|---|
| `backend/venues.js` | modified (+64/−32 net after diffstat, see exact numbers below) | Link-only merged-venue redirect (removes the `updateVenue(winnerFull, ...)` call and the winner full-row fetch that fed it); updated module header/JSDoc |
| `pipeline/lib/rules/rule-engine.js` | modified (+15/−4) | Fixed a real bug found during hardening: `getVenueRulesMode()` did not validate `VENUE_RULES_MODE` against the 3 legal values, so an invalid/garbage value could fall through to evaluated-and-logged (though never applied) behavior instead of a clean `off`. Added `VALID_VENUE_RULES_MODES` allow-list check on both the global and per-provider value. |
| `scripts/lib/fail-closed-supabase.mjs` | **new** | Reusable write-blocking Supabase client wrapper (`makeFailClosedClient`), independent of any specific harness |
| `scripts/editorial-integrity-dryrun.mjs` | **new** | Real-code dry-run harness — imports and executes the actual production modules against live read-only data with writes intercepted |
| `pipeline/test/venue-shadow-link-only.test.ts` | **new** | 7 tests proving `syncVenuesShadow`'s redirect path performs zero writes to winner or loser |
| `pipeline/test/fail-closed-supabase.test.ts` | **new** | 9 tests proving the adapter blocks every write method and passes reads through |
| `pipeline/test/real-applyRules-dryrun-projection.test.ts` | **new** | 5 tests proving the real `applyRules()` dry-run projection matches the audit's would-change methodology |
| `pipeline/test/feature-flag-live-read.test.ts` | **new** | 16 tests proving live env-reads, per-provider override, invalid-value defaulting, and module-reload-boundary behavior |
| `reports/editorial-integrity-implementation-report-2026-07-19.md` | updated (Workbench repo) | Superseded-content notice, corrected test-failure claim (§4), corrected §2/§5 pointer to this report |
| `reports/editorial-integrity-dryrun-fixture-report-2026-07-19.md` | updated (Workbench repo) | §9 rewritten: transient tombstone observation reclassified per the corrected evidence rules |

**Diffstat** (Safari repo, tracked files only):
```
backend/venues.js                 | 81 +++++++++++++++++++++++++--------------
pipeline/lib/rules/rule-engine.js | 15 ++++++--
```
Plus 6 new untracked files (2 lib/scripts, 4 test files) — none of the 8 pre-existing unrelated `src/` modifications were touched, staged, or committed.

---

## 2. Link-only contract — before and after

### Before (2026-07-19, commit `b70d0eb`)

On a successful redirect (fingerprint hits a merged venue, `resolveActiveWinner` finds an active winner):
1. If the winner's already-fetched batch row lacked `fingerprint`/`canonical_name` (i.e. it came from a fallback single-row `SELECT id, merged_into, fingerprint` for a multi-hop chain), a **full-row `SELECT *`** on the winner was issued.
2. `updateVenue(winnerFull, repEvent, providerName)` was called — the same function used for the ordinary (non-merged) upsert path — using `repEvent`, the **representative event from the loser's fingerprint group** (highest-confidence event among those whose computed fingerprint equals the loser's). This could write: alias union (adding the loser's name to the winner's `aliases`), city/region update (if the incoming confidence cleared the upgrade threshold), coordinate update (same), `geo_entity_id` fill, and `last_seen_at`/`updated_at` refresh. All of `updateVenue`'s existing drift-protection and `manually_edited_fields` guard logic still applied — but the *input* to that logic was loser-fingerprint-derived data being proposed as an edit to a *different* venue than the fingerprint that produced it.

### After (2026-07-20, this hardening pass)

On a successful redirect:
1. No full-row fetch of the winner. No `updateVenue` call. No `recordMutation`/`recordDiscrepancy` calls (both are only reachable from inside `updateVenue`).
2. `venueIds.set(fp, resolved.winner.id)` — the returned map is populated with only the winner's `id`. Nothing else is read from or written to the winner row.
3. The winner and the tombstone are both left byte-identical to their pre-call state.

**Contract statement (also documented inline in `backend/venues.js`):** *"A redirect proves only that an event belongs to the winner. It does not prove that data associated with the tombstone fingerprint is safe to apply to the winner."*

`last_seen_at`: investigated per the instruction ("if it must be refreshed, implement it as an explicit, narrowly scoped operation"). No consumer of `venues.last_seen_at` exists anywhere in the codebase (`grep -rn "last_seen_at"` across `backend/`, `pipeline/`, `api/`, `src/` finds only its own write site in `updateVenue` and its `schema.sql` column definition — nothing reads it). Per the instruction's stated preference ("prefer no winner mutation... unless repository behavior clearly requires it"), **no mutation was added**. This is a decision, not an oversight — flagged in §9 as a remaining open point in case future code starts reading that column.

---

## 3. Proof that winner and loser remain immutable

Proven at the `syncVenuesShadow` level (not just at the already-tested `resolveActiveWinner` level, which never called `updateVenue` in either version) via `pipeline/test/venue-shadow-link-only.test.ts`, using a full mock Supabase client that records every `.insert`/`.update`/`.delete` call against every table:

| Test | Proves |
|---|---|
| "successful redirect is link-only" | Returned map carries the winner's id; zero `venues` table writes (`insert`/`update`) occur |
| "winner editorial fields remain byte-identical" | Winner row deep-equals its pre-call snapshot after a redirect where the representative event carries *deliberately different* city/coords/confidence than the winner already has (the strongest possible test — if any drift-upgrade logic fired, this would catch it) |
| "loser remains byte-identical" | Tombstone row deep-equals its pre-call snapshot |
| "only event venueId and venueFingerprint change" | `syncVenuesShadow`'s own return contract is `Map<fingerprint, id>` only — no other shape is possible |
| "optional last_seen_at update is not performed" | Zero `update` calls reach `venues` for the winner; `last_seen_at` unchanged |
| "invalid-chain existing event preserves its current link" | Regression check: the link-only change did not alter the pre-existing invalid-chain fail-closed behavior from the 2026-07-19 pass |
| "flag off reproduces legacy behavior exactly" | With `VENUE_LINK_FOLLOW_MERGES` unset, the tombstone is still updated as-is (byte-identical to pre-loop `main` behavior) — proves the link-only change is scoped to the `on`-flag redirect path only, not a regression to the off-path |

All 7 pass. Additionally, `pipeline/test/venue-tombstone-chain.test.ts` (from the 2026-07-19 pass, unchanged) continues to pass — it tests `resolveActiveWinner` in isolation, which never performed writes in either version, so it required no update.

---

## 4. Real-code dry-run architecture

**Problem with the 2026-07-19 dry-run report:** its "read-only production-data simulation" (§ method 2 of the original dry-run report) was a standalone script that **reimplemented** the split-lookup and chain-resolution algorithms in-memory, rather than calling the actual `warmRules`/`applyRules`/`resolveActiveWinner` functions. That script has been deleted (per the original report's own note) and is not reused here.

**This pass's harness** (`scripts/editorial-integrity-dryrun.mjs` + `scripts/lib/fail-closed-supabase.mjs`) imports and calls the real, unmodified production functions:

- `warmRules()` (`pipeline/lib/rules/rule-registry.js`) — actually warms from live `canonical_rules`.
- `lookupGeoRule` / `lookupVenueRule` — exercised indirectly through `applyRules`.
- `applyRules()` (`pipeline/lib/rules/rule-engine.js`) — called once per live event with `VENUE_RULES_MODE=dryrun` and `RULES_PROVIDER_CONTEXT=on`, synthesizing only the Stage 2/3 inputs (`geoRes`/`venueRes`) that the mandatory unit tests already use the same synthesis pattern for (empty/unresolved) — not a reimplementation of `applyRules` itself, which is the real function.
- `resolveActiveWinner()` (`backend/venues.js`) — called once per live merged venue.
- `decideVenueLink()`, `buildPreserveMap()`, `findAtRiskEventIds()` (`pipeline/lib/venue/venue-link-enrichment.js`) — exercised over a sample of live events.

**How the write-block works:** `backend/db.js` exports a single `supabase` client instance (a plain object). The harness imports that module *first*, snapshots the original `.from`/`.rpc` methods bound to the real client, wraps that snapshot with `makeFailClosedClient()`, and then monkey-patches the **same object's** `.from`/`.rpc` properties with the wrapped versions. Every other module that later does `import { supabase } from '../../backend/db.js'` (ESM module singleton — same object reference) gets the patched client. Read methods (`select`, `eq`, `in`, `not`, `order`, `limit`, `range`, `single`, `maybeSingle`, etc.) pass straight through to the real client; `insert`/`update`/`upsert`/`delete` and any non-allow-listed RPC throw `WriteAttemptError` immediately, before any network call.

A monkey-patch self-recursion bug was found and fixed during development of this harness: the first version built the fail-closed wrapper directly around the live `realSupabase` object, then patched `realSupabase.from` in place — so the wrapper's internal call to `realClient.from(table)` recursed into itself infinitely (`Maximum call stack size exceeded`). Fixed by snapshotting the original bound methods into a separate frozen object *before* patching, and building the wrapper around that snapshot instead of the live object.

---

## 5. Blocked write operations

The adapter (`scripts/lib/fail-closed-supabase.mjs`) intercepts, for every `supabase.from(table)` chain:

- `insert`
- `update`
- `upsert`
- `delete`

And for `supabase.rpc(name, args)`: every RPC name, unless explicitly present in `RPC_READ_ALLOWLIST` (currently empty — no RPC is called by any of the modules this harness exercises, so nothing needed allow-listing).

Each blocked call throws `WriteAttemptError` (loudly — not a silent no-op) and additionally invokes an `onWriteAttempt` callback *before* throwing, so the harness can record the attempt even in code paths that wrap the call in a `try/catch` (most pipeline write call sites are deliberately written this way — "never throws" — see `backend/venues.js` header). The harness's top-level `.catch()` additionally treats an *unguarded* `WriteAttemptError` (one that escapes every try/catch and reaches `main().catch()`) as a fatal script error with exit code 1, distinct from a *caught-and-logged* attempt (which is reported in the JSON output's `write_block.write_attempts` array with exit code 0 — the harness working as designed, not crashing).

Proven by `pipeline/test/fail-closed-supabase.test.ts` (9 tests): all 4 write methods throw; the thrown error carries the correct `table`/`method`; `onWriteAttempt` fires even when the caller swallows the error; a write reached mid-chain (after `.select().eq()...`) is still blocked, not just a first-call write; non-allow-listed RPCs are blocked; read methods pass through unchanged with correct results.

---

## 6. Actual-code dry-run results (live, read-only, 2026-07-20)

Run: `node --env-file=.env.local scripts/editorial-integrity-dryrun.mjs --json`, against the live Supabase project, with the fail-closed adapter installed for the entire run.

```json
{
  "write_block": { "write_attempts_blocked": 0 },
  "performance": { "elapsed_ms": 31928, "events_count": 52952, "venues_count": 2199 },
  "rule_evaluation": {
    "geo_rule_fires": 840,
    "venue_rule_fires": 4554,
    "venue_rule_dryrun_stats": { "evaluated": 4554, "wouldChange": 4554 },
    "would_change_by_rule": "184 distinct rules, sum of counts = 4554"
  },
  "tombstone_resolution": {
    "merged_venues_total": 207,
    "redirected_successfully": 207,
    "hop_distribution": { "1": 207 },
    "invalid_chain_occurrences": 0,
    "invalid_chain_by_reason": { "missing": 0, "cycle": 0, "max_hops": 0 }
  },
  "link_enrichment": { "decisions_sampled": 200 }
}
```

**Zero write attempts across the entire run** — the primary safety proof this harness exists to produce.

**⚠ RETRACTED — corrected in `editorial-integrity-pipeline-dryrun-correctness-2026-07-20.md`.** The paragraph originally here claimed the 4,554 figure "should be treated as authoritative... the number future activation planning should reconcile against." That claim was wrong: this run passed `venueRes.top_candidate = undefined` for every event regardless of that event's actual persisted `venue_id` (see the harness code at the time — `emptyVenueRes`), so `current_venue=null` was logged even for already-assigned events, and every one of those was counted as "would change" even where the rule agreed with the existing assignment. 4,554 measures "would this rule apply against a blank slate," not "would this rule change the current production assignment." It is **not** authoritative and must **not** be used for activation planning. The corrected run (real `applyRules()`, real persisted-`venue_id` baseline) found **3,788 changed assignments, of which only 21 are true reassignments** — see the correctness report for the full per-rule breakdown and reconciliation against the 2026-07-19 audit's 3,289 and the first dry-run report's 3,389.

`geo_rule_fires: 840` and `venue_rule_fires: 4554` — evaluated with `RULES_PROVIDER_CONTEXT=on`, so this also empirically re-confirms the provider-scoped geo rules (audit Appendix B's 35 rules, including the 8 SUSPECT ones) are live and reachable the moment that flag is set, consistent with the 2026-07-19 report.

`tombstone_resolution`: 207/207 merged venues redirect successfully to an active winner, all at 1 hop, zero invalid chains — matches the 2026-07-19 audit and dry-run report exactly, and is now confirmed via the real `resolveActiveWinner` function rather than a reimplementation.

Full JSON output and the harness script itself remain in the repository (`scripts/editorial-integrity-dryrun.mjs`, `scripts/lib/fail-closed-supabase.mjs`) as a reusable, checked-in tool — unlike the 2026-07-19 iteration's throwaway probe scripts, this one follows the project's existing `scripts/*-audit.js` / `--dry-run` convention (see `pipeline/generate-venue-candidates.js`) and can be re-run at any time before a future activation decision.

---

## 7. Tests and checks

| Suite | Result |
|---|---|
| `npx vitest run pipeline/test/` | **185/185 passed** (10 files: 6 from the 2026-07-19 pass + 4 new from this hardening pass, contributing 37 new tests: 7 link-only + 9 fail-closed adapter + 5 real-applyRules-projection + 16 feature-flag-live-read) |
| `npx vitest run` (full repo) | 603/621 passed; 18 failures, all in `src/test/` — see §8 for the corrected characterization |
| `npx eslint` on all 10 touched/new files | clean, zero errors/warnings |
| `npx tsc --noEmit -p .` | clean, zero errors (full project) |
| `npm run build` | succeeds (pre-existing chunk-size warning only, unrelated) |
| `node --env-file=.env.local scripts/editorial-integrity-dryrun.mjs` | real-code dry-run, 0 write attempts (§6) |

### Required-test checklist

| Required test | File | Status |
|---|---|---|
| successful redirect is link-only | `venue-shadow-link-only.test.ts` | ✅ |
| winner editorial fields remain byte-identical | `venue-shadow-link-only.test.ts` | ✅ |
| loser remains byte-identical | `venue-shadow-link-only.test.ts` | ✅ |
| only event venueId and venueFingerprint change | `venue-shadow-link-only.test.ts` | ✅ |
| optional last_seen_at update, if retained, changes no other field | `venue-shadow-link-only.test.ts` | ✅ (retained as "not performed" — see §2) |
| invalid-chain existing event preserves its current link | `venue-shadow-link-only.test.ts` (regression) + `venue-link-enrichment.test.ts` (2026-07-19) | ✅ |
| invalid-chain new event remains unresolved | `venue-link-enrichment.test.ts` (2026-07-19, unaffected by this pass) | ✅ |
| write-blocking dry-run adapter fails on every write method | `fail-closed-supabase.test.ts` | ✅ |
| real applyRules dry-run output matches the read-only audit projection | `real-applyRules-dryrun-projection.test.ts` | ✅ |
| per-provider VENUE_RULES_MODE override | `feature-flag-live-read.test.ts` | ✅ |
| invalid flag values default to off | `feature-flag-live-read.test.ts` | ✅ (also caught and fixed a real bug — see §9) |

---

## 8. Corrected evidence claims

### 8.1 Transient tombstone observation (dry-run report §9)

Original claim: "direct evidence that the tombstone-linking race D4 protects against is not merely theoretical — it can occur transiently under live ingest today," with a speculated self-correction mechanism.

**Corrected** (full text now in `editorial-integrity-dryrun-fixture-report-2026-07-19.md` §9): an inconsistent read was observed between two read-only queries run moments apart; no event id, venue id, provider, or timestamp was captured; the cause is unconfirmed; it is not accepted as confirmed evidence of D4 occurring in production; the speculated self-correction mechanism is retracted as unverified; future instrumentation should capture identifiers before drawing conclusions.

### 8.2 Pre-existing test-failure claim (implementation report §4)

Original claim: "confirmed via `git stash` A/B: identical failures occur with this loop's changes fully removed."

**What the stash comparison actually showed:** a *different aggregate count* (43 failed / 541 passed stashed, vs. 18 failed / 566 passed with changes) — not a controlled one-to-one identity check, because the stashed run lacked the loop's own new test files entirely, changing the total test-file set being compared.

**What is accurately supported, and is now the stated claim in both reports:**
- All 148 (2026-07-19) / 185 (this pass) pipeline tests pass.
- All new Editorial Integrity tests pass.
- The full-repo run's failures are exclusively under `src/test/` in every run observed (2026-07-19 and this pass) — never in `pipeline/test/` or any file this loop touched.
- The repository already had unrelated dirty `src/` files before this branch's first commit (git safety report, both iterations) — confirmed still present and still unmodified by this work.
- A stash comparison showed `src/`-side failures also existed without this loop's changes present (weaker than "identical," but still relevant: the failures are not exclusively downstream of this loop's own changes).
- **Strongest available evidence, newly added by this pass:** the exact same 18 named tests (see the list in §7 of the original implementation report and reproduced by this pass's own full-repo run) failed on 2026-07-19 and again on 2026-07-20, across two different days, with this loop's own code changing substantially in between (link-only rewrite, new bug fix, 37 new tests) — while the `src/` files were never touched by this work on either day. Two independent runs naming the identical 18 tests, with the only common factor being the untouched pre-existing dirty files, is meaningful corroborating evidence even though it does not rise to a formally controlled experiment.

---

## 9. Remaining risks

1. **`last_seen_at` staleness on redirected winners.** Because the link-only contract performs zero writes, a winner's `last_seen_at`/`updated_at` will not advance when it only receives events via redirect (as opposed to matching its own fingerprint directly). Confirmed nothing currently reads this column, so there is no present product impact — but if a future feature (e.g. a "stale venue" cleanup job) starts consuming `last_seen_at`, redirected winners could look artificially stale. Flagged for the product owner; not fixed here per the explicit instruction to prefer no mutation.
2. **Rule 267 (Club Paraguay) and the pending merge candidate `4f01b81a`** remain unresolved from the original audit — this hardening pass did not touch rule data or merge candidates (out of scope, and explicitly prohibited: "do not activate any rule").
3. **The 8 SUSPECT provider-scoped GEO rules** are re-confirmed reachable the instant `RULES_PROVIDER_CONTEXT=on` (§6) — still not repaired or disabled, still a hard precondition for any future activation, per both the original loop plan and this pass's live evidence.
4. **RESOLVED (2026-07-20, later same day):** the real applyRules dry-run's 4,554-event figure (§6) has been retracted and corrected — it measured against a blank-slate baseline instead of each event's persisted `venue_id`. The corrected figure is 3,788 changed (21 true reassignments, all traced to the same 4 rules the audit already flagged unsafe), fully reconciled against the 2026-07-19 audit and the first dry-run report in `editorial-integrity-pipeline-dryrun-correctness-2026-07-20.md`.
5. **The invalid-VENUE_RULES_MODE-value bug** (§9.1 below, fixed in this pass) means any prior interactive testing or ad-hoc runs that happened to set a typo'd `VENUE_RULES_MODE` value would have silently evaluated and logged venue rules without applying them — harmless in isolation (nothing was applied), but worth noting as a class of bug: flag-gated code needs its gate validated, not just its apply-path guarded. No evidence this affected any actual run; flagged as a lesson, not an incident.
6. **The write-blocking harness's RPC allow-list is empty by design** — if a future harness iteration needs to call a genuinely read-only RPC (e.g. a read-only helper function), it must be added explicitly to `RPC_READ_ALLOWLIST` with justification; forgetting this will correctly fail loudly rather than silently permit an untrusted RPC.

### 9.1 Bug found and fixed during this hardening pass

`pipeline/lib/rules/rule-engine.js`'s `getVenueRulesMode()` read `process.env.VENUE_RULES_MODE` and used it directly as `globalMode` with only a `?? 'off'` fallback for the *unset* case — it never validated the value was one of the three legal strings (`off`/`dryrun`/`on`). A garbage/typo value (e.g. `VENUE_RULES_MODE=ON` — wrong case) would pass the `venueMode !== 'off'` gate later in `applyRules`, causing the venue rule to be **evaluated and logged** (as if in dryrun mode) even though it correctly would never be *applied* (the separate `venueMode === 'on'` check for `applyVenueRule` would still be false for a non-exact-`'on'` value). Net effect: no data would ever have been mutated by this bug, but venue rules could be silently evaluated/logged under an unintended flag state, undermining the "invalid values must resolve cleanly to off" requirement. Fixed with an explicit `VALID_VENUE_RULES_MODES` allow-list check on both the global and per-provider value; verified by 16 new tests in `feature-flag-live-read.test.ts`, including 7 parameterized invalid-value cases (`"ON"`, `"true"`, `"1"`, `"yes"`, `"enabled"`, `"  on  "`, `""`).

---

## 10. Recommendation

**A production-connected, non-writing dry run is safe to approve as the next iteration**, on the following basis:

- Change 3 now has a link-only contract, proven immutable for both winner and loser at the `syncVenuesShadow` level (not just the previously-tested `resolveActiveWinner` level), closing the exact gap the review correctly identified — the earlier version's `updateVenue` call on the winner was the one piece of this loop's design that could have caused unintended, hard-to-audit data drift.
- `VENUE_LINK_FOLLOW_MERGES` remains off by default, per instruction, pending the product owner's explicit decision (unchanged from the 2026-07-19 report's §5 item 1, not resolved by this pass — it was never in scope to resolve).
- The real-code dry-run harness (§4–§6) is now the authoritative tool for observing what any future activation would do, and it ran cleanly against live production data with **zero write attempts**, using the actual shipped functions rather than a parallel reimplementation. This is a materially stronger safety proof than the 2026-07-19 report's standalone-script simulation.
- A real bug (§9.1) was found and fixed by writing the required flag-behavior tests, and 37 new tests now cover exactly the boundary conditions (live env-reads, per-provider precedence, invalid-value defaulting, link-only immutability, write-blocking) that a production-connected dry run would otherwise be the first thing to exercise.
- Both language corrections (§8) are now in place in the source reports; no unverified claim currently stands as "confirmed" in either document.

The specific next step this recommendation licenses is: run `VENUE_RULES_MODE=dryrun RULES_PROVIDER_CONTEXT=on` (and, separately, `VENUE_LINK_FOLLOW_MERGES=on`) against a **live pipeline execution** in a controlled environment where the fail-closed adapter (or an equivalent staging-database safeguard) is still in place, with the 8 SUSPECT GEO rules repaired or disabled first, exactly as both the original loop plan's sequencing and this pass's evidence continue to require. That is a distinct, separately-approved iteration — not authorized by this report.
