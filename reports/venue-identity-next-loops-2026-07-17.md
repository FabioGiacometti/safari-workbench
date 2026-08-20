# Venue Identity — Proposed Next Loops (NOT implemented)

**Date:** 2026-07-17 · Companion to `venue-identity-pipeline-audit-2026-07-17.md`
**Status: PROPOSAL ONLY. Nothing below has been implemented. Each loop requires explicit approval before any change.**

Defect references (R1–R5, D1–D4) and evidence live in the main audit. Ordering is deliberate: Loop 1 stops the bleeding and is prerequisite to everything; Loops 2–3 are the architecture change; Loop 4 improves the operator surface; Loop 5 is historical repair (only safe after 1–3); Loop 6 is a separate audit.

Global working rules for all loops:
- Preserve `venues.id` UUIDs and `events.id` — no public identity breaks.
- Every loop ships behind an env flag or is a pure additive migration, with a written rollback.
- Verification is three-layered per loop: automated (tests/scripts), production-data (read-only SQL probes with expected deltas), browser (Workbench/public UI walk-through where relevant).

---

## Loop 1 — Stop new data contamination

**Product outcome:** ingest runs stop minting new duplicate venues, stop inventing wrong coordinates, and stop silently undoing operator merges. The merge backlog stops growing.

**Exact scope (Safari repo unless noted):**
1. **Geocoder confidence gate (R3):** in `pipeline/lib/geocode.js` — request `limit=3&addressdetails=1` from Nominatim; accept a result only if (a) result city/state corroborates the event's city string or the coords fall within the canonical city radius, and (b) result type is a plausible POI/building (reject bare administrative/state matches). Drop the city-less retry (`nominatimQuery(clean + ", Argentina")`) or demote it to "candidate for operator review", never auto-accept.
2. **Quarantine instead of publish (R3/R4):** geocode misses and bbox failures write to a `venue_geocode_quarantine` state (new small table or a `venues.geo_status='unverified'` column) instead of pinning city-centroid/national-default coords onto `venues.lat/lng`. Events keep centroid coords for map display (events already carry `geo_confidence`), but **venue rows** no longer inherit fiction as if it were a location.
3. **Stop `::unknown` fingerprint splits (R1-partial):** in `pipeline/integrate.js` venue sync path — when `city` is null but an existing active venue shares the same name-stem and coords within 200 m, reuse that venue instead of inserting a `::unknown` row (a targeted pre-insert lookup in `syncVenuesShadow`).
4. **D4 fix:** `backend/venues.js syncVenuesShadow` — when the fingerprint hit has `merged_into IS NOT NULL`, follow `merged_into` and link events to the winner.
5. **D1/D2 fix (rule-layer reconnect):** pass `providerName` into `applyRules`; probe `lookupRule` twice — once with `raw_location` (city rules) and once with `venue_hint` (VENUE_OVERRIDE rules). Both are ≤5-line changes in `rule-engine.js`/`integrate.js`.

**Repos/objects:** Safari `pipeline/lib/geocode.js`, `pipeline/integrate.js`, `pipeline/lib/rules/rule-engine.js`, `backend/venues.js`; optionally one additive migration (quarantine column). No Workbench change required.
**Dependencies:** none.
**Risks:** stricter geocoding lowers scraped-event coordinate coverage (more events on centroid display coords — acceptable: they were fictional before); D1 activation makes 207 dormant rules live — must first audit those rules for correctness (read-only pass: every rule's `venue_id` must point to an active venue; flag any pointing at tombstones).
**Rollback:** env flags `GEOCODE_STRICT=off`, `RULES_VENUE_LOOKUP=off`; D4 fix is behavior-safe (linking to winner is what merge intended) but revert = one-line.
**Automated verification:** unit tests for the gate (fixture: "Club Paraguay, córdoba" Nominatim mock returning Formosa → rejected); test that `syncVenuesShadow` follows `merged_into`; test `lookupRule` fires on venue_hint for a VENUE_OVERRIDE fixture.
**Production-data verification (read-only):** after one week of runs — zero new `::unknown` fingerprints; zero new venues within 1 km of a city centroid with `geo_confidence ≥ 0.9`; zero new events with `venue_id` pointing at `merged_into IS NOT NULL` rows.
**Browser verification:** Workbench VenueCandidates queue shows no new `null_city` candidates; public map shows no new venues at the BA/Córdoba centroid pins.
**Acceptance criteria (measurable):** new-venue creation rate for known providers drops (baseline: capture `venuesCreatedThisRun` logs for a week before/after); 0 new null_city candidates in 14 days; the 5 `resolution_failed` clusters re-evaluated after D2 fix — expected to transition or be explainable.

---

## Loop 2 — Simplify/correct venue identity resolution

**Product outcome:** one physical venue ⇒ one venue row, regardless of name qualifiers or city-label drift. Merges become rare editorial events instead of routine cleanup.

**Exact scope:**
1. **Capture provider venue IDs (D3):** additive columns `venues.provider_venue_ids jsonb` (e.g. `{"ticketmaster":"KovZpZA7AAEA"}`) and keep `_embedded.venues[0].id` in `normalizeTmEvent`. Matching order for TM events becomes: provider-ID hit → done. (Also capture TM venue address/postal while there — currently discarded.)
2. **Demote city out of the identity key:** introduce `identity v2`: venue resolution = (a) provider ID, else (b) name-stem match constrained by **coordinate proximity** (real coords only — quarantined coords don't count) and country bbox, else (c) create. The `fingerprint` column stays as a legacy lookup alias (do NOT drop or re-key existing rows in this loop); new code writes `fingerprint` for compatibility but stops using it as the decision key. Run in `compare` mode first (the codebase already has the V1/V2 shadow-compare pattern to copy — `resolveVenueCompare`).
3. **Name-stem improvement (R2):** extend fingerprint/stem normalization to strip neighborhood suffixes present in the venue's own city/neighborhood alias set ("Güemes"), and treat "room/stage/hall - N" TM patterns as sub-spaces of a parent venue (store as alias, not identity) — behind the same compare mode.
**Repos/objects:** Safari `shared/venue-fingerprint.js` (additive helpers), `pipeline/lib/venue/venue-matcher.js`, `pipeline/lib/normalize/ticketmaster.js`, `backend/venues.js`; migrations: additive columns only.
**Dependencies:** Loop 1 (coords must be trustworthy before they can anchor identity).
**Risks:** over-merging (two genuinely distinct same-named venues in one city). Mitigation: compare-mode diff logs reviewed for ≥2 weeks; conservative distance threshold (≤250 m with real coords); anything ambiguous → merge-candidate queue instead of auto-attach (the queue becomes the *intended* ambiguity channel).
**Rollback:** per-provider mode flags exactly like `VENUE_MATCHER_V2_*` (`off`/`compare`/`on`); no destructive rewrites — rows created under v2 are ordinary rows.
**Automated verification:** golden-fixture suite from the case studies: Club Paraguay±Güemes → 1 venue; Uniclub caba/BA → 1; Sergio Magaña México ≠ any AR venue; Fenway "Houston"/"Quincy" → 1 via provider ID; CC Bula ≠ Posadas 1017.
**Production-data verification:** compare-mode diff report: % of events whose venue assignment changes, manually sampled; expected: near-zero changes for already-clean venues, consolidation only on known-fragmented stems.
**Browser verification:** Workbench VenueCatalog search for the case-study names shows single active rows post-activation (after Loop 5 cleanup) and no new variants.
**Acceptance criteria:** with v2 `on` for all providers, 30 days produce **zero** new fingerprint-split duplicates among the 50 known fragmented stems; new merge candidates in 30 days < 5 (vs 207 historical).

---

## Loop 3 — Redefine the role of geographic canonicalization

**Product outcome:** geo canonicalization becomes derived display/administrative metadata; it can no longer fragment identity or fabricate coordinates. Scraped-source triage keeps working.

**Exact scope:**
1. Venue `city` becomes a **display label** sourced: provider city (structured) → operator → canonical entity display name (scraped fallback). It is never null-vs-value significant for identity (Loop 2 already removed it from the key).
2. `geo_entity_id` on venues/events stays, explicitly documented as derived metadata; the pipeline may *fill* it but nothing downstream may *gate* on it (today: nothing does — codify that).
3. Centroids: `finalizeGeo` may still use entity centroids for **event display coords** (with low `geo_confidence`, as today), but never writes them to `venues.lat/lng` (done in Loop 1.2 — this loop documents and enforces it with a DB CHECK or code assertion).
4. Consolidate the three centroid tables: `city-coords.json` (public ranking) reads from `geo_entities` via a small build step, or vice-versa — one source, pick the cheaper direction. (Also unblocks the 30-city ranking limitation.)
5. Keep `resolution_conflicts` + rules workflow for scraped sources; retire the TM auto-seed (`seedTmCities`) **or** keep it but mark seeded entities `source='provider'` and exclude them from any editorial-required lists — decision point for the product owner.
**Repos/objects:** Safari `pipeline/integrate.js`, `backend/tm-city-seeder.js`, `data/city-coords.json` build; docs in both repos; Workbench unchanged functionally.
**Dependencies:** Loops 1–2.
**Risks:** low — public reads don't consume the model (verdict doc §2). Main risk is documentation drift; mitigate by updating both CLAUDE.md files in the same PR.
**Rollback:** revert PR; no data migration involved.
**Automated verification:** grep-level architectural test (CI check) asserting no identity-path import of geo-entity modules; existing pipeline tests green.
**Production-data verification:** venue coordinate distribution — count of active venues within 1 km of any entity centroid must be monotonically non-increasing.
**Browser verification:** public city filter and map behave identically before/after (spot-check Córdoba/CABA feeds).
**Acceptance criteria:** zero venue rows with centroid-sourced coords created after activation; one centroid source of truth; conflict queue functionality unchanged (operator can still resolve ORPHAN_CITY end-to-end).

---

## Loop 4 — Improve Workbench diagnosis and resolution

**Product outcome:** operators see *why* the system believes two venues are the same, never see centroid-fiction pairs, and their corrections visibly propagate.

**Exact scope (Workbench repo):**
1. Duplicates report / candidate list: badge coordinate provenance (`real geocode` / `provider` / `centroid` / `quarantined`); **suppress or down-rank pairs whose only link is shared centroid coords** (R4/Case 10).
2. Candidate detail: show both venues' evidence (aliases, event samples, provider, coords provenance, distance) side-by-side; require an override reason when merging across different real-coordinate locations >1 km apart (would have stopped the pending Club Paraguay inversion, Case 1.5).
3. Rollback completeness (Appendix B gaps): extend `rollback_venue_merge` to remove the merge-added alias from the winner and revert a merge-coalesced city — mirror the `transferred_genre_ids` pattern with `transferred_alias`/`coalesced_city` columns.
4. Surface rule status: for each merged candidate, show whether its VENUE_OVERRIDE rule is live and *matching anything* (post-D1 fix), so "resolution_failed" stops being invisible.
**Repos/objects:** Workbench `src/VenueCandidates.jsx`, `src/api/handlers/candidates.js`, `src/api/handlers/venues.js`; one migration extending the rollback RPC (surgical CREATE OR REPLACE, per project convention).
**Dependencies:** Loop 1 items 4–5 (D1/D4) for rule-status truthfulness; otherwise independent — can run in parallel with Loop 2.
**Risks:** RPC change touches the live merge machinery — follow the project's proven "surgical migration + verification transaction" pattern (memory: verify live function body first).
**Rollback:** re-apply prior function bodies from `20260713_export_merge_rpcs.sql` lineage; UI revert.
**Automated verification:** RPC transaction test (BEGIN…ROLLBACK) per the pattern in `20260713_merge_transfer_genres.sql`; UI unit tests for provenance badges.
**Production-data verification:** merge→rollback round-trip on two throwaway venues restores aliases/city exactly.
**Browser verification:** operator walk-through: propose, approve, merge, rollback; confirm badges, override-reason gate, and rule status display.
**Acceptance criteria:** 0 centroid-only pairs shown by default; every merge across >1 km real coords carries a recorded reason; rollback leaves winner byte-identical (aliases, city, genres) to pre-merge.

---

## Loop 5 — Repair historical data safely

**Product outcome:** the ~50 fragmented stems, 148 null-city venues, 162 no-geo venues, and centroid-pinned rows converge to single, correctly-located venues — without breaking event links or public URLs.

**Exact scope:** a scripted, reviewed batch pass (read → propose → operator approve → execute via existing merge RPCs):
1. Re-geocode (with Loop 1 gates) all active venues whose coords sit within 1 km of a city centroid or that share coords with ≥3 venues; quarantine failures.
2. Generate merge proposals for the 50 fragmented stems using Loop 2 identity rules; route ALL through `venue_merge_candidates` (never direct UPDATE) so audit/rollback machinery applies.
3. Fix wrong labels contradicting coords (Sergio Magaña `::cordoba` → MX; Teatro II `::cordoba` → MX) via `edit_venue` with `manually_edited_fields` protection.
4. Clean dead/duplicate rules: after D1/D2 fixes, delete or re-key rules whose `venue_id` targets tombstones.
**Repos/objects:** one-off scripts in Safari `scripts/` (dry-run first, like `generate-venue-candidates.js` DRYRUN pattern); all writes through existing RPCs; no schema change.
**Dependencies:** Loops 1, 2, 4 (candidate UI improvements make the review tractable).
**Risks:** bulk merges compound any remaining identity-rule error — cap batches (≤20/day), operator-review every pair (no auto-approve), keep `venue_merge_event_log` as the undo spine.
**Rollback:** per-pair `workbench_rollback_venue_merge` (already exercised in production — Case 4); re-geocode pass writes are confidence-gated updates, revertible from `venue_mutations` old_value snapshots.
**Automated verification:** dry-run report diffed against a hand-verified sample (the 10 case studies as fixtures).
**Production-data verification:** target metrics after completion — active venues sharing exact coords ≥3: from 35 points → <5 (TM multi-hall complexes may legitimately remain); fragmented stems ≥2 fingerprints: 50 → <10 (legitimate chains like House of Blues remain, correctly, as distinct venues); venues with centroid coords + geo_confidence ≥0.9: → 0.
**Browser verification:** case-study venues each render once, in the right city, on the public map and Workbench catalog.
**Acceptance criteria:** the numeric targets above, plus zero rollbacks needed in the final batch week, plus no public event URL breaks (events keep ids; venue merges only repoint `venue_id`).

---

## Loop 6 — Audit artist and organizer identity risks

**Product outcome:** confidence that the artist/organizer layers don't replay this failure mode as they grow.

**Exact scope (audit only, same method as this one):** `events.artist_name/artist_source/external_artist_id` (Signal Capture v0, `schema.sql:604-610`) — verify: TM `attraction.id` is being stored (it is captured in the normalizer — confirm persistence end-to-end); no normalization-derived identity key exists yet for artists (creation-time check); scraped `provider_title` artists ("artist = event title") are flagged as low-trust; decide identity model *before* any `artists` table is created — apply Loop 2's lesson: **external ID first, evidence-based matching second, never a name+context slug as a unique key.** Organizers: inventory whether any organizer concept exists yet (none found in this audit's schema read — `[C]` as of today) and set the same ground rule.
**Repos/objects:** read-only; deliverable is a report like this one.
**Dependencies:** none; any time.
**Risks:** none (read-only).
**Rollback:** n/a.
**Verification:** the report itself with confirmed/inferred labels; acceptance = product owner sign-off on the artist identity ground rules before the first `artists` migration.

---

## Recommended approval order

**Loop 1 now** (small, non-destructive, stops daily damage) → **Loop 4 items 1–2** (operator safety, parallel) → **Loop 2 in compare mode** → **Loop 3** → **Loop 2 activation** → **Loop 5** → **Loop 6** whenever convenient.

Awaiting explicit approval. No implementation has been started.
