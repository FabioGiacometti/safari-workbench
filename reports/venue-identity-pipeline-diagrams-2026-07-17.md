# Venue Identity Pipeline — Flow Diagrams

**Date:** 2026-07-17 · Companion to `venue-identity-pipeline-audit-2026-07-17.md`

All stage references are to `c:/projects/safari-venue-genres`. `[C]` confirmed from code.

---

## Flow A — Structured API provider (Ticketmaster) — 95% of events

TM supplies coordinates directly, so **no geocoding runs**. The identity risk is entirely in the **city half of the fingerprint**.

```mermaid
flowchart TD
  A0["TM API response\n_embedded.venues[0]"] --> A1["Stage 1 Normalize\nnormalizeTmEvent()\nlib/normalize/ticketmaster.js"]
  A1 --> A1a["lat_hint/lng_hint = venue.location.latitude/longitude\ncountry_code = venue.country.countryCode\nraw_location = venue.city.name (RAW, uncanonicalized)\nvenue_hint = venue.name"]
  A1a --> A1b{"inCountryBbox(lat,lng,cc)?"}
  A1b -- no --> Ax["DROP event (return null)"]
  A1b -- yes --> A2["Stage 2 GeoResolve\nresolveGeo() text-only on raw_location\nhierarchy-resolver.js"]
  A2 --> A3["Stage 3 VenueResolve\nresolveVenueV2() (mode=on)\nvenue-matcher.js\nfuzzy floor 0.90 for TM (guard 3)"]
  A3 --> A35["Stage 3.5 reconcileGeoVenue()\nvenue geo boosts city candidate"]
  A35 --> A4["Stage 4 classifyConflict()"]
  A4 --> A5["Stage 5 applyRules()\ncanonical_rules VENUE_OVERRIDE / GEO_OVERRIDE"]
  A5 --> A6["finalizeGeo()\nPRIORITY: venue-cache>0.6 → PROVIDER lat/lng (0.9) → geo centroid → national default"]
  A6 --> AF["FINGERPRINT = venueFingerprint(venueName, city)\ncity = geoEntity.display_name OR provider raw_location"]
  AF --> AV["syncVenuesShadow(): upsert venues by fingerprint\nbackend/venues.js"]
  AV --> AU["upsertEvents(): events.venue_id, lat, lng, city, geo_entity_id"]
  AU --> AS["seedTmCities(): auto-INSERT new geo_entities from TM coords\n(no review queue)"]
  AU --> PUB["PUBLIC READ: coords (nearby) + city text (events)\ngeo_entity_id NOT read"]

  style Ax fill:#c0392b,color:#fff
  style A6 fill:#e67e22,color:#fff
  style AF fill:#8e44ad,color:#fff
  style PUB fill:#27ae60,color:#fff
```

For TM, `finalizeGeo` almost always returns branch 2 (**provider lat/lng, confidence 0.9**), so coordinates are trustworthy `[C]`. The break is at `AF`: `city` is `geoEntity.display_name` when a geo entity resolved, else the **raw provider city string** (`integrate.js:594,613`). When TM's `city.name` is wrong/foreign, that wrong string enters the fingerprint and splits the venue. `[C]`

---

## Flow B — Scraped source (alpogo / autoentrada / edenentradas)

No coordinates from source. Safari **forward-geocodes the venue name** to invent coordinates. Identity risk is in **both** halves plus the coordinates themselves.

```mermaid
flowchart TD
  B0["Scraped page → raw event\ndonde.venue[], donde.localidad[]"] --> B1["Stage 1 Normalize\nnormalizeAlpogoEvent() etc.\nvenue_hint = venue string\nraw_location = localidad OR city-from-title fallback\nNO coordinates · country_code='ar' conf 0.2"]
  B1 --> BG["PRE-PASS geocodeMissingVenues()\nlib/geocode.js"]
  BG --> BG1["nominatim q='venue, syntaxCity, Argentina' limit=1 countrycodes=ar\nTAKE RESULT #1 — NO confidence gate"]
  BG1 -- miss --> BG2["nominatim q='venue, Argentina'\n(CITY CONTEXT DROPPED)"]
  BG2 -- miss --> BG3["photon q='venue city Argentina' bbox=AR limit=1"]
  BG1 -- hit --> BB["validateBbox(lat,lng,canonicalCity)\ncity radius check"]
  BG3 -- hit --> BB
  BB -- outside radius --> BR["REJECT coords → will use city centroid"]
  BB -- inside / city unknown (null) --> BC["write venues_cache entry\nconfidence = nominatim/photon const"]
  BG3 -- miss --> BM["geocode MISS → city centroid fallback"]
  B1 --> B2["Stage 2 GeoResolve resolveGeo() text-only"]
  B2 --> B3["Stage 3 VenueResolve resolveVenue()/V2\ncityHint from Stage 2"]
  B3 --> B35["Stage 3.5 reconcileGeoVenue()"]
  B35 --> B4["Stage 4 classifyConflict()\nUNMATCHED / GEO_AMBIGUOUS / ORPHAN_CITY ..."]
  B4 --> B5["Stage 5 applyRules()"]
  B5 --> B6["finalizeGeo()\nvenue cache coords (geocoded, maybe WRONG) → geo centroid → national default(0.1)"]
  B6 --> BF["FINGERPRINT = venueFingerprint(venueName, city)\ncity may be null → '::unknown' variant"]
  BF --> BV["syncVenuesShadow(): upsert by fingerprint"]
  BV --> BU["upsertEvents()"]
  BU --> BCL["conflict clusters → resolution_conflicts (operator queue)"]
  BU --> PUB2["PUBLIC READ: coords (nearby) + city text (events)"]

  style BG1 fill:#c0392b,color:#fff
  style BG2 fill:#c0392b,color:#fff
  style B6 fill:#e67e22,color:#fff
  style BF fill:#8e44ad,color:#fff
  style PUB2 fill:#27ae60,color:#fff
```

Red = the two most damaging steps: **name-only geocode with `limit=1` and no confidence gate**, and the **city-dropped retry**. Together they produced "Club Paraguay → Formosa (−26.18,−58.16), confidence 0.97." `[C]`

---

## Geocoding terminology used (verified)

| Operation | Present? | Where | Evidence |
|---|---|---|---|
| **Forward geocoding** (name/text → coordinates) | **Yes — primary** | `geocodeVenue()` Nominatim `/search?q=` and Photon `/api?q=` | `lib/geocode.js:14-38` `[C]` |
| **Reverse geocoding** (coordinates → entity/address) | **No** | — | not found anywhere `[C]` |
| **Place search via Nominatim** | Yes (this is the forward call) | `nominatimQuery()` `limit=1 countrycodes=ar` | `lib/geocode.js:15` `[C]` |
| **Fallback coordinates / centroids** | **Yes — heavily** | city-entity centroid, `CITY_COORDS` centroid, `DEFAULT_COUNTRY_COORDS` national default | `integrate.js:617,621`; `venue-resolver.js:210,238` `[C]` |
| **More than one of these** | **Yes** | forward geocode + 3 tiers of centroid/default fallback | `[C]` |

The Workbench-side geo-entity creation uses a **separate** forward search proxy (`/api/admin/geo-lookup` → Nominatim), operator-triggered, per `docs`/memory — distinct from the pipeline geocoder. `[C]`

---

## Per-stage contract table

Legend: **In** = input · **Out** = output · **+**=fields added · **~**=fields changed · **−**=fields removed/dropped.

### Flow A (Ticketmaster)

| Stage | In | Out | + / ~ / − | Confidence | Authority | On failure | Retry | Persisted? | Later ingest can overwrite? |
|---|---|---|---|---|---|---|---|---|---|
| 1 Normalize | TM JSON | pre-geo event | + lat_hint,lng_hint,country_code,raw_location,venue_hint,region,genre | provider=1.0 | **Provider (TM)** | out-of-bbox → **drop** | none | no | n/a |
| 2 GeoResolve | raw_location text | geo candidates | + top_candidate,confidence | 0–0.95 | derived (text match) | empty candidates | none | no | n/a |
| 3 VenueResolve | venue_hint | venue candidates | + top_candidate,venue_geo_entity_id | 0–1.0; TM fuzzy floor 0.90 | derived | unresolved → new venue | none | no | n/a |
| 3.5 Reconcile | geo+venue | boosted geo | ~ candidate confidences | derived | derived | passthrough | none | no | n/a |
| 4 Conflict | event+geo+venue | conflicts[] | + conflicts | n/a | derived | (never forces) | none | later (batch) | n/a |
| 5 Rules | all above | final ids | + final_geo_id,final_venue_id,resolution_mode | rule=1.0 | **canonical_rules / operator** | no rule → heuristic | none | no | n/a |
| 6 finalizeGeo+upsert | all | events row + venue row | + lat,lng,city,geo_entity_id,fingerprint | 0.9 (provider branch) | **Provider coords; city=entity/raw** | national default (0.1) | none | **yes** | yes, via drift guards |

### Flow B (scraped)

| Stage | In | Out | + / ~ / − | Confidence | Authority | On failure | Retry | Persisted? | Later ingest overwrite? |
|---|---|---|---|---|---|---|---|---|---|
| 0 Geocode pre-pass | venue+city strings | venues_cache coords | + lat,lng,displayName,source,confidence,bboxValid | nominatim/photon const, **no gate** | **Geocoder (weak)** | miss → centroid; bbox-fail → reject | Nominatim→Nominatim(no city)→Photon | **yes (venues_cache)** | cache reused across runs |
| 1 Normalize | scraped raw | pre-geo event | + venue_hint,raw_location (may be title-fallback) | 0.2 country | scraper | missing fields → null (skip) | none | no | n/a |
| 2–5 | (as Flow A) | | | | | | | | |
| 6 finalizeGeo+upsert | all | events + venue | + lat,lng,city (maybe null),fingerprint | cache/centroid/0.1 | **Geocoder or centroid** | national default | none | **yes** | drift guards |

---

## Where identity is created (single sentence per site)

1. **`shared/venue-fingerprint.js:51`** — `venueFingerprint(name, city)` computes the identity key. `[C]`
2. **`pipeline/integrate.js:343,389`** — computes the fingerprint per event and maps events→venues. `[C]`
3. **`backend/venues.js:138-180` (`insertVenue`)** — the ONLY place a venue row is born; keyed on fingerprint. `[C]`
4. **`backend/venues.js:182-344` (`updateVenue`)** — mutates an existing fingerprint's venue (drift-protected). `[C]`
5. **Merge RPC `merge_venue_pair`** (live DB; body in `workbench/supabase/migrations/20260713_merge_transfer_genres.sql`) — reassigns events, sets `merged_into`, writes a `VENUE_OVERRIDE` rule. `[C]`
