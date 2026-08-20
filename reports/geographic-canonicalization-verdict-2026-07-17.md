# Geographic Canonicalization — Verdict

**Date:** 2026-07-17 · Companion to `venue-identity-pipeline-audit-2026-07-17.md`
**Subject:** `geo_entities` (894 rows) + `canonical_cities` + `city_resolutions`/`geo_resolutions` + `canonical_rules` (GEO side) + in-code layers (`CITY_ALIASES`/`CITY_ABBREVIATIONS`/`CITY_REDIRECTS`, `data/city-coords.json`).

**Confidence legend:** `[C]` confirmed · `[SI]` strongly inferred · `[U]` unknown.

---

## 1. What the canonicalization system actually is

Four overlapping generations coexist, all live `[C]`:

| Generation | Artifact | Status |
|---|---|---|
| G0 in-code | `shared/city-normalize.js` maps + `data/city-coords.json` (30 cities) | actively used by pipeline **and public API ranking** |
| G1 | `canonical_cities` + `city_resolutions` | legacy; still the rule-registry fallback and `legacy_city_id` bridge |
| G2 | `geo_entities` + `geo_resolutions` (Phase 5) | primary; 894 entities; auto-seeded from TM (`seedTmCities`, no review) |
| G3 | `canonical_rules` (GEO_OVERRIDE) + `resolution_conflicts` + Workbench | editorial layer; **partially disconnected** (D2: provider-scoped rules unreachable) |

Three separate ID formats (`cordoba-ar`, `geo::city::cordoba-ar`, city-key `"córdoba"`) require permanent bridging code (`toLegacyCityId`, `resolveByAnyId`, `getGeoEntityBridged` — `integrate.js:87-122`). `[C]`

---

## 2. Reads/writes trace — what canonicalization actually affects

| Surface | Uses geo canonicalization? | Evidence |
|---|---|---|
| **Venue identity** | **Yes — harmfully, via the city label** it feeds into `venueFingerprint(name, city)`. Not via `geo_entity_id` (never consulted for identity). | `integrate.js:594` city = `geoEntity.display_name`; fingerprint at `:343` `[C]` |
| **Venue matching (Stage 3)** | Marginal: +0.05 city-hint boost; `venue_geo_entity_id` feeds Stage 3.5 geo boost. Never decisive on its own. | `venue-matcher.js:352-361`, `geo-venue-reconciler.js:30` `[C]` |
| **Candidate generation** | No direct read; **indirect harm** — its centroids become venue coords, collapsing distinct venues to <200 m. | `generate-venue-candidates.js:69`; 51-venue + 47-venue centroid clusters `[C]` |
| **Deduplication (events)** | Yes: `dedup_key = title+city+date` uses the canonical city label. City drift ⇒ missed cross-provider dedup. | `shared/dedup.js:13` `[C]` |
| **Event discovery (nearby/radius)** | **No.** Pure PostGIS on `coords`. | `api/nearby.js`, `nearby_events()` `[C]` |
| **City filtering (public)** | **Text-level only:** `city.ilike OR raw_city.ilike`; explicit comment "canonical_city_id is not used for retrieval". The *query string* is canonicalized via **G0 in-code maps**, not `geo_entities`. | `backend/queries.js:145-159`, `api/events.js:17-22` `[C]` |
| **Ranking** | G0 only: `city-coords.json` centroid (30 cities) for discovery score. | `api/events.js:11,110` `[C]` |
| **Public URLs / venue page** | No geo_entity usage. | `api/venue.js` `[C]` |
| **Provider ingestion** | Yes: Stage 2/5 resolve city → label + `geo_entity_id` metadata; TM auto-seeds new entities. | `integrate.js:414-423` `[C]` |
| **Operator editing** | Yes — core: conflict queue (1,000 clusters, all `entity_type='city'`), geo-entity picker, `edit_venue` geo attach, Nominatim-backed geo-entity creation. | Workbench handlers `[C]` |
| **Reporting** | Yes: spatial coverage metrics read `geo_entity_id`. | `integrate.js:879-972` `[C]` |
| **Multitenancy assumptions** | None found. | `[C]` |

---

## 3. Classification (multiple labels apply, by function)

| Label | Verdict | Evidence |
|---|---|---|
| **A. Independent** | **No** — it is not neutral; it feeds the fingerprint's city half. | R1 in main audit `[C]` |
| **B. Beneficial** | **Yes, narrowly**: (1) city-hint/geo-boost disambiguation of same-named venues across cities; (2) the editorial conflict workflow it powers; (3) display labels for scraped events that have no reliable city. No measurable evidence it reduces venue fragmentation — the fragmentation data points the other way. | `[C]` for existence; `[U]` for net fragmentation benefit |
| **C. Harmful** | **Yes, in three concrete ways:** (1) its inconsistent output (CABA/Buenos Aires/caba/null) is the top fragmentation driver via the fingerprint (~94% of merges); (2) its centroids leak into `venues.lat/lng` as fake precision (51+47-venue clusters), corrupting proximity logic; (3) its rule layer gives operators the *belief* their fixes propagate while D1/D2 make many rules dead letters. | `[C]` |
| **D. Misapplied** | **Yes** — an administrative/display model is being used as (a) an identity-key ingredient and (b) a coordinate source. Neither is a responsibility it should own. | `[C]` |
| **E. Redundant** | **Yes for structured providers:** TM already ships city/state/country/coords; the public reader consumes coords + text. The 894-entity map (auto-seeded *from TM itself*) re-derives what TM already said, and `city-coords.json`/`canonical_cities`/`geo_entities` triplicate centroid knowledge that OSM/Nominatim maintain globally. | `[C]` |
| **F. Removable** | **Partially:** removable from *venue identity* (stop keying fingerprints on city) and from *structured-provider ingestion* (pass provider city through as label) **without breaking any public behavior** — public reads never touch it. **Not removable** from scraped-source triage today. | `[C]` for public-path independence |
| **G. Required** | **Yes, for one thing:** the operator conflict/rule workflow for scraped sources (ORPHAN_CITY etc.) and the geo labels it assigns to venue records that arrive with no usable geography. Removing `geo_entities` outright breaks Workbench flows that are in active use. | `[C]` |

**Net verdict: D + E dominant, with a real but narrow G core.** The model should be **demoted from identity ingredient to derived display/administrative metadata** (Option 2/REDUCE), and **bypassed for structured providers** (Option 3), while its editorial workflow is kept for scraped sources.

---

## 4. The three-requirement separation the prompt asked for

1. **Geography to display & discover venues** — needed by the product. Currently satisfied by `lat/lng` + a city *text label*. Provider-supplied for 95% of events. Does **not** require a canonical entity model; requires trustworthy coordinates and a human-readable label. `[C]`
2. **Geography to resolve venue identity** — currently *abused*: the city label is inside the identity key. Evidence shows geography should be **corroborating evidence** (coords proximity, country bbox) rather than a key component. `[C]`
3. **Canonical geographic entities as an internal admin model** — needed only by the editorial workflow and reporting. Legitimate, but it is a *consumer* of resolved data, not a gatekeeper of ingestion. `[C]`

The current architecture conflates all three; the observed fragmentation is the cost of that conflation.

---

## 5. Is CheSafari duplicating external geographic knowledge?

**Yes.** Three internal centroid tables (city-coords.json, canonical_cities, geo_entities) reproduce a subset of what Nominatim/OSM (already a dependency) and the providers themselves supply. TM city auto-seeding literally copies provider geography into the internal map — the map is downstream of the sources it is supposed to canonicalize. What is genuinely *internal* knowledge is only: alias/redirect decisions with editorial meaning (e.g. "Palermo ⇒ CABA", "villa dolores(eden) ⇒ caba") — i.e. the **rules**, not the **entities**. Rules could live keyed to external IDs or plain labels; they don't require a proprietary world map. `[C]` for the duplication; `[SI]` for the delegability.
