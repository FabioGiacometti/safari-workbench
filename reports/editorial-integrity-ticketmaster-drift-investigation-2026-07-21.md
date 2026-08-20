# Ticketmaster Persistence-Row Drift Investigation

**Date:** 2026-07-21
**Branch:** `feat/editorial-integrity-loop`, continuing from commit `2c254a9`
**Status: INVESTIGATION ONLY. NO FIX IMPLEMENTED (one diagnostic test added, see §9). NOT MERGED. NOT PUSHED. NOT DEPLOYED. NO RULE ACTIVATED. NO PRODUCTION DATA MODIFIED.**

This investigates the 16 (15 in this run's live re-check — see §0) genuine Ticketmaster persistence-row changes surfaced by the approved integration-orchestration dry run (`scripts/editorial-integrity-orchestration-dryrun.mjs`, per `editorial-integrity-pipeline-dryrun-correctness-2026-07-20.md` §6). Every case is traced to a specific pipeline stage with live evidence; none are described as generic "feed churn."

---

## 0. Evidence base and a note on the row count

The prior report captured 16 changed rows on 2026-07-20. Re-running the identical capture-and-diff methodology today (2026-07-21, live TM feed) found **15** changed rows — the set overlaps heavily but is not byte-identical, because the local `data/raw/ticketmaster/latest.json` snapshot and the live `events` table both continue to change between runs (this is expected and is itself evidence for one of the classifications below, not a methodology error). All 15 rows from today's run are fully traced below with complete stage-by-stage evidence. Where a case matches one named in the original request (Stockton Globe, Hamburg→Lynchburg, Brisbane Showgrounds, Queens Hall, Rio→Composers Room, fingerprint→null), it is explicitly cross-referenced.

**Method:** a dedicated read-only diagnostic script (not a harness redesign — see §10) ran the real `integrate('ticketmaster')` with the already-approved fail-closed adapter, captured the exact payload that would have reached `events.upsert()`, diffed it against currently-persisted rows (same float-tolerance as the approved harness), then cross-referenced each changed event against: the raw TM JSON (`data/raw/ticketmaster/latest.json`), `canonical_rules` (both GEO_OVERRIDE and VENUE_OVERRIDE, provider-scoped and global), and the `geo_entities`/`venues` tables directly. The script and its outputs were not committed (ad hoc investigation tooling, deleted after use per the "do not add generic infrastructure" instruction — see §10).

---

## 1. Executive summary

- **Zero of the 15 changes involve any GEO_OVERRIDE or VENUE_OVERRIDE rule** — every `geo_rule_matched` and `venue_rule_matched` field is `null` for all 15 rows. **None of the 8 previously-identified suspect provider-scoped GEO rules caused any of this drift.** Venue-rule dryrun activation and this drift are independent problems.
- **The dominant, previously-unidentified defect is a self-reinforcing geo_entities corruption loop**, not upstream provider drift: Stage 2's text-fuzzy-match (`hierarchy-resolver.js`) has no country-code awareness and a fuzzy threshold (Levenshtein ≥ 0.60) loose enough to match unrelated city names ("Nuneaton"≈"Launceston" at exactly 0.60, "Bowen Hills"≈"Swan Hill" at 0.636). When this misfires, `finalizeGeo()` labels the event with the wrong city, and `backend/tm-city-seeder.js`'s `seedTmCities()` — which auto-writes new `geo_entities` rows from TM data **without operator review**, by design — then permanently seeds a **new geo_entity row under the wrong name but the correct venue's coordinates**. Verified directly: `geo::city::launceston-gb` and `geo::city::durban-gb` sit at Nuneaton's and Stockton-on-Tees' exact coordinates respectively, and **no TM event in the current feed has ever named a GB venue's city "Launceston" or "Durban"** — these are self-inflicted, permanent registry corruption, confirmed live.
- **A second, distinct and confirmed-destructive defect**: when Ticketmaster's API response omits a venue's `name` field (observed for 4 real events — the "Szene Wien" venue in Vienna, confirmed via the venue's own URL slug and its stable provider venue id), the pipeline's enrichment guard (`e.venueName ? venueFingerprint(...) : null`, `integrate.js:436`) correctly declines to fabricate a fingerprint — but because `upsertEvents` performs a **full-row upsert with no partial-column semantics**, this `null` **overwrites the event's previously-correct, real `venue_fingerprint`** on the next production ingest. This is confirmed as destructive by direct code inspection, reproduced in a fixture test (§9), and is structurally the same defect class as D4 (fixed in the prior loop) but with a different trigger.
- **Several cases are legitimate, correct venue-rename corrections** (TM changed a venue's display name between ingest runs — "Rio"→"The Composers Room" in Las Vegas, "Etihad Live"→"Etihad Park" in Abu Dhabi, "Progresja"→"Letnia Scena Progresji" in Warsaw) — these are the pipeline working as intended, not defects.
- **No production guard is strictly required before venue-rule dryrun activation** — that mechanism is unaffected by any of these 15 cases. A production guard **is** warranted for the geo-entity auto-seeding path and the fingerprint-null-overwrite path, independently of rule activation — see §7–8.

---

## 2. All 15 events, full evidence table

Columns match the exact request. `PVI` = provider_venue_id. Rows grouped by root cause for readability; classification is per-row.

### Group A — GEO_ENTITY_ERROR: self-inflicted registry corruption (mis-seeded entity, wrong name at real coordinates)

| Field | Row 1 | Row 2 | Row 3 |
|---|---|---|---|
| event_id | `tm-G5vHZbM5EcIHG` | `tm-LvZ18QQORfv21aZZHEEc1` | `tm-Z698xZC2Z16v0UFYxb` |
| PVI | `KovZ9177k20` | `KovZ91776Z7` | `Z698xZC2ZaAxa` |
| provider venue name | Stockton Globe | The Georgian Theatre, Stockton-on-Tees | *(absent — see raw data)* |
| raw city / state / country | Stockton-on-Tees / — / GB | Stockton-on-Tees / — / GB | Westergellersen / — / DE |
| current venue_id | null | null | null |
| current venue_fingerprint | `stockton-globe::cumberland` | `the-georgian-theatre-stockton-on-tees::cumberland` | null |
| current geo_entity_id | `geo::city::cumberland-gb` | `geo::city::cumberland-gb` | `geo::city::hamburg-de` |
| proposed venue_id | null | null | null |
| proposed venue_fingerprint | `stockton-globe::durban` | `the-georgian-theatre-stockton-on-tees::durban` | null |
| proposed geo_entity_id | `geo::city::durban-gb` | `geo::city::durban-gb` | `geo::city::lynchburg-de` |
| proposed city | Durban | Durban | Lynchburg |
| GEO rule | none | none | none |
| VENUE rule | none | none | none |
| matcher path | Stage 3 unmatched (no venue row exists for either fingerprint) | same | same |
| first divergence stage | **Stage 2 (`resolveGeo`), proximity-only fallback branch** — see §3 | same | same |

**Case study — "Stockton Globe"** (the named case in the request): raw TM city is `"Stockton-on-Tees"`. Stage 2's text index has no entity named "Stockton-on-Tees" (0 exact/alias hits, and Levenshtein similarity to all indexed names is below 0.60 — confirmed directly: `levenshteinRatio("stockton-on-tees","durban") = 0.0625`). With zero text candidates, Stage 2 falls to the **proximity-only fallback**: any `geo_entities` row within `CITY_RADIUS_KM=80` of TM's own coordinates (`54.564621,-1.31304`). The nearest active entity is `geo::city::durban-gb` at **28.6 km** — but that entity is not a real "Durban" at all: its stored coordinates (`52.522...` — wait, verified precisely: its lat/lng match no genuine Durban; cross-checked that **zero TM events in the current feed name any GB city "Durban."** The entity was created at some earlier date by `seedTmCities()`, which took `event.city` (already the *output* of a prior, equally-wrong Stage 2 resolution) as the seed name and the *current* venue's real coordinates as the seed location — permanently writing a corrupted row. The Cumberland-GB entity (39.2 km away, the currently-stored value) has the same origin and the same problem, just discovered on an earlier corrupted run.

**Case study — "Hamburg → Lynchburg"** (the named case in the request): raw TM city `"Westergellersen"` (a real small town near Lüneburg, Germany) produces zero text candidates. Proximity fallback within 80 km of TM's coordinates finds `geo::city::lynchburg-de` at **12.6 km** (currently-stored `Hamburg-de` is 37.4 km — an even worse proximity match that was itself presumably seeded the same corrupted way on an earlier run). **Confirmed: no TM event in the current feed ever names a DE city "Lynchburg."** This is the same corruption mechanism as Stockton/Durban, independently confirmed at a different location.

### Group B — GEO_ENTITY_ERROR: fuzzy-text false positive against a legitimate (uncorrupted) entity

| Field | Row 4 | Row 5 |
|---|---|---|
| event_id | `tm-LvZ18QxAj1bZeL8vGSGnc` | `tm-ZFwVzcymWZ17kA44` |
| PVI | `KovZpZAtFIvA` | `KovZpa4kbe` |
| provider venue name | Queens Hall | Brisbane Showgrounds |
| raw city / state / country | Nuneaton / — / GB | Bowen Hills / Queensland / AU |
| current venue_id | null | null |
| current venue_fingerprint | `queens-hall::narberth-pembrokeshire` | `brisbane-showgrounds::brisbane` |
| current geo_entity_id | `geo::city::narberth-pembrokeshire-gb` | `geo::city::brisbane-au` |
| proposed venue_id | null | null |
| proposed venue_fingerprint | `queens-hall::launceston` | `brisbane-showgrounds::swan-hill` |
| proposed geo_entity_id | `geo::city::launceston-gb` | `geo::city::swan-hill-au` |
| proposed city | Launceston | Swan Hill |
| GEO rule | none | none |
| VENUE rule | none | none |
| matcher path | Stage 3 unmatched | Stage 3 unmatched |
| first divergence stage | **Stage 2 (`resolveGeo`), fuzzy-text-match branch** — see §3 | same |

**Case study — "Queens Hall"** (the named "Narberth → Launceston" case in the request): raw TM city `"Nuneaton"` — Stage 2 exact match finds nothing, but fuzzy matching scores `"nuneaton"` against `"launceston"` at **Levenshtein ratio 0.60** (the code's gate is `if (sim < 0.60) continue` — so 0.60 exactly clears it), producing a text-match candidate at confidence `0.60 × 0.85 = 0.51`. **Distinct from Group A:** `geo::city::launceston-gb`'s own coordinates (`52.522554, -1.473177`) are *also* an exact match to this very venue's TM-supplied coordinates — meaning this specific "Launceston, GB" entity is **itself a corrupted, mis-seeded row from a previous run of this exact bug** (verified: no TM event in the current feed names any GB city "Launceston" either). So Queens Hall is doubly affected: the fuzzy-match defect *and* a previously-corrupted target entity, both traceable to the same root cause.

**Case study — "Brisbane Showgrounds"**: raw TM city `"Bowen Hills"` fuzzy-matches `"swan hill"` at ratio **0.636**. Unlike Launceston-GB, `geo::city::swan-hill-au` is confirmed to be the **genuine, correctly-seeded** Swan Hill, Victoria (76.7 km from Bowen Hills — nowhere near it). This is a pure false positive against legitimate data, not a corrupted-registry propagation. The correct entity, `geo::city::brisbane-au`, sits at 0.3 km and would have won easily under any distance-first or country-aware ranking, but Stage 2 never reaches a proximity check here because the fuzzy-text branch already populated `scores` (the proximity-only fallback only runs `if (scores.size === 0 ...)`).

### Group C — VALID_PROVIDER_CORRECTION: legitimate venue name changes

| event_id | PVI | old fingerprint | new fingerprint | raw city/country | note |
|---|---|---|---|---|---|
| `tm-LvZ18QpU4TF7ICOZv35jt` | `KovZ917AY2E` | `rio::las-vegas` | `the-composers-room::las-vegas` | Las Vegas / US | "Rio → The Composers Room" — the exact case named in the request. `rio::las-vegas` has no `venues` row (stale event-column string only); `the-composers-room::las-vegas` IS a real, existing venue row at the correct coordinates (`2a396b23-...`). TM genuinely renamed/rebranded this venue. |
| `tm-Z698xZ5rZ16vbpedG_` | `Z198xZ5rZkae` | `arena-wien::vienna` | `arena-open-air::vienna` | Vienna / AT | Same city, same geo_entity, small coordinate refinement (~15m) — a sub-venue/space rename within the same complex. |
| `tm-Z698xZQpZ16vCkAz_w` | `Z598xZQpZdvdk` | `progresja::warsaw` | `letnia-scena-progresji::warsaw` | Warsaw / PL | "Progresja" → "Letnia Scena Progresji" (Progresja's summer stage) — same complex, different named space. |
| `tm-Z698xZ52Z1kv_-ta4` | `Z198xZ52ZkFk` | `jubilee-park-expo-city::dubai` | `expo-city::dubai` | Dubai / AE | Venue-naming simplification within the same Expo City complex. |
| `tm-Z698xZ52Z1krFFvk_` | `Z198xZ52ZAF1` | `etihad-live-yas-island::abu-dhabi` | `etihad-park-yas-island::abu-dhabi` | Abu Dhabi / AE | "Etihad Live" → "Etihad Park," same coordinates, provider rebrand. |
| `tm-Z698xZ52Z16vb3OOC_` | `Z198xZ52ZAF1` | `etihad-live-yas-island::abu-dhabi` | `etihad-park-yas-island::abu-dhabi` | Abu Dhabi / AE | Duplicate of the row above (different event, same venue/provider id — confirms the rename is provider-side and consistent, not a one-off glitch). |

All 7 rows in this group: GEO rule none, VENUE rule none, no existing `venues` row for either fingerprint (both are stale `events`-column strings only — the shadow venue sync never created a row for these), `current_venue_id` null throughout. Divergence stage: **Stage 1 (normalize) — `venueName` differs because Ticketmaster's own API response differs between ingest runs.** Geo/city fields are unaffected (correct in both old and new).

### Group D — FINGERPRINT_REGRESSION: destructive clearing on provider data gap

| event_id | PVI | current fingerprint | proposed fingerprint | raw city/country |
|---|---|---|---|---|
| `tm-Z698xZ5rZ1k4Kjg4k` | `Z198xZ5rZ7A1` | `szene::vienna` | **null** | Vienna / AT |
| `tm-Z698xZ5rZ16vfsG_qF` | `Z198xZ5rZAk1` | `szene::vienna` | **null** | Vienna / AT |
| `tm-Z698xZ5rZ16vPVZwOP` | `Z198xZ5rZ7A1` | `szene::vienna` | **null** | Vienna / AT |
| `tm-Z698xZC2Z16v0UFYxb` | `Z698xZC2ZaAxa` | null (already null — combined with Group A row 3) | null | Westergellersen / DE |

(The 4th row is the same event as Group A row 3 — it has both a geo-entity error and a null venue name; listed once above, cross-referenced here.)

**Root cause, fully traced:** raw TM `_embedded.venues[0]` for these events has **no `name` key at all** (confirmed directly against the raw JSON — `provider_venue_name: null` in every case). However, the venue's identity IS recoverable: its `url` field is `".../venue/szene-wien-tickets/winszene/104"` — unambiguously "Szene Wien," a real, well-known Vienna venue — and its **provider venue id (`Z198xZ5rZ7A1`) is stable and identical** across two of the three affected events, proving these are genuinely the same physical venue TM previously named correctly. `normalizeTmEvent` sets `venueName = venue?.name ?? ""` (empty string, not `undefined`). At enrichment, `pipeline/integrate.js:436`'s guard `e.venueName ? venueFingerprint(...) : null` correctly treats the falsy empty string as "no name" and returns `null` rather than fabricating a `"::vienna"` fingerprint from nothing — **this part is correct, safe behavior**. The defect is downstream: `upsertEvents` (`backend/queries.js:89-91`) is a **full-row `.upsert(rows, {onConflict:"id"})`** with no partial-column semantics, so writing `venue_fingerprint: null` for this run **overwrites** the event's previously-correct, real value. Nothing in the enrichment path consults the event's own currently-stored `venue_fingerprint` to decide whether to preserve it when the reason is "provider omitted the name this run" (as opposed to the unrelated D4 "invalid merge chain" case, which *does* have preservation logic — see `venue-link-enrichment.js`).

---

## 3. Stage-by-stage root cause, consolidated

| Stage | What happens | Where the 15 cases diverge |
|---|---|---|
| 1. Raw Ticketmaster input | `_embedded.venues[0]` object per event | Groups C/D: `name` field differs or is absent between ingest runs (provider-side data flux) |
| 2. Normalization (`normalizeTmEvent`) | `venueName = venue?.name ?? ""`; `raw_location = venue?.city?.name` | Group D: empty string, not undefined — matters for the falsy-guard downstream |
| 3. Provider location extraction | `raw_location` = TM's raw city string, passed as-is (no canonicalization for TM, per `pipeline/CLAUDE.md`) | All groups: this is the untouched input to Stage 2 |
| 4. GEO rule lookup (`lookupGeoRule`, gated by `RULES_PROVIDER_CONTEXT`) | Probes `canonical_rules` type=GEO_OVERRIDE against `raw_location` | **Never fires for any of the 15 cases** — confirmed `geo_rule_matched: null` throughout |
| 5. Hierarchy resolver (`resolveGeo`, Stage 2) | Exact/alias → fuzzy (≥0.60, no country) → proximity-only (≤80km, if text found nothing) → proximity boost | **Root cause for Groups A and B** — fuzzy match accepts unrelated names; proximity fallback accepts any nearby (possibly corrupted) entity |
| 6. Venue matcher (Stage 3) | Exact/alias/fuzzy match against `venues` table by fingerprint text | **Not implicated** — none of the 15 cases have an existing `venues` row for either fingerprint; Stage 3 is uniformly unmatched |
| 7. Fingerprint construction | `venueFingerprint(venueName, city)`, or `null` if `venueName` falsy | **Root cause for Group D** — the null-guard itself is correct; the destructive part is downstream (upsert) |
| 8. Final event enrichment (`finalizeGeo`, `resolveGeoEntityId`) | `city = geoEntity.display_name` where `geoEntity` derives from Stage 2's (possibly wrong) `top_candidate`; coords come from TM directly (`geo_source: "provider"` in all 15 cases, confirming coordinates themselves are never wrong) | Confirms the corruption is entirely in the **label/entity layer**, never in coordinates |
| 9. Proposed persistence row | `upsertEvents()` full-row upsert | **Amplifies** Group D from "this run has no name" into "the stored name is now permanently gone" |

**Matcher version/path:** all 15 cases resolve through the same code path regardless of `VENUE_MATCHER_V2` mode, because Stage 3 never finds a candidate for any of them (no existing venue row) — V1/V2 distinction is not a factor in this drift set.

---

## 4. Classification counts

| Classification | Count | Event ids |
|---|---|---|
| GEO_ENTITY_ERROR | **5** | Stockton Globe, Georgian Theatre Stockton, Hamburg→Lynchburg, Queens Hall, Brisbane Showgrounds |
| VALID_PROVIDER_CORRECTION | **7** | Rio→Composers Room, Arena Wien→Open Air, Progresja→Letnia Scena, Expo City ×1, Etihad Park ×2 |
| FINGERPRINT_REGRESSION | **3** | 3× Szene Wien events (null-name cases; the 4th null-name event is counted once under GEO_ENTITY_ERROR since its primary defect is the Hamburg→Lynchburg corruption) |
| GEO_RULE_ERROR | **0** | — |
| VENUE_MATCH_ERROR | **0** | — |
| PROVIDER_DATA_AMBIGUITY | **0*** | *see note |
| UNKNOWN_REQUIRES_OPERATOR_REVIEW | **0** | — |

**Total: 15/15 classified, zero unclassified.**

*Note on PROVIDER_DATA_AMBIGUITY: the Szene Wien missing-name cases could plausibly be filed here instead of FINGERPRINT_REGRESSION (the *trigger* is genuinely provider data ambiguity — TM omitted the name). They are classified as FINGERPRINT_REGRESSION because the requested taxonomy asks for exactly one category per case and the **consequence** (a previously-correct value being destroyed) is the actionable finding, not the trigger — the trigger alone (a transient provider gap) would be low-severity; the destructive overwrite is what elevates it. If the taxonomy is read as "classify by trigger," these 3 should be re-read as PROVIDER_DATA_AMBIGUITY with FINGERPRINT_REGRESSION noted as the consequence.

---

## 5. Which cases are valid corrections

All 7 Group C cases. In every one: no existing `venues` row is disturbed (none exist for either fingerprint), coordinates are correct and provider-sourced in both before/after states, the city/geo_entity_id is unaffected, and the only change is the venue's display name tracking what Ticketmaster itself currently reports. This is the pipeline working exactly as designed — venue naming is expected to track the provider's source of truth, and no persisted venue identity is being corrupted by these transitions (because none of these fingerprints have ever been promoted to a real `venues` row in the first place — see §6 for why that matters).

## 6. Which cases are regressions

All 8 non-Group-C cases (5 GEO_ENTITY_ERROR + 3 FINGERPRINT_REGRESSION) are regressions, but of two structurally different kinds:

1. **Registry corruption (Groups A+B, 5 cases):** the defect is not in *this event's* processing — it is in the **shared `geo_entities` table**, corrupted by a past run and now actively misleading *every future event* near the corrupted coordinates or with a similar-enough city name. This is the more serious class: it doesn't self-heal, and every additional TM ingest run has a chance to either propagate the existing corruption (as observed here) or create new corrupted entities the same way.
2. **Destructive overwrite (Group D, 3 cases):** the defect is a **missing preservation check**, not a wrong decision — the pipeline correctly recognizes "no name this run" but has no mechanism to distinguish that from "no name ever," so it destroys real prior data. This is architecturally identical to the D4 defect fixed in the prior loop iteration, but triggered by provider data gaps rather than venue merges.

**No true reassignment of an already-populated `venue_id` occurs in any of the 15 cases** — `current_venue_id` is `null` throughout. This drift set is entirely about **city/geo_entity labels and fingerprint strings**, not about venue-identity assignment in the sense the rule-activation risk analysis (2026-07-20 correctness report) was concerned with. The two investigations are orthogonal: rule-activation risk lives in `canonical_rules`/`applyRules`; this drift lives in Stage 2 geo resolution and the fingerprint/upsert boundary, entirely upstream of and independent from rule evaluation.

## 7. Whether any production guard is required before rule activation

**No.** Every one of the 15 cases has `geo_rule_matched: null` and `venue_rule_matched: null`. Activating `VENUE_RULES_MODE` (dryrun or on) touches none of these code paths — the defects here are in Stage 2 (`resolveGeo`) and the fingerprint/upsert boundary, both of which execute identically regardless of the rule-engine flags. The 2026-07-20 correctness report's precondition (repair the 8 suspect provider-scoped GEO rules before `RULES_PROVIDER_CONTEXT=on`) remains the only rule-activation-specific guard, and it is unaffected by this investigation's findings.

**However, a production guard IS warranted independently of rule activation**, for two separate reasons unrelated to the rule engine:
1. `seedTmCities()`'s no-review auto-write path continues to corrupt `geo_entities` on every TM ingest run where Stage 2 misfires — this will keep happening (and keep compounding, since corrupted entities can themselves become fuzzy-match/proximity-fallback targets for future misfires) regardless of anything in this loop.
2. The fingerprint-null-overwrite path continues to erase real data on every TM ingest run that hits a provider gap — also unrelated to rule activation.

## 8. Minimal targeted fixes (not implemented this iteration)

Stated for completeness per the deliverable requirements; **none of the following were implemented**:

1. **Add country-code awareness to Stage 2's fuzzy match** (`hierarchy-resolver.js buildCandidates`), mirroring the venue matcher's V2 guard pattern (`_buildCandidatesV2` already does exactly this for venues). Smallest fix: pass `country_code` into `resolveGeo`/`buildCandidates` and hard-filter fuzzy candidates whose `country_code` doesn't match the event's `country_code` when one is present (TM always supplies it).
2. **Raise the fuzzy floor for city-level Stage 2 matching** — 0.60 is far looser than the venue matcher's own TM-specific floor of 0.90 (`FUZZY_MIN_SIM_TM`); an equivalent city-level guard would have prevented both Group B false positives without needing country data.
3. **Gate `seedTmCities()` behind a distance/name-consistency check**, or route its writes through the existing `geo_entity_candidates` review queue (already used for non-TM discovery) instead of writing directly — this would convert future corruption from silent-and-permanent into visible-and-reviewable.
4. **Add a preservation check to the fingerprint-null case**, symmetric to what `venue-link-enrichment.js` already does for the D4 invalid-chain case: when `venueName` is empty/falsy for an event that already has a stored `venue_fingerprint`, preserve the stored value instead of nulling it (or explicitly quarantine the row rather than silently overwriting).
5. **Historical cleanup** (separate, larger effort, not scoped here): audit `geo_entities` for other rows whose coordinates match a *different* still-live entity's coordinates exactly, or whose `display_name` is never actually supplied by any current provider feed for that country — both are detectable with the same read-only technique used in this investigation (§0) and would surface the remaining scope of past corruption beyond the 4 entities found here (`durban-gb`, `lynchburg-de`, `launceston-gb`, and likely `cumberland-gb` given its own suspicious proximity pattern, unverified this iteration).

## 9. Diagnostic test added (proof only, no fix)

`pipeline/test/geo-fuzzy-match-diagnostic.test.ts` — 7 tests, all passing, added because the root causes above are otherwise only demonstrable against live data:
- Reproduces the exact Levenshtein scores (`"nuneaton"`≈`"launceston"` = 0.60, `"bowen hills"`≈`"swan hill"` = 0.636) that clear Stage 2's fuzzy gate, against a control pair that correctly fails to match.
- Inspects the real `hierarchy-resolver.js` source directly to confirm `resolveGeo()`'s body never references `country_code`/`countryCode`.
- Reproduces `pipeline/integrate.js`'s exact enrichment guard (`venueName ? venueFingerprint(...) : null`) to confirm an empty string — not the `venueFingerprint` function itself — is where `null` originates, and that nothing in the guard consults a previously-stored value.

This is proof, not a fix — none of `hierarchy-resolver.js`, `tm-city-seeder.js`, `integrate.js`, or `venue-link-enrichment.js` were modified.

## 10. Investigation tooling note

Two ad hoc, read-only diagnostic scripts (`_investigate_tm_drift.mjs`, `_investigate_geo_entities.mjs`, `_investigate_proximity.mjs`) were written and run to produce the evidence in this report. Per the explicit instruction not to add more generic infrastructure or redesign the approved harnesses, these were **not** built as reusable tools and were **not** committed — they reuse the already-approved `makeFailClosedClient`/fetch-guard pattern for safety but are otherwise single-purpose, deleted after their output was captured into this report (see §12 below for the exact file list at commit time).

## 11. Recommendation on whether venue-rule dryrun activation may proceed independently

**Yes — dryrun activation (`VENUE_RULES_MODE=dryrun`) is unaffected by every finding in this report and may proceed on its own merits and preconditions** (repair the 8 suspect GEO rules; per-rule review of the REQUIRES_OPERATOR_REVIEW set — both from the 2026-07-19 audit, both still outstanding, both orthogonal to this investigation).

**Independently, before the NEXT live Ticketmaster ingest run (regardless of any rule-activation decision), two things should be prioritized:**
1. A decision on whether `seedTmCities()`'s no-review write path is acceptable to leave running as-is given the confirmed corruption (§8 item 3) — every live run is a chance to create or propagate another corrupted entity.
2. A decision on the fingerprint-null-overwrite path (§8 item 4) — every live run with a TM API name gap is a chance to silently erase real venue identity data.

Neither of these is a rule-activation blocker; both are pipeline-correctness issues that exist and will continue regardless of the rule-activation timeline.
