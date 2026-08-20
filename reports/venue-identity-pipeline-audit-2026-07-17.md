# CheSafari Venue Identity Pipeline — Architecture Audit

**Date:** 2026-07-17
**Auditor:** Claude (Opus 4.8), read-only audit
**Scope:** Safari ingestion repo, Workbench repo, shared Supabase project `zvtpamjbiqsfrmiuyidl`
**Constraint:** No code, migration, config, or production-data changes were made. All DB access was read-only `SELECT`.

Companion documents:
- `venue-identity-pipeline-diagrams-2026-07-17.md` — Flow A / Flow B diagrams
- `geographic-canonicalization-verdict-2026-07-17.md` — Stage 5 verdict
- `venue-identity-case-studies-2026-07-17.md` — full record histories
- `venue-identity-next-loops-2026-07-17.md` — proposed loops (not implemented)

**Confidence legend:** `[C]` confirmed by code + DB evidence · `[SI]` strongly inferred · `[WI]` weakly inferred · `[U]` unknown.

---

## 0. Repositories and evidence base

| Artifact | Location | Notes |
|---|---|---|
| Safari ingestion (canonical) | `c:/projects/safari-venue-genres` | branch `main`, HEAD `d5fd46a` 2026-07-17. Same remote (`safari-test.git`) as the older `c:/projects/safari` checkout (branch `feat/canonical-rule-status`); pipeline code differs only in two files. `[C]` |
| Workbench | `c:/projects/safari-workbench` | branch `master`, this repo. Owns all manual venue writes + merge/rollback RPC wrappers. `[C]` |
| Supabase | project `zvtpamjbiqsfrmiuyidl` | shared by both repos. Introspected live via service-role key, read-only. `[C]` |

Live table sizes at audit time `[C]`:

| Table | Rows | Notable |
|---|---|---|
| `events` | 51,001 | 48,652 (95.4%) have `geo_source='provider'` |
| `venues` | 2,196 | 1,989 active, **207 merged** (`merged_into` set), 1 with null lat |
| `geo_entities` | 894 | 893 active, 1 redirect, 869 city-level |
| `canonical_rules` | 249 | **207 VENUE_OVERRIDE** (= exactly the merge count), 42 GEO_OVERRIDE |
| `venue_merge_candidates` | 214 | 207 merged, 3 rejected, 2 approved, 1 pending, 1 rolled_back; **201 `null_city`**, 13 `manual` |
| `resolution_conflicts` | 1,000 | 836 ORPHAN_CITY, 969 auto_resolved; **all `entity_type='city'`** |
| `venue_discrepancies` | 7 | 0 open |
| `venue_genres` | 21 | tiny |

---

## 1. The real venue identity pipeline in plain language

CheSafari does **not** have a venue identity resolver in the usual sense. It has a **deterministic identity *key generator*** and treats the key as identity.

**Venue identity = `venueFingerprint(venueName, city)` = `"<name-slug>::<city-slug>"`**, and `venues.fingerprint` is a `UNIQUE` column (`backend/schema.sql:206`, `shared/venue-fingerprint.js:51`). Every ingest run computes this fingerprint per event and upserts a venue row keyed on it (`pipeline/integrate.js:343`, `backend/venues.js:357-401`). `[C]`

The consequence is the central finding of this audit:

> **Any variation in either the normalized name OR the resolved city mints a brand-new venue.** The name slug and the city slug are both *derived*, *lossy*, and *unstable across runs and sources*. Two records that are unmistakably the same physical place become two venues whenever the name carries a neighborhood suffix ("Club Paraguay" vs "Club Paraguay Güemes") or the city resolves differently ("CABA" vs "Buenos Aires" vs `null`). `[C]`

Merges exist to repair this after the fact. **207 of the 214 merge candidates ever created were needed to reunify fingerprints that should never have diverged** — 201 of them the mechanical `null_city` split (same name, same coords, one row has `city`, the other `null`). `[C]`

Everything downstream of the fingerprint — the geo pipeline, `geo_entities`, canonical rules, the conflict queue — is **secondary machinery that decorates the event with a coordinate and a city label**. None of it is what decides "which venue is this." The fingerprint decides that, before any of it runs.

### Two source archetypes, two failure modes

- **Flow A — structured API (Ticketmaster, ~48.5k events, 95% of the table).** TM supplies `lat`/`lng` directly and a `city.name`. No geocoding happens (`pipeline/integrate.js:161` `venues: () => []`). Coordinates are trustworthy. **The failure mode is the *city* half of the fingerprint:** TM occasionally returns wrong/foreign city names (e.g. a New-York venue tagged city "Brno", "Docklands", "Halden", "Profondeville"), so one physical venue splits into several fingerprints across nonsense cities. `[C]`

- **Flow B — scraped (alpogo, autoentrada, edenentradas, ~960 events).** The scraper yields only a venue string and an inconsistent city string; there are **no coordinates**. Safari **forward-geocodes the venue name** through Nominatim/Photon to invent coordinates (`pipeline/lib/geocode.js:48-60`). **The failure mode is both halves:** the geocoder can resolve a bare venue name to the wrong place entirely (Club Paraguay → Formosa, 900 km off), and the city string canonicalizes inconsistently. `[C]`

---

## 2. Primary root causes of venue fragmentation

Ranked by measured impact.

### R1 — City is part of the identity key, and city is unstable `[C]` — **dominant cause**
`venueFingerprint` embeds a `city-slug`. City is derived by the least-reliable path in the system:
- For scraped events, `city` comes from an inconsistent scraped string canonicalized through `canonicalizeCity()` (aliases/abbreviations/redirects) — "CABA"/"Buenos Aires"/"caba" do not all collapse to one slug in the data (`Uniclub` exists as both `::buenos-aires` and `::caba`). `[C]`
- For TM, `city` is the raw provider `city.name`, uncanonicalized, and sometimes simply wrong. `[C]`
- When geo resolution fails, `city` is `null`, producing the `::unknown` fingerprint variant — **201 of 214 merge candidates are this exact `null_city` split.** `[C]`

**Evidence:** 44 active `canonical_name`s appear across ≥2 distinct cities; e.g. `Posadas 1017` = {CABA, Buenos Aires, "c1011 ciudad autónoma…"}, `Club Paraguay` split across `::cordoba`/`::unknown`, `CC Bula` across `::caba`/`::buenos-aires`. `[C]`

### R2 — Name is part of the identity key, and name carries variable qualifiers `[C]`
The name slug does strip parentheticals, legal suffixes, and a trailing-city suffix (`shared/venue-fingerprint.js:59-67`), but it does **not** strip neighborhood/venue-hall qualifiers. "Club Paraguay" and "Club Paraguay Güemes" → two stems (`club-paraguay` vs `club-paraguay-guemes`). Ticketmaster multi-room venues explode into per-room fingerprints ("New World Stages - Stage 1..5", "Williams Center - Rivoli Theater - Rutherford"). `[C]`

### R3 — Forward-geocoding a bare venue name produces confidently-wrong coordinates `[C]`
`geocodeVenue()` sends `"<venue>, <city>, Argentina"` to Nominatim with `limit=1` and takes result #1 with **no confidence gate** (`pipeline/lib/geocode.js:15,51`). If that misses it retries **`"<venue>, Argentina"` — dropping the city entirely** (`:54`), then Photon. "Club Paraguay" matched a place in Formosa near the Paraguay border; the venue row carries `lat=-26.185,lng=-58.167` with `geo_confidence=0.97`. Coordinates and the `city="Córdoba"` label disagree by ~900 km, yet confidence is high. `[C]`

### R4 — City-centroid fallback coordinates collide, manufacturing false merge candidates `[C]`
When geocoding misses, `finalizeGeo()` falls back to the city-entity centroid (`pipeline/integrate.js:617`) or the venue-resolver centroid (`venue-resolver.js:210`). Result: **51 distinct venues share the Córdoba centroid `-31.4201,-64.1888`; 47 share the Buenos Aires centroid `-34.6037,-58.3816`** (CC Bula, Uniclub, Mutar Bar…). Because the null_city candidate generator pairs venues with the **same name within 200 m** (`pipeline/generate-venue-candidates.js:11,69`), shared centroids cause any same-named pair pinned to a centroid to be proposed for merge, and they let unrelated venues *look* co-located. `[C]`

### R5 — Operator corrections do not survive re-ingestion: the rule layer is structurally disconnected `[C]`

This is a confirmed defect cluster, not a tuning issue:

- **D1 — Merge anti-recreation rules can never fire.** A merge writes a `VENUE_OVERRIDE` rule keyed on the loser's **venue name** (`match_raw_location = drop_v.canonical_name`, `20260713_merge_transfer_genres.sql:200-207`). But the rule engine's only lookup call is `lookupRule(rawEvent.raw_location, rawEvent.provider)` (`rule-engine.js:24`), and `raw_location` is the **city string** for every provider (TM: `venue.city.name`; alpogo/autoentrada: `localidad`). A venue-name key can never match a city-string probe. **All 207 VENUE_OVERRIDE rules are dead letters.** The precedence comment "1. VENUE_OVERRIDE rule (always wins)" (`integrate.js:36`) documents intent the code does not implement. `[C]`
- **D2 — Provider-scoped rules never fire from Stage 5.** `applyRules` reads `rawEvent.provider`, but no normalizer sets a `provider` field and `buildEventSpatialState` does not pass the provider name in — so `lookupRule` always probes with `provider=undefined` and only **global** (`match_provider=''`) rules can match. The Workbench's ORPHAN_CITY resolution — its highest-volume action (836 clusters) — creates **provider-scoped** GEO_OVERRIDE rules, which are therefore unreachable. Consistent with the 5 `resolution_failed` clusters observed. `[C]`
- **D3 — The strongest available identity signal is discarded.** TM supplies a stable venue ID (`_embedded.venues[0].id`); `normalizeTmEvent` never reads it and no `provider_venue_id` column exists anywhere. (The pipeline *does* keep `attraction.id` for artists — the venue omission is an implementation gap, not a philosophy.) `[C]`
- **D4 — Re-ingested events re-attach to tombstoned venues.** `syncVenuesShadow` selects venues by fingerprint with **no `merged_into` filter** (`backend/venues.js:373-379`), so a new event whose fingerprint equals a merged loser's is linked to the **hidden merged venue**, not the winner — the merge silently un-does itself from the public feed's perspective. `[C]`

Net effect: after an operator merges a duplicate, the very next ingest run can (a) route new events back to the tombstone (D4), or (b) mint a fresh fingerprint variant (R1/R2) that no rule intercepts (D1/D2). This is the confirmed mechanism behind "corrected venues being recreated by later ingestion."

---

## 3. Why merges currently exist

**Almost all merges compensate for upstream fingerprint fragmentation, not genuine editorial ambiguity.** `[C]`

Classifying the 214 candidates and the fragmentation evidence into the audit's taxonomy:

| Class | Definition | Share of observed merges | Evidence |
|---|---|---|---|
| **F — Canonicalization / data-model defect** | Same venue split because *city* is in the key and resolves inconsistently (incl. `null_city`) | **~94%** (201 null_city + several manual CABA/Buenos-Aires, caba splits) | 201/214 candidates; `Salon Pueyrredon` caba↔Buenos Aires; `CC Bula` caba↔Buenos Aires `[C]` |
| **E — Data-model defect** | Same venue split because *name qualifier* is in the key | small but high-value | Club Paraguay / Güemes; TM multi-room `[C]` |
| **C — Geocoding limitation** | Fallback centroids make unrelated venues co-located → false candidates; wrong geocode makes the winner's coords wrong | material | 51-venue and 47-venue centroid clusters; false pairs (CC Bula × Tip Top Deluxe, × Algonquin) `[C]` |
| **B — Provider data limitation** | TM emits wrong/foreign city → nonsense fingerprint split | material for TM | Williams Center [Brno/New York]; Fenway Park [Houston/Quincy]; TEATRO SERGIO MAGAÑA [Córdoba/México] `[C]` |
| **A — Unavoidable ambiguity** | Genuinely insufficient source evidence to decide | **rare** | A handful of manual candidates were correctly *rejected* as different venues, i.e. the system's own false positives, not unavoidable dupes `[C]` |
| **G — Overwrite/authority defect** | Manual correction lost to later ingest | **structural, confirmed** | D1 (dead VENUE_OVERRIDE rules), D2 (dead provider-scoped rules), D4 (re-linking to tombstoned venues) — see §2 R5 `[C]` |
| **H — Operator UX limitation** | Merge tooling proposes bad pairs / hard to reverse | present | candidate generator keys on name+200 m over shared centroids → unrelated pairs surface `[C]` |

**Bottom line:** the merge queue is >90% a *cleanup channel for identity keys the pipeline should not have split*. Only a small minority of merges are legitimate editorial reconciliation of truly ambiguous evidence. `[C]`

---

## 4. Role and measured impact of geographic canonicalization

Full treatment in the verdict document; summary here.

**`geo_entities` (894 rows) is an internal administrative map that the public product does not read.** `[C]`

- Public discovery is **coordinate-and-text driven**:
  - `api/nearby.js` → `nearby_events()` PostGIS RPC → pure `coords` (lat/lng). No geo_entity. `[C]`
  - `api/events.js` city mode → filters `events.city`/`raw_city` **text** via `ilike`, ranks by `data/city-coords.json` centroid (**30 cities**, hardcoded). Comment in `backend/queries.js:154`: *"canonical_city_id is not used for retrieval — it is enrichment metadata only."* `[C]`
  - `api/venue.js` selects `city, lat, lng` — no geo_entity_id. `[C]`
- `src/` (public app) contains **zero references** to `geo_entity_id`/`geo_entities`. `[C]`

**Does canonicalization participate in venue identity?** Indirectly and harmfully via the `city` label it feeds into the fingerprint, and via the centroids it supplies as fallback coordinates. It does **not** participate in matching venues to each other (that is name+city fingerprint + optional coord/name fuzzy in `venue-matcher.js`). `[C]`

**Classification (see verdict doc):** predominantly **E (Redundant)** for structured providers whose provider geography is already stable, **D (Misapplied)** where its centroids leak into venue coordinates, with a genuine **G (Required)** core: it powers the *editorial conflict queue* (`resolution_conflicts`, all 1,000 rows `entity_type='city'`) and the operator city-rule workflow. It is **not** required by public discovery. `[C]`

---

## 5. Is CheSafari unnecessarily rebuilding geographic knowledge?

**Yes, partially — and measurably.** `[C]`

- For **95% of events** (Ticketmaster) the provider already supplies verified `lat`/`lng`, `city`, `state`, `country`. Safari accepts the coordinates (good) but then **re-derives a canonical city** and maintains an 894-row `geo_entities` world map plus a 30-city `city-coords.json` plus `canonical_cities` — three parallel geographic tables — none of which the public reader consults. The provider's geography is the authority the public path effectively already uses (via coordinates). `[C]`
- For **scraped events** Safari genuinely needs *some* geocoding, because the source has no coordinates. But it currently does this by forward-geocoding a **bare venue name** with no confidence gate — the single most damaging step — rather than reverse/structured lookup with city+country context. This is not "rebuilding a world map," it is "inventing coordinates unreliably." `[C]`

So there are two distinct over-builds:
1. A **canonical administrative entity model** (`geo_entities`/`canonical_cities`) duplicated three ways and unused by the public product. *(delegatable / reducible)*
2. An **unreliable name-only geocoder** substituting for provider/geocoder geography. *(needs correction, not deletion)*

Crucially these two must not be conflated: removing the administrative model does **not** remove the need to geocode scraped events, and fixing the geocoder does **not** require the administrative model.

---

## 6. Recommended architectural direction

**Primary recommendation: BYPASS BY SOURCE TYPE (Option 3), executed as REDUCE (Option 2) for the canonicalization layer.** `[SI]`

Rationale, strictly from evidence:

1. **Do not remove `geo_entities` outright.** It is the backbone of the editorial conflict queue and the operator city-rule workflow, which are live and load-bearing for scraped-source triage (836 ORPHAN_CITY + others). Removing it would break Workbench, not the public product. → rules out REMOVE-everything and naive REPLACE.
2. **Do not keep the current architecture unchanged.** >90% of merges are compensating for a fingerprint that embeds an unstable city, and the geocoder confidently invents wrong coordinates. → rules out KEEP.
3. **Take city out of the venue identity key** (the E/F defect that causes ~94% of merges). Identity should be evidence-based: provider venue ID when present, else normalized name anchored by *coordinates* (which are stable and provider-supplied for 95% of the table), with city as an *attribute*, not a key component. → this is the REPLACE-the-identity-model core, but scoped to the fingerprint only, preserving existing `venues.id` UUIDs and `events.id`.
4. **For structured providers, trust provider geography;** stop routing TM city through the canonical model for identity purposes. Canonicalize a *display label* lazily, downstream, if at all. → BYPASS BY SOURCE TYPE.
5. **For scraped providers, keep canonicalization + geocoding but make them safe:** add a confidence gate to Nominatim, never accept a name-only geocode without city/country corroboration, and quarantine (don't publish) failures instead of pinning them to a national default. → REDUCE + repair.

This is the **smallest architecture that preserves required product behavior** (working rule): public discovery keeps working unchanged (it is coordinate/text-based), the editorial queue keeps working, existing IDs are preserved, and the fragmentation engine is disarmed at its source.

**Reversibility:** the decision is reversible **today** — nothing here deletes `geo_entities`, changes public IDs, or alters the public read contract. It becomes harder to reverse once (a) the fingerprint definition changes and venues are re-keyed, or (b) historical merges are collapsed. Sequence those last, behind explicit approval and a rollback log. `[SI]`

---

## 7. First implementation loop to approve next

**Loop 1 — Stop new data contamination** (see next-loops doc). Rationale: every day the current pipeline runs it mints more `null_city` and wrong-city fingerprints and more centroid-pinned coordinates, enlarging the cleanup backlog. Loop 1 is non-destructive (no re-keying, no merge collapse, no schema break): gate the name-only geocode, stop writing `null`/national-default coordinates as if they were venue locations, and stop splitting fingerprints on `null` city. It buys time and stops the bleeding before any historical or structural change is attempted.

---

## 8. Separation of concerns for any future work

- **Immediate safety fixes:** geocoder confidence gate; quarantine failed geocodes; stop `null_city` fingerprint creation; stop proposing merge candidates across shared centroids; **exclude merged venues from `syncVenuesShadow` linking (D4)**; **wire the rule engine so merge rules and provider-scoped rules can actually fire (D1/D2)**. *(Loop 1 + parts of Loop 4)*
- **Architectural changes:** remove `city` from the venue identity key; capture provider venue IDs (D3); bypass canonicalization for structured providers; define evidence-based identity. *(Loops 2, 3)*
- **Historical cleanup:** collapse existing fragmented fingerprints; re-home stranded merged-venue data; re-point centroid-pinned venues. *(Loop 5)*
- **Optional future improvements:** apply the same identity audit to artists/organizers. *(Loop 6)*

Stop here. No fixes implemented. Await explicit approval before any change.

---

## Appendix A — Stage 2: Inventory of every identity mechanism

Columns: **Def/Write/Read** = where defined / written / read · **Role** = Authoritative (A) / Advisory (adv) / Derived (D) · **Participates in** = C=creation, M=matching, G=candidate generation, X=merging, D=display only.

| # | Mechanism | Def / Write / Read | Role | Overwritable? | Conflicts with | Participates | API vs scraped difference | Survives operator correction? |
|---|---|---|---|---|---|---|---|---|
| 1 | **Provider venue ID** | TM supplies `_embedded.venues[0].id`; **never written — discarded at `normalizeTmEvent`** (D3). No column exists. | — (absent) | n/a | its absence conflicts with everything | none | API-only signal, unused | n/a `[C]` |
| 2 | **Normalized venue name** (`canonical_name`) | first-seen `venueName` at `insertVenue` (`backend/venues.js:151`); read by candidate generator + V2 matcher index | A (de-facto: seeds fingerprint) | pipeline-writable unless in `manually_edited_fields` | aliases, raw names | C M G X | same both | protected only if field marked manual `[C]` |
| 3 | **Canonical name vs display name** | `display_name = toDisplayName(name)` at insert | D | yes | — | D | same | yes `[C]` |
| 4 | **Raw names** | kept only as event `venue_name` + accumulated into `aliases` | adv | append-only | canonical_name | M (V2 alias index) | same | yes `[C]` |
| 5 | **Aliases** | `updateVenue` appends variants (`venues.js:320-335`); merge unions loser's name in | adv→M | append-only unless protected | can inherit from **wrong** merges (Club Paraguay case) | M (V2 index), X | same | alias pollution survives rollback of events but merge-added alias is NOT removed on rollback `[C]` |
| 6 | **Fingerprint** | `shared/venue-fingerprint.js:51`; written at insert, UNIQUE | **A — the identity key** | never updated in place | name variants, city variants | C M G X | city half differs by source path | **No** — operator edits to name/city do NOT re-key the fingerprint; next ingest still probes old key `[C]` |
| 7 | **Name similarity** | Levenshtein in `venue-matcher.js` (V1 0.65 floor; V2 guards 0.80/0.90) | adv | n/a | fuzzy cross-matches ("Bianca"≈"Barranco") | M | TM gets stricter floor (guard 3) | n/a `[C]` |
| 8 | **Address similarity** | **does not exist** — `address` is editorial-only, never compared | — | — | — | none | — | — `[C]` |
| 9 | **Raw city / normalized city** | `raw_city` (Stage-1) + `city` (Stage-2/display) on events; `city` on venues | A (via fingerprint) | drift-guarded upgrade (`shouldUpgradeCity`) | canonicalization layers disagree (caba/Buenos Aires/CABA) | C M G | API: raw provider string; scraped: canonicalized | city edits don't re-key fingerprint `[C]` |
| 10 | **Country / region** | TM `country_code` on events; `region` labels | adv | yes | wrong TM cities cross countries | M (bbox hard filter) | API-only (`country_code`) | yes `[C]` |
| 11 | **Lat/lng** | provider (A-flow), geocoder/centroid (B-flow); `venues.lat/lng` upgraded only on higher confidence | A for discovery; adv for identity | confidence-gated | centroid collisions; wrong geocodes with high confidence | M (proximity boost), G (200 m rule) | API: real; scraped: invented | protected only if field marked manual `[C]` |
| 12 | **Distance thresholds** | 200 m (candidate gen), <1 km/<5 km boosts, CITY_RADIUS_KM bbox | adv | n/a | centroids make everything "within 200 m" | M G | same | n/a `[C]` |
| 13 | **Geocoder result IDs** | Nominatim `place_id`/`osm_id` **not preserved** — only lat/lng/displayName cached | — (absent) | — | re-geocode can differ across runs | none | scraped only | — `[C]` |
| 14 | **geo_entity_id** | FK on venues+events; written by pipeline precedence chain (`resolveGeoEntityId`) and operators | adv (metadata) | pipeline fills when null; operator via `edit_venue` | can disagree with coords (Sergio Magaña: MX coords, AR entity) | **not** in venue matching; D | both | operator value kept (fill-only when null) `[C]` |
| 15 | **Provider scope** | `match_provider` on rules; per-provider V2 flags | adv | — | **D2: provider never reaches Stage 5 lookup** | M(rules) — broken | flags differ per provider | n/a `[C]` |
| 16 | **Canonical rules** | `canonical_rules`; written by Workbench + merges; read at warm | intended A, **partially dead** (D1/D2) | operator-editable | keyed on city string vs venue name mismatch | intended M X-followup | global rules only fire | rules survive but may not fire `[C]` |
| 17 | **Manual operator decisions** | `manually_edited_fields` + `edit_venue` RPC + merge approvals | A (per field) | no (pipeline blocked; discrepancies recorded) | D4 bypasses at the *linking* level | C M X | same | yes for fields; **no** for identity key `[C]` |
| 18 | **Merge history** | `venue_merge_candidates`, `venue_merge_event_log`, `venue_mutations`, `editorial_actions` | A (audit) | append-only | — | X | same | yes `[C]` |
| 19 | **merged_into** | set by `merge_venue_pair`; excluded from V2 index; **not** filtered in `syncVenuesShadow` (D4) | A (tombstone) | rollback clears | D4 | M-exclusion, X | same | survives; but D4 leaks around it `[C]` |
| 20 | **Event→venue reassignment** | merge reassigns via log; rollback restores exactly | A | yes (rollback) | — | X | same | event log preserved `[C]` |

**Parallel identity definitions found `[C]`:** (a) `venues.fingerprint` (name+city slug, UNIQUE) — the operative identity; (b) `venues_cache.cache_key` (`venue::canonicalCity`, accent-preserving — explicitly *not* the same normalization as the fingerprint, `venue-fingerprint.js:6-8`); (c) `events.venue_name` raw text; (d) V1 matcher identity = cache_key vs V2 matcher identity = fingerprint. Four coexisting keys, three normalizations.

---

## Appendix B — Stage 6: Authority & overwrite matrix

Authority order = who wins when values disagree, left to right (1 = last word). "Explicit?" = is that ordering an intentional design or an accident of code order.

| Field | Authority order (1 = last word) | Explicit? | Notes |
|---|---|---|---|
| `canonical_name` | 1 operator (if in `manually_edited_fields`) · 2 first-seen ingest value | explicit | never updated by pipeline after insert; merges do NOT rename winner `[C]` |
| raw/provider name | 1 provider/scraper (event rows immutable per ingest) | explicit | `venue_name` never touched by merge (`merge_venue_pair` step 2 comment) `[C]` |
| `aliases` | 1 operator (protected) · 2 pipeline append · 3 merge union | explicit-ish | **rollback does not remove merge-added alias** — accidental asymmetry `[C]` |
| `address` | 1 operator only | explicit | editorial-only set `[C]` |
| `city` | 1 operator · 2 higher-confidence ingest (`shouldUpgradeCity` ≥0.65 over <0.65) · 3 first-seen | explicit | but city *label* fix ≠ identity fix (fingerprint keeps old city slug) `[C]` |
| `region` | rides with city | accidental | `[C]` |
| `country` | provider only (events); venues have no country column | accidental | venue country only derivable from coords `[C]` |
| `lat`/`lng` | 1 operator · 2 higher-`geo_confidence` ingest · 3 first-seen | explicit | **defect: a wrong geocode with conf 0.97 outranks a correct centroid and can only be beaten by operator** (Club Paraguay) `[C]` |
| `geo_entity_id` | 1 operator · 2 pipeline fill-when-null | explicit | pipeline never overwrites non-null `[C]` |
| provider IDs | — nonexistent (D3) | — | `[C]` |
| source attribution | `geo_source`, rule `source`, mutation `provider` — append/label only | explicit | `[C]` |
| confidence (`geo_confidence`) | rides with coords | explicit | `resolution_confidence` separately computed offline `[C]` |
| `manually_edited_fields` | operator only (via `edit_venue`) | explicit | `[C]` |
| `merged_into` | 1 rollback · 2 merge | explicit | but D4 makes linking ignore it `[C]` |

**Direct answers:**
- *Who has the last word?* The operator — for **fields**. Nobody has the last word for **identity**: the fingerprint is un-editable and re-derived per event, so ingestion always re-decides identity. That asymmetry is the core authority defect. `[C]`
- *Explicit or accidental?* Field-level protection is explicit and well-built (`manually_edited_fields`, discrepancies, drift guards). Identity-level authority was never designed — accidental. `[C]`
- *Can lower-confidence automation overwrite higher-confidence data?* For fields, no (guards). For identity, yes: a wrong-but-high-`geo_confidence` geocode seeds coords that then win drift protection forever (guards compare the *stored* confidence, which is the wrong geocode's 0.97). `[C]`
- *Can ingestion overwrite operator decisions?* Not field values; but it can **route new events away from or back onto** operator-corrected venues (D1/D2/D4), which functionally overrides the correction. `[C]`
- *Does merging permanently alter evidence?* Mostly no (loser row, event log, mutations all preserved) — except the winner's alias union and `city=COALESCE(city, drop.city)` are not reverted on rollback (alias explicitly; city only if winner's was null). `[C]`
- *Does rollback restore everything?* Events: yes, exactly (via log). Loser: yes. Winner: aliases **no**, coalesced city **no**, transferred genres **yes** (since 20260713). `[C]`
