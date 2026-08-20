# Editorial Integrity Loop — Implementation Plan (D1 + D2 + D4 only)

**Date:** 2026-07-19 · **Status: PLAN ONLY — nothing below is implemented.**
Governing decision: `docs/decisions/2026-07-19-venue-identity-independent-of-geo.md` (ADR principle 6: editorial authority outranks later ingestion).
Evidence base: `venue-override-rule-audit-2026-07-19.md` (rule audit) + re-verified code findings at Safari HEAD `d5fd46a`.

**Scope discipline:** exactly three fixes — D1 (venue rules evaluated against the wrong input), D2 (provider context never reaches rule evaluation), D4 (fingerprint linking ignores tombstones). No geocoding changes, no fingerprint changes, no merging, no historical edits, no Identity V2.

---

## Verified current behavior (all `[C]`, re-checked this iteration)

| Defect | Current behavior | Where |
|---|---|---|
| D1 | `applyRules` → `lookupRule(rawEvent.raw_location, rawEvent.provider)` is the **only** rule probe; `raw_location` is a city string in every normalizer. VENUE_OVERRIDE rules store venue names (`merge_venue_pair` step 8: `match_raw_location = drop_v.canonical_name`). No code path evaluates `venue_hint`. ⇒ 0 of 207 venue rules can ever match. | `pipeline/lib/rules/rule-engine.js:24`, `rule-registry.js:47-56`, workbench migration `20260713_merge_transfer_genres.sql:194-212` |
| D2 | No normalizer emits `provider`; `buildEventSpatialState(event, providerName, …)` holds `providerName` but does not pass it to `applyRules`; `lookupRule`'s provider-key branch (`if (provider)`) is therefore always skipped; only global (`''`) rules are reachable. Global-fallback semantics already exist and are correct (provider key first, then global). | `pipeline/integrate.js:479-531`, `rule-engine.js:23-24`, `rule-registry.js:51-55` |
| D4 | `syncVenuesShadow` selects `venues` by fingerprint **without** filtering/following `merged_into`; a tombstone hit is `updateVenue`d (tombstone keeps mutating) and its id is returned; `upsertEvents` (`onConflict:"id"`, full row) then writes that id into `events.venue_id` — for **new and already-existing events alike**, so a re-ingested event that was merge-repointed to the winner is silently reverted to the loser. Chains >1 hop are constructible (G4/G5 allow A→B then B→C); cycles are **not** constructible via the RPC (G4 rejects any keep with `merged_into` set). Today: 0 chains, 0 cycles, 0 tombstone-linked events — this fix is a **regression guard**, not an emergency. The public `api/venue.js` already follows chains defensively (visited-set + MAX_HOPS); the ingest path and event feeds do not. | `backend/venues.js:370-401`, `backend/queries.js:89-91`, `api/venue.js:45-73` |

---

## Change 0 (precondition) — port disabled-rule filtering to Safari main

Confirmed gap `[C]`: `canonical_rules.status` + `disable_rule`/`enable_rule`/`correct_rule` RPCs exist in the DB (workbench migration `20260629_canonical_rules_status.sql`, applied), and that migration's own text says *"Safari pipeline must add `.neq('status','disabled')` to fetchRules()"* — but that one-line filter lives only on the **unmerged** Safari branch `feat/canonical-rule-status` (`f822e8d`/`0ffdec0`). On `main`, disabling a rule via Workbench has **no pipeline effect**. Harmless today (D1/D2 keep those rules dead anyway), but sequencing step 2 ("repair or disable unsafe rules") is a no-op without it.

| Aspect | Detail |
|---|---|
| Repository / file / function | Safari · `pipeline/lib/rules/rule-registry.js` · `fetchRules()` |
| Change | Add `.neq('status','disabled')` to the `canonical_rules` select (port the two-commit branch or cherry-pick; branch also carries a test `rule-registry-disabled.test.ts`). |
| Flag / rollback | None needed — behavior change is nil while D1/D2 remain unfixed, and afterwards it is exactly the documented contract. Rollback = revert commit. |
| Acceptance | A rule disabled via `disable_rule` is absent from the warmed map (unit test from the branch). |

## Change 1 — D1: split rule lookup by rule type

| Aspect | Detail |
|---|---|
| Repository / file / function | Safari · `pipeline/lib/rules/rule-registry.js` (`warmRules`, new `lookupGeoRule`, new `lookupVenueRule`) · `pipeline/lib/rules/rule-engine.js` (`applyRules`) |
| Current behavior | One `ruleMap` keyed `text::provider` regardless of `type`; one probe with the city string. |
| Proposed behavior | At warm time, split into two indexes by `rule.type`: `geoRuleMap` (GEO_OVERRIDE + NOISE_FILTER) and `venueRuleMap` (VENUE_OVERRIDE). `applyRules` probes **both, with different inputs**: `lookupGeoRule(raw_location, provider)` and `lookupVenueRule(venue_hint, provider)`. `raw_location` is never used for venue rules and `venue_hint` never for geo rules. |
| Contract change | **GEO_OVERRIDE lookup contract:** input = Stage-1 `raw_location` (city/location string), normalized `lower(trim())`; output may set `final_geo_id`/`final_city_key`. **VENUE_OVERRIDE lookup contract:** input = Stage-1 `venue_hint` (venue name string), same normalization; output may set `final_venue_id` only. A single event can match one of each; both apply independently (geo rule decides geography, venue rule decides venue). `RuleApplicationResult.applied_rules` may now contain up to 2 entries. `resolution_mode` precedence when both fire: `manual_override` (either) wins over inferred modes. |
| Dependencies | None on other changes (works with D2 unfixed: venue rules then match globally only). |
| Expected side effects | Up to 3,289 event assignments change **if fully activated** (audit §6) — which is exactly why activation is flag-gated and staged (see sequencing). Dry-run mode makes the effect observable with zero writes. |
| Feature flag | `VENUE_RULES_MODE` = `off` (default; current behavior, venue map not even consulted) / `dryrun` (evaluate + log `[rule:venue:dryrun] event=… rule=… current_venue=… would_assign=…`, do not alter results) / `on`. Optional per-provider override `VENUE_RULES_MODE_<PROVIDER>` mirroring the established `VENUE_MATCHER_V2_*` pattern. **Planned activation order: scraped providers first (alpogo, autoentrada, edenentradas — total observable effect ≈6 events), TM last and only per reviewed rule class.** |
| Rollback | Set flag to `off` — no DB state involved; rule assignments already written revert on the affected events' next ingest only if the flag change precedes it, so also document: rollback = flag off + optionally re-run provider ingest (assignments self-correct because the fingerprint path reasserts). |
| Automated tests | Unit: venue rule matches `venue_hint` not `raw_location`; geo rule matches `raw_location` not `venue_hint`; both-match case sets both finals; NOISE_FILTER stays on the geo path; dryrun mode leaves `RuleApplicationResult` untouched while logging. |
| Production-data verification | Read-only: after dryrun over one full pipeline run, diff the logged would-assign set against the audit's per-rule `projected_changes` (must agree within feed-freshness tolerance). |
| Browser verification | Workbench Conflictos + VenueCandidates render unchanged with flag `off`/`dryrun` (no API contract change). |
| Acceptance criteria | With `dryrun`: zero result-object changes, logs list would-be assignments per rule id. With `on` for scraped providers: the ≈6 non-TM projected changes occur and match the audit's list; no TM assignment changes while TM flag is off. |

## Change 2 — D2: carry provider context to rule evaluation

| Aspect | Detail |
|---|---|
| Repository / file / function | Safari · `pipeline/integrate.js` (`buildEventSpatialState`) · `pipeline/lib/rules/rule-engine.js` (`applyRules` signature) |
| Current behavior | `applyRules(event, geoFinal, venue, conflicts)`; provider read from nonexistent `rawEvent.provider` → always undefined. |
| Proposed behavior | Pass provider explicitly: `applyRules(event, geoFinal, venue, conflicts, providerName)`. Do **not** rely on a normalizer-set field — the orchestrator already owns the canonical value. |
| Contract change | **Field name:** `providerName` (5th parameter). **Source:** the `PROVIDERS[].name` registry constant in `integrate.js` — already canonical lowercase keys (`alpogo`, `autoentrada`, `plazadelamusica`, `quality`, `ticketmaster`, `edenentradas`), identical to the `match_provider` values Workbench writes (verified in live rules: `alpogo`, `autoentrada`, `edenentradas`, `ticketmaster`) `[C]`. **Fallback semantics:** unchanged and already correct in `lookupRule`: provider-scoped key first, global key second. **Precedence:** provider-scoped beats global on the same normalized text (existing behavior, now reachable). |
| Dependencies | Independent of Change 1 mechanically, but sequenced together because both alter which rules fire. **Precondition from the audit:** repair or disable the 8 SUSPECT provider-scoped GEO rules (audit Appendix B) *before* enabling — otherwise `new norfolk→new-york-au`-class mislabels go live. Repair/disable is an operator action through existing Workbench rule tooling (or a targeted rule-status change), not part of this code change. |
| Expected side effects | 35 provider-scoped GEO rules become reachable (27 plausible, 8 suspect). Effect is on event **geo labels/`geo_entity_id`**, not venue assignment. |
| Feature flag | `RULES_PROVIDER_CONTEXT` = `off` (default; pass `undefined`, preserving today's behavior) / `on`. Cheap and honest: the flag gates only the parameter value. |
| Rollback | Flag `off`. Labels rewritten while `on` revert on affected events' next ingest after the flag returns to `off`. |
| Automated tests | Unit: provider-scoped rule beats global for same text; no provider-scoped match falls through to global; `undefined` provider reproduces byte-identical current behavior. |
| Production-data verification | Read-only: for the 5 `resolution_failed` conflict clusters, confirm post-activation runs stop re-firing them (their provider-scoped rules now apply) or reclassify them with evidence. |
| Browser verification | Workbench conflict queue: previously `resolution_failed` clusters transition (auto_resolved) after the next pipeline run instead of persisting. |
| Acceptance criteria | Provider-scoped rule fixture fires only for its provider; global fallback intact; the 8 suspect rules are disabled/repaired before `on`; ≥1 real `resolution_failed` cluster resolves in production. |

## Change 3 — D4: follow merged_into at link time

| Aspect | Detail |
|---|---|
| Repository / file / function | Safari · `backend/venues.js` (`syncVenuesShadow`; small helper `resolveActiveVenue(existingMap/venueRow)`) |
| Current behavior | Fingerprint hit returns the row as-is; tombstones get updated and linked. |
| Proposed behavior | When the fingerprint hit has `merged_into` set: follow the chain in-process to the active winner (loop with visited-set, MAX 10 hops — mirror `api/venue.js resolveVenueChain` semantics); link events to the **winner's id** (and winner's fingerprint in `events.venue_fingerprint`, matching what `merge_venue_pair` writes); **do not `updateVenue` the tombstone** (skip drift updates on merged rows entirely — the winner is the live record; apply the update to the winner instead only for `last_seen_at`, never coords/city, to avoid cross-fingerprint drift `[SI: conservative choice — confirm with owner]`). Invalid chain (missing row, >10 hops) or cycle (visited-set hit): log `[venue:chain_invalid]`, **fail open to today's behavior for that fingerprint** (link as-is) so ingest never hard-fails, and emit a warning counter. |
| Contract change | `syncVenuesShadow`'s returned `Map<fingerprint, venueId>` now maps to the *active winner* id for merged fingerprints. `venue_merge_event_log`-based rollback is unaffected (it restores by explicit event ids). Auditability preserved via a structured log per redirect: `[venue:tombstone_redirect] fp=… loser=… winner=… hops=…`, plus (optional, additive) a `venue_mutations` row `mutation_type='link_redirected'` — decision point for the owner; default plan is log-only to keep the loop write-minimal. |
| Dependencies | None. Independently shippable; safest of the three. |
| Expected side effects | New/re-ingested events land on winners; tombstones stop mutating. Today's realized delta ≈0 (0 tombstone-linked events exist) — this is a forward guard. |
| Feature flag | `VENUE_LINK_FOLLOW_MERGES` = `on` by default proposed, `off` restores current behavior (flag exists purely as an emergency valve given the near-zero behavioral delta). |
| Rollback | Flag `off`; no data migration; any winner-links written are exactly what `merge_venue_pair` would have written — no cleanup needed. |
| Automated tests | Unit: 1-hop redirect; 2-hop chain; missing intermediate row → fail-open + warning; synthetic cycle fixture → fail-open + warning (cycle can't arise via RPC but the guard must hold); tombstone not mutated. |
| Production-data verification | Read-only SQL: `events.venue_id` ∩ merged venue ids stays 0 across subsequent runs; tombstone `updated_at` values stop advancing. |
| Browser verification | Workbench VenueCatalog: merged venues' event counts stay 0; winners accumulate. Safari public: `/venue/:id` of a tombstone still 302s to winner (unchanged path). |
| Acceptance criteria | All unit fixtures green; 0 tombstone-linked events after 14 days of runs; no `[venue:chain_invalid]` occurrences in steady state. |

---

## Mandatory sequencing (rule activation is NOT part of the code merge)

1. **Audit and classify every rule** — done (`venue-override-rule-audit-2026-07-19.md`: 152 SAFE_GLOBAL / 51 REVIEW / 2 AMBIGUOUS / 2 CROSS_COUNTRY; +8 suspect GEO rules).
2. **Repair or disable unsafe rules** — operator pass over: 282 (retarget to the México venue or merge the twins first), 286 (fix AR-labeled twin), 213 & 258 (disable or country-scope), the 51 REVIEW set (approve per rule class), the 8 suspect GEO rules. Uses the existing `disable_rule` RPC (Workbench migration 20260629) — **requires Change 0 first**, since Safari `main` does not yet honor `status='disabled'` at warmup `[C]`.
3. **Read-only dry-run instrumentation** — `VENUE_RULES_MODE=dryrun` + `RULES_PROVIDER_CONTEXT=on` in a non-writing context (or dryrun logs only), one full pipeline cycle.
4. **Measure** — diff dry-run would-assign set vs audit projections; produce per-provider, per-rule counts.
5. **Review high-risk changes** — every rule whose dry-run set >20 events gets explicit sign-off.
6. **Enable behind flags** — scraped providers first (`VENUE_RULES_MODE_ALPOGO=on`, etc.).
7. **Activate incrementally** — TM last, per rule class (start with the 45 zero-change rules and null_city-origin SAFE_GLOBAL rules).
8. **Verify production behavior** — checks from the verification plan after each step.
9. **Only then consider removing the flags.**

## Out-of-band operator action recommended before any of this

Reject (or hold) pending merge candidate `4f01b81a` (Club Paraguay Güemes → wrong-coords Club Paraguay) — flagged 2026-07-17, still relevant; independent of this loop.
