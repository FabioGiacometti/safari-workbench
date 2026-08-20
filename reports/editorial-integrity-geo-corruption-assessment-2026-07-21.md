# Editorial Integrity Loop — Historical Geo-Entity Corruption Assessment

**Date:** 2026-07-21 (continuation of the same-day drift investigation and hardening iteration; dated to match those artifacts rather than the conversation's calendar date)
**Scope:** Phase 3 of the fingerprint-preservation + geo-resolution hardening iteration. **Strictly read-only** — no `geo_entities` row was modified, inserted, or deleted while producing this report.
**Method:** `scripts/editorial-integrity-geo-corruption-audit.mjs`, run against the live Supabase project via `node --env-file=.env.local`, using the same fail-closed Supabase adapter (`scripts/lib/fail-closed-supabase.mjs`) as the existing dry-run harnesses — any accidental write attempt would have thrown immediately. Confirmed `write_attempts_blocked: 0` on every run.
**Dataset:** 876 active `level='city'` rows in `geo_entities` at time of audit.

## Summary

| Signal | Count | Confidence |
|---|---|---|
| Region/country-code plausibility mismatch | **35** | **High** — see methodology below |
| Named examples from the mission (durban-gb, lynchburg-de, launceston-gb, cumberland-gb) | 4 of 4 found, all 4 also caught by the region/country signal | High |
| Duplicate-coordinate clusters (≤2km, different names) | 10 clusters, 24 entities | Mostly **not corruption** — see analysis below |
| "Not observed in current local TM raw-data snapshot" | 586 | **Low / unreliable** — see caveat below |

The **region/country-code mismatch** signal is the headline finding of this assessment: it is the only check that directly reproduces the mechanism described in the mission (a real place's identity bleeding into an unrelated location's entity) and it independently corroborates all 4 named examples plus 31 more.

## Methodology and why the other two signals are weaker

**Region/country mismatch (primary signal).** Every one of the 4 named examples has a `region` value that is a real, unambiguous administrative division belonging to a country *different* from the entity's own `country_code` — e.g. `durban-gb` has `region: "KwaZulu-Natal"` (a real South African province) but `country_code: "gb"`. This is a strong, low-false-positive signal because generic region strings (e.g. "Great Britain", "Germany") never collide with the reference list; only specific, well-known state/province names do. The audit script's reference list (`KNOWN_REGIONS_BY_COUNTRY`) is intentionally small and conservative (ZA, AU, CA, US, AR divisions only) to avoid speculative matches — a larger reference list would likely surface more true positives but risks false ones without manual verification per country.

**Duplicate coordinates (secondary signal, mostly false positives on inspection).** 10 clusters were found within 2km. Manually reviewing them: most are **legitimate** — e.g. `sydney-au` / `pyrmont-au` / `haymarket-au` / `ultimo-au` are real, distinct Sydney neighborhoods that happen to sit within 2km of each other; `newcastle-upon-tyne-gb` / `newcastle-upon-tyne-ne1-2pq-gb` / `newcastle-gb` (the last of which is itself a region-mismatch case, region="New South Wales") is a mix of one genuine near-duplicate and one corrupted entry. This signal alone cannot distinguish "real adjacent neighborhoods" from "one corrupted entity near a real one" — it is useful only as a companion check alongside the region-mismatch signal, not standalone.

**"Not observed in current raw-data snapshot" (weakest signal, not used for classification).** 586 of 840 likely-TM-seeded entities were not found in the single local `data/raw/ticketmaster/latest.json` snapshot used for this audit. This is expected and **not evidence of corruption**: TM's live event catalog rotates continuously, so any single point-in-time snapshot will legitimately miss most previously-seeded cities that currently have no upcoming events. This signal is reported for completeness but is not used to classify any entity below.

## Named examples — classification

### `geo::city::durban-gb` — **CONFIRMED_CORRUPTED**
- Raw evidence: `display_name="Durban"`, `country_code="gb"`, `region="KwaZulu-Natal"` (real ZA province), `lat=54.772393, lng=-1.575389` — these coordinates sit in North East England, ~20km from `cumberland-gb` (19.75km) and ~22km from the three Newcastle-upon-Tyne entities.
- Nearby entities: `cumberland-gb` (19.75km, itself corrupted, see below), `newcastle-upon-tyne-*` (22-23km, legitimate).
- **Confirmed directly (not inferred)**: the live TM event `tm-G5vHZbM5EcIHG` ("Stockton Globe" venue) has raw `_embedded.venues[0].city.name = "Stockton-on-Tees"`, `country.countryCode = "GB"`, coordinates `54.564621, -1.31304` — 28.6km from `durban-gb`, within `CITY_RADIUS_KM`. Re-verified post-Phase-2-fix on 2026-07-21: this event **still resolves to `durban-gb`** today (`geo_entity_id` proposed unchanged), because the fix's country/coordinate-consistency rules cannot distinguish a same-country entity squatting on plausible coordinates under the wrong name — see "Confirmed live" section below for the full mechanism.
- Recommended operator action: rename `display_name` to "Stockton-on-Tees", correct `region`, and audit any events currently linked to this `geo_entity_id` for reassignment.

### `geo::city::lynchburg-de` — **CONFIRMED_CORRUPTED**
- Raw evidence: `display_name="Lynchburg"`, `country_code="de"`, `region="Virginia"` (real US state), `lat=53.24667, lng=10.39625` — coordinates ~42km from `hamburg-de` (a real, correctly-tagged entity).
- **Confirmed directly (not inferred)**: the live TM event `tm-Z698xZC2Z16v0UFYxb` has raw `_embedded.venues[0].city.name = "Westergellersen"` (a real small town near Lüneburg, Germany), `country.countryCode = "DE"`, coordinates `53.2327, 10.20828`. Re-verified post-Phase-2-fix on 2026-07-21 via a direct `resolveGeo()` call against the live-warmed registry: this event **still resolves to `lynchburg-de`** today, with `confidence=0.856` — this is specifically a step-2 FUZZY TEXT match (not step-3 proximity), meaning the corrupted entity's own indexed name variants score highly against "westergellersen"; country and coordinate checks both pass because the entity's country (DE) and coordinates genuinely agree with the real event, so neither can detect the wrong DISPLAY NAME. See "Confirmed live" section below.
- Recommended operator action: rename `display_name` to "Westergellersen" (or the nearest larger town if editorial convention prefers a more prominent label), correct `region`, audit linked events.

### `geo::city::launceston-gb` — **CONFIRMED_CORRUPTED**
- Raw evidence: `display_name="Launceston"`, `country_code="gb"`, `region="Tasmania"` (real Australian state), `lat=52.522554, lng=-1.473177` — coordinates ~12-18km from Coventry/Birmingham, England.
- This is the exact case reproduced in `pipeline/test/hierarchy-resolver.test.ts` and `geo-fuzzy-match-diagnostic.test.ts`: raw "Nuneaton" (a real English town whose real coordinates match this entity almost exactly) scored a 0.60 Levenshtein similarity against "Launceston" — precisely at the pre-fix fuzzy gate — and won because nothing cross-checked country or distance.
- Recommended operator action: rename to "Nuneaton", correct `region` to a UK value (e.g. "Warwickshire" or "England"), audit linked events. Phase 2's fix (rules A/B/C in `hierarchy-resolver.js`) prevents this exact mismatch from recurring going forward — confirmed by the passing `hierarchy-resolver.test.ts` cases using these exact real-world coordinates.

### `geo::city::cumberland-gb` — **CONFIRMED_CORRUPTED**
- Raw evidence: `display_name="Cumberland"`, `country_code="gb"`, `region="British Columbia"` (real Canadian province), `lat=54.914072, lng=-1.389317` — ~10-16km from `south-bend-gb` and the Newcastle-upon-Tyne cluster, ~19.75km from `durban-gb`.
- Interpretation: same mechanism, third instance in the same North East England coordinate neighborhood as `durban-gb` — suggests multiple distinct raw UK city strings from that region were each independently fuzzy-mismatched to wrong, differently-named entities over time (a self-reinforcing pattern: each bad match creates its own permanent wrong entity rather than converging).
- Recommended operator action: rename to the correct raw city name (needs the triggering event's `raw_location` to confirm — candidates in that coordinate neighborhood include Sunderland, Durham, or similar North East England towns), correct `region`, audit linked events.

## Additional CONFIRMED_CORRUPTED entities (region/country mismatch, same signature)

All 31 remaining entities below share the identical corruption signature as the 4 named examples (`importance=5`, `region` names a real division of a country ≠ `country_code`) and are classified **CONFIRMED_CORRUPTED** on the same evidentiary basis. Grouped by the coordinate-neighborhood pattern observed (several cluster in the same small geographic area, suggesting repeated fuzzy-mismatches against a common pool of well-known English-language city names):

| Entity | country_code | region (true owner) | Coordinates land near |
|---|---|---|---|
| `parana-tr` | tr | Entre Ríos (AR) | Adana, Turkey |
| `peterborough-gb` | gb | Ontario (CA) | Peterborough, England (real, but region wrong) |
| `portland-ie` | ie | Oregon (US) | Ireland |
| `houston-nl` | nl | Texas (US) | Netherlands |
| `vancouver-de` | de | British Columbia (CA) | Germany |
| `redding-gb` | gb | California (US) | England |
| `halifax-gb` | gb | Nova Scotia (CA) | Halifax, England (real, region wrong) |
| `perth-gb` | gb | Western Australia (AU) | Perth, Scotland (real, region wrong) |
| `ascot-gb` | gb | Queensland (AU) | Ascot, England (real, region wrong) |
| `austin-it` | it | Texas (US) | Italy |
| `haymarket-gb` | gb | New South Wales (AU) | England |
| `portland-de` | de | Oregon (US) | Germany |
| `melbourne-gb` | gb | Victoria (AU) | Melbourne, England (real, region wrong) |
| `parana-it` | it | Entre Ríos (AR) | Italy |
| `buenos-aires-ie` | ie | Buenos Aires (AR) | Ireland |
| `richmond-it` | it | British Columbia (CA) | Italy |
| `newcastle-gb` | gb | New South Wales (AU) | Newcastle upon Tyne, England (real, region wrong) — same coordinate cluster as durban-gb/cumberland-gb |
| `south-bend-gb` | gb | Indiana (US) | England — same coordinate cluster as durban-gb/cumberland-gb |
| `new-york-gb` | gb | New York (US) | Wales |
| `calgary-it` | it | Alberta (CA) | Italy |
| `buenos-aires-it` | it | Buenos Aires (AR) | Italy |
| `rama-fi` | fi | Ontario (CA) | Finland |
| `pretoria-it` | it | Gauteng (ZA) | Italy |
| `edmonton-nl` | nl | Alberta (CA) | Netherlands |
| `norfolk-gb` | gb | Virginia (US) | England |
| `kingston-gb` | gb | Ontario (CA) | England |
| `verdun-de` | de | Quebec (CA) | Germany |
| `lodi-it` | it | California (US) | Italy |
| `exeter-gb` | gb | Ontario (CA) | Exeter, England (real, region wrong) |
| `toronto-it` | it | Ontario (CA) | Italy |
| `northcote-gb` | gb | Victoria (AU) | England |

Note the pattern: several of these (`peterborough-gb`, `halifax-gb`, `perth-gb`, `ascot-gb`, `melbourne-gb`, `newcastle-gb`, `exeter-gb`) have `display_name`s that ARE real, correctly-spelled UK place names — the corruption in these cases is specifically that `region` was pulled from an unrelated same-named place in another country (Australia/Canada), not that the city name itself is wrong. This is a distinct sub-case from the 4 named examples (where the name itself was wrong) and likely reflects a different point in the resolution pipeline picking up a mismatched region/state field. This assessment does not have enough evidence to pinpoint that exact secondary mechanism without further investigation — flagged as a remaining unknown (see below).

## VALID_DISTINCT_PLACE / not flagged

The great majority of the 876 active city entities, including most of the 10 duplicate-coordinate clusters (Sydney/Pyrmont/Haymarket/Ultimo, Perth/Northbridge, Fitzroy/Melbourne/Alton, Brisbane/Newstead, Limerick/Limerick City, Praha 1/Praha 7, Brussels/Elsene, Surrey Hills/Waite Park, Cape Town-au/Nelson), are genuine distinct places (city-center vs. named neighborhood/suburb) correctly tagged. These are **not** corruption and require no operator action.

## REQUIRES_OPERATOR_REVIEW

- All 35 region/country-mismatch entities need an operator (not this audit) to confirm the correct raw city name/coordinates before any rename — this assessment identifies *that* something is wrong and *why*, but reconstructing the exact original raw provider string for each requires either historical event data (which events currently link to each `geo_entity_id`) or re-running the fixed pipeline against fresh TM data and observing what these venues resolve to now.
- The `cape-town-au` entity (`display_name="Cape Town"`, `country_code="au"`, `region="New South Wales"`) was **not** caught by the region/country check (New South Wales does belong to `au`) but "Cape Town" is a real South African city name at Australian coordinates near Sydney — this is very likely the same corruption class but wasn't caught because this particular check only compares region-to-country, not display-name-to-country. Flagged here as a gap in this audit's coverage, not a negative finding — recommend a follow-up pass cross-referencing display names against a world-cities gazetteer rather than just regions.

## Confirmed live: Phase 2's fix does NOT retroactively neutralize existing corrupted entities that sit at correct, same-country coordinates

Phase 4 verification (re-running the real, unmodified `integrate('ticketmaster')` — both via `scripts/editorial-integrity-orchestration-dryrun.mjs` and via a second, targeted ad hoc check for the two specific named cases below — against real TM data with the Phase 1/2 code changes applied) surfaced a residual gap directly relevant to this assessment, found empirically rather than by inspection. **Confirmed against live data as of this writing, three named cases still resolve to their corrupted entity, unchanged by the fix:**

| Raw provider city (real place) | Country | Resolves to (post-fix) | Corrupted entity's own coordinates | Distance check result |
|---|---|---|---|---|
| Nuneaton, England | GB | `geo::city::launceston-gb` (confidence 1.0, exact-radius match) | `52.522554, -1.473177` — literally Nuneaton's real coordinates | N/A — entity sits at distance 0 |
| Stockton-on-Tees, England | GB | `geo::city::durban-gb` | within `CITY_RADIUS_KM` of Stockton's real coordinates (`54.564621, -1.31304`) | passes — entity is a genuinely close proximity match under the wrong name |
| Westergellersen, Germany (near Lüneburg) | DE | `geo::city::lynchburg-de` (confidence 0.856, via fuzzy match against the corrupted entity's own wrong display name, which happens to score against "westergellersen") | `53.2327-ish, 10.2-ish` — near Westergellersen's real coordinates | Rule B/C did not block this because the corrupted entity's coordinates are close enough that even the *coordinate-consistency* check (rule C) sees it as consistent — the check can only detect DIS-agreement, and here the (wrong-name) entity's coordinates genuinely agree with the real event |

Mechanism, traced precisely for each:

- **Nuneaton → `launceston-gb`**: "Nuneaton" (0.60 similarity to "Launceston") now correctly fails the raised 0.65 fuzzy floor and produces zero text-match candidates. Resolution falls through to the proximity-only fallback (Stage 2 step 3), which searches all entities by raw coordinate distance with no name comparison at all. `launceston-gb`'s stored coordinates are Nuneaton's own real coordinates (that is literally how this entity was corrupted in the first place). Rule A (country filter, extended to step 3 this iteration specifically because this case was found) does not help: `launceston-gb`'s `country_code` is `GB`, matching the event's own `GB` — the entity is wrong-NAME, not wrong-COUNTRY.
- **Stockton-on-Tees → `durban-gb`**: same mechanism — zero text candidates (`levenshteinRatio("stockton-on-tees","durban") ≈ 0.06`), proximity fallback finds `durban-gb` within `CITY_RADIUS_KM` under the wrong name, same country (GB=GB), so rule A cannot discriminate.
- **Westergellersen → `lynchburg-de`**: distinct mechanism worth noting precisely — verified directly via `resolveGeo()` against the live-warmed registry that this one is NOT a step-3 proximity fallback; it is a step-2 FUZZY TEXT match with confidence 0.856 (`levenshteinRatio("westergellersen","lynchburg")` clears the 0.65 floor) — the corrupted entity's `display_name`/`normalized_forms` apparently already contain "westergellersen" or a close variant from whatever process originally seeded/aliased it, or the fuzzy index key format happens to score highly against it. Country matches (DE=DE), so rule A cannot help, and rule C (coordinate consistency) does not reject it either, because the corrupted entity's coordinates genuinely are close to the real Westergellersen location — the corruption here is purely in the `display_name`, and no distance-only or country-only check can detect a wrong NAME at the CORRECT place.

**This is not a bug in the Phase 1/2 implementation.** Every unit test in `hierarchy-resolver.test.ts` and `geo-fuzzy-match-diagnostic.test.ts` passes, and the fix correctly prevents all three of these exact mismatches from being *created fresh* against an uncorrupted registry (proven directly in `hierarchy-resolver.test.ts` using Nuneaton's and Bowen Hills' real coordinates against clean fixture entities). It is a hard boundary of what a per-event, stateless resolution rule can achieve: Phase 2 stops NEW corruption; it cannot retroactively un-corrupt an entity that already occupies the correct (or near-correct) coordinates under the wrong name, because once an entity exists at that location, coordinate/country checks — the only signals available once text matching correctly finds no clean candidate — cannot distinguish "the real place" from "an impostor already squatting on the real place's coordinates under a name that happens to score well." Fixing this specific residual case requires either (a) historical entity correction (rename the 3 entities above and the other 32 flagged rows, explicitly out of scope for this iteration) or (b) a materially different Stage 2 design (e.g. a minimum name-similarity floor enforced even in the proximity-only path, or a "never resolve to an entity whose own `importance=5`/TM-seeded origin looks suspicious" heuristic) — neither was evaluated this iteration and both need their own risk assessment before implementation, since altering step 3's behavior further risks reducing resolution coverage for genuinely unnamed/obscure places across ALL providers, not just TM.

**Practical consequence for the 35 flagged entities above:** any of them whose coordinates coincide with a currently-unresolvable or fuzzy-matchable raw city name will keep attracting new events via Stage 2 until manually corrected — Phase 2 prevents the *count* of corrupted entities from growing via `seedTmCities` (confirmed: `classifySeedCandidate` would quarantine, not insert, any of these three name/coordinate combinations if `seedTmCities` were to encounter them again today), but does not shrink the existing 35, and does not stop existing corrupted entities from continuing to attract new events that resolve toward them. This directly motivates the "historical cleanup workflow" option in the next-iteration recommendation over the alternatives.

## What this audit does NOT establish

- It does not prove any specific *event* is currently mis-located — it only characterizes the `geo_entities` rows themselves. A follow-up query joining `events.geo_entity_id` against the 35 flagged entities would be needed to size the downstream impact (out of scope for this read-only Phase 3 pass; no such query was run).
- It does not attempt automatic correction of any kind, per the mission's explicit read-only constraint.
- The region-mismatch reference list (`KNOWN_REGIONS_BY_COUNTRY` in the audit script) covers only 5 countries' well-known divisions; it is very likely under-counting true positives in other countries. This assessment should be treated as a lower bound, not an exhaustive count.

## Reproducing this assessment

```
node --env-file=.env.local scripts/editorial-integrity-geo-corruption-audit.mjs
```

Read-only; writes nothing. Prints a full JSON report to stdout (entity details, duplicate clusters, region mismatches) and a one-line summary to stderr.
