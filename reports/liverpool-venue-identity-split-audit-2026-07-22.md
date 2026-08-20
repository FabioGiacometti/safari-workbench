# Liverpool Club venue-identity audit — 2026-07-22

Audit-only. No production data mutated, no venue created/split/merged, no rule
activated/deleted, no cache invalidated, no code changed, no push, no deploy.

## 1. Repository and safety state

| Repo | Path | Branch | Starting HEAD | Ending HEAD | git status |
|---|---|---|---|---|---|
| safari-venue-genres (worktree of `safari`) | `c:/projects/safari-venue-genres` | `feat/editorial-integrity-loop` | `7f1c46a` | `7f1c46a` (unchanged) | clean at start and end; one scratch script (`scratchpad-liverpool-phase1.mjs`) created for read-only Phase 1 querying and deleted before finishing |
| safari-workbench | `c:/projects/safari-workbench` | `master` | `66aa595` | `66aa595` (unchanged) | pre-existing untracked `.claude/`, `.serena/`, `docs/`, `reports/`, `run_conflicts_matrix.mjs`, `supabase/.temp/` — all untouched; this report is the only new file |

Note: two commits (`01b18a8`, `7f1c46a`) landed on `feat/editorial-integrity-loop` since the prior investigation session, ahead of the `a14d30c` HEAD recorded previously. Both are unrelated feature work (venue-genres public exposure, list-image lightbox) committed by prior sessions, not by this audit. Confirmed via `git log` before starting; not modified in any way here.

All database reads used the fail-closed Supabase adapter pattern (`scripts/lib/fail-closed-supabase.mjs`) which throws immediately on any `insert`/`update`/`upsert`/`delete`/non-allow-listed RPC call. Zero write attempts were recorded across the entire investigation. One live dev server (`npm run dev`) was started solely to reproduce the reported symptom via real HTTP requests; it made no writes (GET requests only) and was stopped before finishing.

### Incident-flow map (produced before Phase 1)

```
alpogo scrape → normalizeAlpogoEvent() → raw_location="Palermo", venueName="Liverpool Club"
   → pipeline/lib/venue/venue-resolver.js: resolveCanonicalVenueSync()
       Stage 0-2 city canonicalization often fails to resolve "Palermo" → city=null for many events
   → pipeline/integrate.js:452  venueFingerprint(venueName, city) → "liverpool-club::unknown" when city=null
   → decideVenueLink() — pure fingerprint-string → venue_id map lookup, NO distance/city sanity check
   → backend/queries.js upsertEvents() — full-row upsert writes venue_id + raw lat/lng
   → backend/venues.js shouldUpgradeCoords() — pure confidence comparison, NO distance/city sanity check,
     arbitrates the *venue* record's own lat/lng whenever a new event proposes different coords
   → venues table (single row, id=5a24ee9c-...) accumulates events from two different
     venues_cache entries ("liverpool club::caba" and "liverpool club::córdoba") over time
   → events.lat/lng (raw) persisted per-event; events.effective_lat/lng exists as an
     overlay column (trigger machinery not present in any tracked migration in either repo)
   → backend/queries.js rowToEvent(): lat = effective_lat ?? lat  (production api/*.js only)
   → api/events.js (production) / vite.config.ts dev proxy (local dev only, does NOT
     apply effective_lat) → src/lib/venue-map-projection.ts → MapboxGlobe.tsx marker
   → Workbench: api/admin/venues (venues table only, no lat/lng on event rows at all)
```

## 2. Repository/code paths involved (Phase 0 map)

| Concern | Location |
|---|---|
| Venue fingerprint | `shared/venue-fingerprint.js` — `venueFingerprint(rawName, canonicalCity)`, format `<slug>::<citySlug\|"unknown">` |
| Venue matching | `pipeline/lib/venue/venue-matcher.js` (cache/fuzzy resolver), `pipeline/lib/venue/venue-link-enrichment.js` (`decideVenueLink`) |
| Venue merge/rollback | **safari-workbench** `supabase/migrations/20260713_merge_transfer_genres.sql` (`merge_venue_pair`, `rollback_venue_merge`), `20260627_venue_candidate_rpcs.sql` (Workbench wrappers + audit log) — not present in safari-venue-genres at all |
| Event→venue linking | `pipeline/integrate.js` (orchestration), `backend/queries.js` `upsertEvents()` (persisted write), `backend/venues.js` `linkEventToVenue()` (single-row path) |
| Venue map rendering | `src/lib/venue-map-projection.ts` (`buildVenueMapProjection`), `src/components/MapboxGlobe.tsx` |
| Workbench venue editing | `src/VenueEditForm.jsx`, `src/api/handlers/venues.js`, `supabase/migrations/20260628_edit_venue_geo_entity.sql` (`edit_venue` RPC — venues-table-only, never writes `events`) |
| Venue/event caching | `src/lib/events-cache.ts` (localStorage, 5 min), `src/hooks/useVenueData.ts` (React Query, 60s), `api/venue.js`/`api/events.js` CDN `Cache-Control` headers (60s–300s fresh, up to 600s stale-while-revalidate) |

Full per-item file/line detail was produced by a parallel research pass and is summarized above; nothing in it was acted on beyond reading.

No dedicated venue-identity/canonicalization doc exists in `safari-venue-genres/docs/`. `backend/venues.js`'s header comments reference three report files (`docs/decisions/2026-07-19-venue-identity-independent-of-geo.md` etc.) that do not exist in that repo's history — the actual files live in `safari-workbench/reports/` under different names. This is a pre-existing documentation-drift issue, noted but out of scope to fix here.

## 3. All Liverpool-related records

**Exactly one venue record matches "Liverpool" in any field, across `venues`, event `venue_name`/`venue_fingerprint`, `canonical_rules`, `venue_merge_candidates`, `venue_discrepancies`, and `editorial_actions` (520 rows scanned, 0 matches in the latter four tables).**

| Field | Value |
|---|---|
| id | `5a24ee9c-3cf8-4b44-b843-1c1e5f7bb83c` |
| fingerprint | `liverpool-club::unknown` |
| canonical_name / display_name | `Liverpool Club` |
| aliases | `["Liverpool Disco"]` |
| city | `Buenos Aires` *(manually corrected)* |
| region | `Argentina` |
| lat / lng | `-34.58768, -58.42866` *(manually corrected — matches real address)* |
| geo_confidence | 0.97 |
| resolution_confidence | 0.916 |
| provider_count | 1 (alpogo only) |
| event_count | 29 |
| first_seen_at / created_at | 2026-05-24T07:01:16Z |
| last_seen_at / updated_at | 2026-07-22 |
| canonical_city_id | `null` |
| geo_entity_id | `null` |
| merged_into | `null` — never involved in any merge |
| manually_edited_fields | `["aliases","city","lat","lng"]` |

**No second venue record exists.** No canonical rule, merge candidate, discrepancy, or editorial-action log entry mentions Liverpool in any form. `editorial_actions` has zero rows for this venue at all — the operator's manual coordinate fix was written via `edit_venue` RPC, which logs to `venue_edit_log`/`venue_mutations`, not `editorial_actions`; this is a pre-existing gap unrelated to the bug itself.

**`venue_mutations` audit trail (the real timeline, 10 rows) — this is the decisive evidence:**

| occurred_at | mutation_type | old → new | action | deviation_km |
|---|---|---|---|---|
| 2026-05-24T07:01:16 | created | — → `(-34.6037,-58.3816)` conf 0.1 | — | — |
| 2026-05-25T00:23:13 | coord_changed | `(-34.60,-58.38)` → `(-31.42,-64.18)` | **upgrading** | 646.4 |
| 2026-06-22 ×5 | coord_changed | `(-31.42,-64.18)` → `(-34.60,-58.38)` | keeping_existing | 646.4 |
| 2026-07-21/22 ×3 | coord_changed | `(-34.5877,-58.4287)` → `(-31.42,-64.18)` | keeping_existing | 641.8 |

Between the last two blocks, a manual venue edit set `lat/lng` to the real Cabrera 4255 address. From then on the (now-correct) BA coordinates correctly resist further drift.

**Independent confirmation of true venue identity (external, not code-derived):** web search confirms "Liverpool Club" is a single, real, well-documented venue at José A. Cabrera 4255, Palermo, CABA, listed on `alpogo.com/lugar/1681` and multiple independent sources (Facebook, Instagram, Indiehoy). No search for a Córdoba "Liverpool"-named venue returns any real distinct match.

**Root of the Córdoba coordinates — found directly in `venues_cache`:**

| cache_key | lat/lng | source | created_at |
|---|---|---|---|
| `liverpool club::caba` | `(-34.595,-58.4249)` — real Cabrera 4255 address | manual | 2026-06-12T00:39:30 |
| `liverpool club::córdoba` | `(-31.4201,-64.1841)` — Córdoba city centroid | manual | **2026-05-24T19:29:29** |

The `córdoba` entry was created as part of a **6-venue manual batch seed**, all at the identical timestamp `2026-05-24T19:29:29.747981`, alongside `gier music club::córdoba`, `casa astral::córdoba`, `teatro maria castaña::córdoba`, `club paraguay guemes::córdoba`, `sala de teatro tau cervantes::córdoba`, `complejo la gran 7::córdoba` — all with terse `"<Name>, Córdoba, Argentina"` display names (no street address), unlike every genuine `nominatim`-sourced Córdoba entry in the same table (which all carry full addresses). This is the fingerprint of a manual/scripted seed operation, and "Liverpool Club" does not belong in it — it is a real Buenos Aires venue, not a Córdoba one.

## 4. Classification of all 29 associated events

All 29 events were fetched directly by `venue_id` (not by name-text match, which pulls in 169 unrelated real-Liverpool-UK/AU/PL events from Ticketmaster — those were excluded from this table). All 29 share `provider=alpogo`, `venue_name="Liverpool Club"`, `venue_fingerprint="liverpool-club::unknown"`, `description="Liverpool Club · Palermo"`.

| Bucket | Count | Basis |
|---|---|---|
| **DEFINITELY_BUENOS_AIRES** (by real-world venue identity) | **29 / 29** | Single real venue confirmed above; every event's own description references "Palermo" (the Buenos Aires barrio); one title explicitly reads "DAVE BOLAÑO en BUENOS AIRES" |
| — of which: raw `lat/lng` currently correct (BA) | 4 | `scraped_at` 2026-05-24 to 2026-06-12, `city="caba"`, coords `(-34.595,-58.4249)` |
| — of which: raw `lat/lng` currently corrupted (Córdoba coords) | 25 | `scraped_at` 2026-06-13 onward, `city=null`, coords `(-31.4201,-64.1841)` — exact match to the bad `liverpool club::córdoba` cache entry |
| DEFINITELY_CORDOBA | 0 | No event shows any Córdoba-specific textual or address evidence |
| PROBABLY_* / AMBIGUOUS | 0 | — |

**This is not a two-venue split scenario.** All 29 events belong to one real physical venue. 25 of them carry corrupted coordinate data; none of them belong to a different venue that needs to be separated out.

## 5. First divergence point and root-cause analysis

**First divergence: 2026-05-25T00:23:13**, when `shouldUpgradeCoords()` (`backend/venues.js`) accepted a 646km coordinate jump for the venue record purely because the incoming confidence (0.9, from the bad `córdoba` cache entry) exceeded the existing confidence (0.1, from the initial low-confidence city-centroid fallback), with **no distance or city-agreement check**.

**Underlying mechanism enabling every event to collide onto one venue_id:** `venueFingerprint(name, city)` collapses to `<slug>::unknown` whenever `city` is falsy (`shared/venue-fingerprint.js:52`). For most of these alpogo events, city resolution genuinely fails upstream (the raw payload rarely carries a resolvable `localidad`, and the title-fallback regex requires the text after "en" to be a real city name — these titles say "en Liverpool", not a city). `decideVenueLink()` (`pipeline/lib/venue/venue-link-enrichment.js:36-45`) then does a **pure fingerprint-string → venue_id map lookup** with no secondary distance/city check — so every event with an unresolved city and the name "Liverpool Club" links to the exact same venue_id regardless of which `venues_cache` entry supplied its coordinates on that particular ingestion run.

**Root cause, in order of causal priority:**
1. **Primary defect**: a manual bulk-seed operation on 2026-05-24 incorrectly added `liverpool club::córdoba` to `venues_cache` (likely a data-entry error in a Córdoba-venues seed list — Liverpool Club does not belong there).
2. **Amplifying defect A**: `shouldUpgradeCoords()` has no distance/plausibility guard — it will accept any confidence-favorable coordinate jump, however large.
3. **Amplifying defect B**: `venueFingerprint()`'s `::unknown` city bucket, combined with `decideVenueLink()`'s pure map-lookup, means any two same-named venues with unresolved city context are mechanically indistinguishable and will merge into one identity — even without any merge operation ever being invoked.

### Hypothesis disposition (Phase 3 required list)

| # | Hypothesis | Verdict | Evidence |
|---|---|---|---|
| 1 | `::unknown` fingerprint removed city context and caused a collision | **Supported** | Direct mechanism confirmed above; `decideVenueLink` map lookup is city-blind when fp ends in `::unknown` |
| 2 | Alias "Liverpool Disco" broadened matching incorrectly | **Rejected** | Alias was added by the same manual edit that fixed coordinates (`manually_edited_fields` includes `aliases`); no matching code path consults `aliases` for linking |
| 3 | A merge combined a Córdoba and Buenos Aires venue | **Rejected** | Zero merge history anywhere (`merged_into=null`, 0 rows in `venue_merge_candidates`/logs mention Liverpool); only one venue record ever existed |
| 4 | A canonical rule forces both variants into one venue | **Rejected** | 0 of 251 canonical_rules rows mention Liverpool |
| 5 | Event matching uses name similarity without reliable location context | **Supported** | Confirmed — `decideVenueLink` has no location cross-check; this is the amplifying defect B above |
| 6 | Manual coordinate correction changed venue fields but not linked events | **Supported (partially, with nuance)** | The venue row was corrected; `events.lat/lng` (raw) for the 25 pre-existing events was never rewritten. A separate `effective_lat/effective_lng` overlay (see §6) DOES already reflect the fix for these events, but raw `lat/lng` remains wrong and several real code paths still read raw values (see §6) |
| 7 | Public map rendering derives marker coordinates from associated events instead of the venue record | **Supported (confirmed, code-level)** | `venue-map-projection.ts:290-291` — the clustered marker pool sources `lat/lng` from `event.lat/event.lng` of the venue's associated events, not `venue.lat/lng`, for the general (non-pinned) map view |
| 8 | Cache or precomputed aggregation retains the old Córdoba marker | **Partially supported** | Not a cache-staleness issue in the traditional TTL sense; rather two live code paths (dev proxy, spatial RPC/bbox filters) never apply the `effective_lat` correction at all — see §6 |
| 9 | Multiple providers use the same generic name without stable provider venue IDs | **Rejected** | Only one provider (alpogo) supplies this venue; alpogo does not expose a stable provider-venue-id field that's used in matching |
| 10 | A venue edit was later overwritten or only partially propagated | **Supported** | The edit was never overwritten, but it only propagated to the `venues` table and (via the `effective_lat` overlay) to `rowToEvent()`'s output — not to raw `events.lat/lng`, and not to two other read paths (§6) |

## 6. The contradictory UI, explained with concrete evidence

| UI element | Source | Current value |
|---|---|---|
| Venue title/city/lat/lng printed in Workbench | `venues` table, direct read via `/api/admin/venues/:id` → `edit_venue`-maintained row | Correct (Palermo, BA) — this is the manually-edited row |
| "Google Maps" link (per user's screenshot) | Built directly from the same `venues.lat/lng` | Correct — confirms Palermo, BA, consistent with the venue row |
| Workbench event list (up to 20 shown) | `src/api/handlers/venues.js` detail handler, `.select('id, title, venue_name, city, year, month, day, provider, venue_fingerprint')` | **No lat/lng selected at all** — Workbench cannot and does not render a map marker; the "mixed event list" the user saw is a title/date list only, and is genuinely mixed only in the sense that some of these 29 events carry stale coordinate metadata not shown in this view |
| Safari public map marker (clustered/filtered pool) | `venue-map-projection.ts:290-291`, sourced from `event.lat/event.lng` of whichever events are in the currently-loaded result set | **Depends entirely on which events are in that set and which code path fetched them** — see below |
| Safari public map marker (pinned/active-venue context) | `venue-map-projection.ts:337-338`, sourced directly from `venue.lat/venue.lng` via `/api/venue` | Correct (Palermo, BA) — same source as Workbench |

**The actual mechanism producing "Safari renders the marker inside Córdoba" is a genuine, currently-reproducible defect, but it is narrower than a full data corruption — it is a propagation gap:**

1. `events` has a column pair `effective_lat`/`effective_lng` (confirmed live: `-34.5877,-58.4287` for all 29 events, i.e. it already reflects the manual fix) alongside the still-uncorrected raw `lat`/`lng` (`-31.4201,-64.1841` for the 25 corrupted rows). **The trigger/mechanism that maintains this overlay column is not present in any tracked SQL migration in either repository** — it exists live but is undocumented/unversioned. This is itself a finding: the safety net protecting this exact bug class is invisible to code review.
2. `backend/queries.js`'s `rowToEvent()` does `lat: row.effective_lat ?? row.lat` — this is the correction, and it is what **production** `api/events.js`/`api/venue.js` (real Vercel functions, confirmed by direct import) actually serve.
3. **However, three real, currently-live paths do NOT apply this correction:**
   - **`vite.config.ts`'s local-dev proxy** (lines ~71-97, ~373-385) is a hand-written reimplementation of the events/venue-detail query logic used only when running `npm run dev`. It queries Supabase directly and maps `lat: r.lat` / `lat: row.lat` — **no `effective_lat` fallback at all**. **Reproduced live in this audit**: a direct curl against the local dev server for Liverpool Club events at wide radius returned raw, uncorrected Córdoba coordinates. This is a dev/production parity bug, independent of the underlying data issue, and would mislead any engineer debugging locally.
   - **`getEventsByLocation()`'s bounding-box filter** (`backend/queries.js:181-184`) filters `WHERE lat BETWEEN ... AND lng BETWEEN ...` on the **raw** `lat`/`lng` columns, not `effective_lat`/`effective_lng`. The final returned objects get corrected via `rowToEvent()`, but the *set of events considered "nearby"* is determined by raw (potentially wrong) coordinates — so an event could be wrongly excluded from a correct-city search, or wrongly included in a wrong-city search, even in production.
   - **`nearby_events()` SQL function** (`backend/schema.sql:75-103`) filters/orders by the `coords` PostGIS column, which `sync_event_coords()` maintains from raw `lat`/`lng` only (trigger fires `before insert or update of lat, lng` — never on `effective_lat`/`effective_lng`). Same class of gap as above.

**Conclusion: the venue record itself has been correctly fixed, and there is real overlay-column machinery that mostly compensates for the still-wrong per-event raw coordinates in production display — but this compensation is incomplete (spatial filtering) and entirely absent in local dev.** The user's screenshot showing a Córdoba marker is consistent with either (a) a local-dev observation, or (b) a genuine production edge case reached via the bbox/spatial-filter gap. This audit could not access a production URL to test the literal deployed behavior (no production domain found in `vercel.json`, and generating one is out of policy) — this is a documented limitation, not a resolved certainty about the exact runtime the user was looking at.

## 7. Correction strategy comparison

Because this is a single-venue data-correction problem, not a two-venue identity split, **Options A–C (reuse/restore/create a second venue) do not apply — there is no second real venue to reuse, restore, or create.** The only two live strategies are a variant of Option D and a data-hygiene action on the cache seed.

| Option | Applicability | Assessment |
|---|---|---|
| A — Reuse existing Córdoba venue | **Not applicable** | No real Córdoba "Liverpool Club" venue exists; `liverpool club::córdoba` cache entry is itself the corrupted artifact, not a legitimate venue |
| B — Restore historical pre-merge venue | **Not applicable** | No merge ever occurred; nothing to restore |
| C — Create new Córdoba venue | **Not applicable, would be actively wrong** | Would fabricate a venue that does not exist in reality, permanently misattributing 25 real Buenos Aires events |
| **D — Correct event links/fields only** (recommended, scoped correctly here as "correct the corrupted per-event coordinate fields", since venue_id linkage is already correct) | **Applicable and correct** | The 25 events are already linked to the right (only) venue; what's wrong is their own `lat`/`lng`/`raw_city`/`city_resolution_mode` fields, not their `venue_id` |

**Recommendation: a scoped Option D — bulk-correct the 25 events' stale `lat`/`lng` (and `city`/`geo_confidence`/`city_resolution_mode` where still null/wrong) to match the venue's corrected coordinates, plus two hardening fixes, plus one cache-hygiene deletion.** No venue split, merge, or new record is warranted. This is a lower-risk, more reversible operation than any split would be, and it directly targets the actual defect (stale event-level fields) rather than a nonexistent identity ambiguity.

Supporting hardening (not a "split," but required to prevent recurrence and close the propagation gap in §6):
- Delete (or correct) the erroneous `liverpool club::córdoba` `venues_cache` row — it has no legitimate use and remains a landmine for any future re-ingestion or cache rebuild.
- Add a distance/city-agreement guard to `shouldUpgradeCoords()` (mirrors the hardening already applied to `hierarchy-resolver.js` in the prior Editorial Integrity Loop for geo_entities — the same class of fix, never applied to venue coordinate arbitration).
- Fix `vite.config.ts`'s dev proxy to apply the same `effective_lat ?? lat` fallback as `rowToEvent()`, or better, have it delegate to the real `backend/queries.js` functions instead of reimplementing them, closing the dev/prod parity gap for good.
- Point `getEventsByLocation()`'s bbox filter and `nearby_events()`'s spatial predicate at `effective_lat/effective_lng`/a `coords`-equivalent built from the effective columns, so spatial inclusion itself (not just display) reflects manual corrections.

## 8. Dry-run split plan

Not applicable as a "split" — reframed as the exact dry-run correction plan for the single-venue scenario, following the same rigor the mission's Phase 6 template requires:

1. **Venue ID remaining canonical**: `5a24ee9c-3cf8-4b44-b843-1c1e5f7bb83c` (unchanged — no second venue is created).
2. **Events that stay linked to this venue**: all 29 (100%) — venue_id is already correct for every one.
3. **Events whose fields would be corrected**: the 25 events currently carrying `lat=-31.4201, lng=-64.1841, city=null`. Target values: `lat=-34.5877, lng=-58.4287` (or re-derive via the venue's corrected coordinates), `city="caba"`, `raw_city` left as `"Palermo"` (accurate — it is genuinely Palermo, Buenos Aires), `city_resolution_mode`/`city_resolution_source` set to reflect a corrective/manual pass rather than `auto_match`.
4. **Events remaining ambiguous**: none — all 29 are unambiguously the same real venue.
5. **Fingerprint changes**: none required for correctness (venue_id linkage is already right), but if city resolution is fixed going forward, future ingestion would naturally produce `liverpool-club::caba` instead of `liverpool-club::unknown` — the existing `::unknown` fingerprint on already-linked events could be left as historical record or updated to match; recommend leaving as-is to avoid an unnecessary write, since `venue_id` (not fingerprint) is authoritative for existing links.
6. **Aliases**: no change — `["Liverpool Disco"]` is presumably a legitimate alternate name for the same real venue (unverified but low-risk; not the subject of this bug).
7. **Correct city/region/coordinates/geo entity**: venue row is already correct; `geo_entity_id` remains `null` and is out of scope for this fix (a separate, pre-existing gap — every event and the venue itself lack geo_entity_id).
8. **Canonical rules to touch**: none exist for this venue — nothing to delete/disable/replace.
9. **Merge records to preserve**: none exist — not applicable.
10. **Cache invalidation**: delete the stale `venues_cache` row `liverpool club::córdoba`; the correct `liverpool club::caba` row should remain authoritative for any future re-geocoding of this venue name+city pair.
11. **Reprocessing**: none required at the pipeline level — this would be a direct, scoped `UPDATE events SET lat=..., lng=..., city=... WHERE id IN (<25 ids>)` (or equivalent RPC), not a pipeline re-run, to avoid any risk of the bad cache entry being consulted again mid-fix.
12. **Rollback procedure**: capture the 25 events' pre-correction `id, lat, lng, city, city_resolution_mode, city_resolution_source` in a `venue_mutations`-style log entry (or a plain rollback script with the exact old values, which this audit has already captured in §4) before writing; a rollback is a single reverse `UPDATE` restoring those exact captured values.
13. **Post-operation verification**: re-run the same read-only queries used in this audit (Phase 1/2 style) and confirm all 29 events show `lat=-34.5877, lng=-58.4287` (or equivalent), then re-test the map marker rendering (both dev, after the proxy fix, and production) and Workbench display.

This plan is **designed, not executed.** No write was made.

## 9. Rollback plan

Covered in §8 item 12. In addition: since this is a single-table, single-predicate `UPDATE` (or a small number of individually-targeted updates) rather than a multi-table transactional split, the natural implementation is either (a) one transaction wrapping all 25 row updates with the old values pre-captured for a reverse script, or (b) a dedicated `correct_venue_event_coords(p_venue_id, p_corrections jsonb, p_actor)` RPC modeled on the existing `edit_venue` pattern, which would naturally write to `venue_mutations` (or a new `event_mutations` table) for auditability — closing the exact audit-trail gap noted in §3 (no `editorial_actions` row exists for the original manual fix). Recommend the RPC approach for consistency with the existing audit-log conventions, but a manual one-off script is also low-risk given the small, fully-enumerated (25-row) blast radius.

## 10. Regression test plan (designed, not implemented)

1. A venue whose fingerprint resolves to `::unknown` for two events with the same name but genuinely different real-world cities must not silently link both to the same venue_id once city resolution succeeds for either — i.e., `decideVenueLink`/venue matching should require some positive signal (distance, city agreement, or operator confirmation) before treating two `::unknown`-fingerprint events as the same venue, not just name equality.
2. `shouldUpgradeCoords()` must reject (or flag for review, not silently apply) a coordinate "upgrade" whose distance from the existing venue coordinates exceeds a sane single-venue radius (e.g. the same class of guard as the geo_entities hierarchy-resolver hardening — a fixed km ceiling or same-city requirement), regardless of confidence delta.
3. Buenos Aires Liverpool Club events must return the corrected `lat/lng` from `getEventsByLocation`, `getEvents`, and `getNearbyEvents` (`nearby_events` RPC) — not just via `rowToEvent`'s display mapping, but via the spatial filter/order itself (proves the `effective_lat` propagation gap in §6 is closed).
4. The local dev proxy (`vite.config.ts`) must return identical event coordinates to production `api/events.js` for the same query parameters, for at least one event known to have a corrected `effective_lat`/`lat` divergence (regression test for the dev/prod parity gap found in this audit).
5. Total event count for venue `5a24ee9c-...` before and after any correction must remain 29 (no event created, deleted, or duplicated).
6. No event may end up with `venue_id = null` after correction (no orphaning).
7. The venue's map marker (pinned-context path) must render within a small tolerance (e.g. <5km) of the real Cabrera 4255 address, both in dev and production.
8. The venue's clustered/filter-derived map marker (event-sourced path) must also render within the same tolerance, for every one of the 29 events, both in dev and production.
9. Workbench's venue detail view must show `event_count === (number of events actually returned by the events sub-query)` — i.e. no drift between `venues.event_count` and the live count (already true today per this audit's direct count of 29 = 29; test should guard against future drift).
10. The Córdoba feed (any query scoped to Córdoba's radius/city) must not include any of the 29 Liverpool Club events, and the Buenos Aires feed must include all 29 — both directions, post-correction.
11. Re-running the alpogo ingestion pipeline after correction must not reintroduce the Córdoba coordinates — requires either deleting the bad `venues_cache` row (test: assert it's absent) or, better, requires test #2's distance guard to independently block re-corruption even if the bad cache entry somehow reappears (defense in depth).
12. A canonical rule created for an unrelated venue must not affect this venue's fingerprint/linking (sanity check that this bug class and rule-based resolution remain independent, consistent with the finding that zero rules were involved here).
13. If a rollback RPC/script is implemented per §9, it must restore the exact pre-correction `lat/lng/city/city_resolution_mode/city_resolution_source` values captured in §4/§8 for all 25 events, verified byte-for-byte.
14. Workbench-reported counts (venue detail event list, event_count field) and public API counts (`/api/events` for this venue_id, or event count via `/api/venue`) must reconcile after correction — no drift introduced by the fix itself.

## 11. Assessment of a reusable Workbench "Split Venue" feature

**Not warranted by this incident.** This investigation found zero evidence of a genuine two-physical-venues-under-one-identity scenario — the screenshots and user report describe symptoms (mixed event list, marker in wrong city) that are fully explained by a single-venue coordinate-corruption-plus-incomplete-propagation bug, not an identity conflation between two real venues. A "Split Venue" workflow would be the wrong tool for this specific incident: applying it here would incorrectly fabricate a second, nonexistent Córdoba venue and misattribute real Buenos Aires events to it.

That said, the investigation's own hypothesis-testing process (Phase 3, hypotheses 1/5/7/8/10) demonstrates that **this failure class is architecturally possible** — the `::unknown` fingerprint bucket combined with unguarded coordinate/city upgrade logic could, in a different case, genuinely merge two real distinct venues that happen to share a name (e.g., two countries' "Liverpool Club"s, if both existed and both had unresolved city context). If a future incident is found where two real, distinct physical venues are genuinely sharing one venue_id (unlike this one), a Split Venue workflow would be justified. This audit recommends deferring that build until such a genuine case is confirmed, and instead prioritizing the narrower hardening in §7 (distance guard on `shouldUpgradeCoords`, cache hygiene, dev/prod parity fix) which directly prevents recurrence of *this* incident's actual mechanism.

If/when a genuine two-venue case is found, the minimum contract from the mission template (entry point, 8-step operator flow, and the 6 named safeguards — no event disappears, no event stays linked to a merged loser, duplicate fingerprints blocked, re-merge-causing rules surfaced, counts reconcile, rollback restores exact prior assignments, full editorial log written) remains a reasonable starting scope, and should reuse the existing `merge_venue_pair`/`rollback_venue_merge` RPC pair's transactional and audit-logging conventions (both already implement exactly these safeguards for the merge direction; a split would need the mirror-image logic).

## 12. Remaining ambiguities

- The exact trigger/mechanism maintaining `events.effective_lat`/`effective_lng` was not found in any tracked SQL migration in either repository. It clearly exists and is populated correctly and consistently with the venue's manual edit, but its precise definition, and therefore its exact correctness guarantees and edge cases, could not be directly inspected (`information_schema.triggers` is not exposed via the Supabase REST client used for this fail-closed, read-only audit). Recommend a follow-up with direct `psql`/dashboard SQL access to document this mechanism properly — it is currently invisible infrastructure protecting against exactly this bug class.
- Whether the user's screenshot reflects local dev (confirmed reproducible) or a genuine production edge case (plausible via the bbox/`nearby_events` spatial-filter gap, but not directly reproduced against a production URL, since none is available to this investigation) could not be definitively distinguished.
- No production domain is available or was guessed for this audit (per standing instruction never to generate/guess URLs); confirming live production behavior would require the user to supply the deployed URL or reproduce directly.
- The "Liverpool Disco" alias's provenance (who/what added it, whether it's a genuinely correct alternate name) was not traced — it is unlikely to be related to this bug (aliases are not consulted by any matching/linking code path found) but wasn't independently verified as accurate.

## 13. Explicit confirmations

- No production data was mutated (all reads used the fail-closed adapter; zero write attempts recorded).
- No venue was created, split, merged, or relinked.
- No canonical rule was activated, created, or deleted.
- No cache was invalidated (the local dev server used for reproduction was read-only against a live but unmodified dataset, and was stopped after use).
- No code was changed in either repository.
- No commit was created, no merge performed, no push, no deploy.
- The only new file in either repository is this report; the only other filesystem change (a temporary Phase 1 diagnostic script) was deleted before finishing, confirmed via `git status`.

---

## Final summary

- **Starting HEAD**: safari-venue-genres `7f1c46a` (feat/editorial-integrity-loop) · safari-workbench `66aa595` (master)
- **Ending HEAD**: unchanged in both repos
- **Files created**: this report only (`safari-workbench/reports/liverpool-venue-identity-split-audit-2026-07-22.md`)
- **Files modified**: none
- **Number of Liverpool venue candidates found**: 1 (not 2 — this is the central finding that overturns the mission's working hypothesis)
- **Events classified**: 29 / 29 DEFINITELY_BUENOS_AIRES (0 Córdoba, 0 ambiguous); of these, 25 currently carry corrupted raw coordinates, 4 are already correct
- **Recommended venue allocation**: no allocation/split — all 29 events stay on the single existing venue `5a24ee9c-3cf8-4b44-b843-1c1e5f7bb83c`; only the 25 events' own stale `lat/lng/city` fields need correction
- **Is a production split safe/warranted to execute?** No — a split would be actively incorrect. A scoped event-field correction (Option D variant, §7-§9) is the right and safe fix, not yet executed.
- **Is operator review still required?** Yes, before any write: confirm the 25-event correction list (§4/§8) and the cache-row deletion (§7) with an operator, since this audit — though thorough — is still a single automated pass and the mission's own out-of-scope rules require human sign-off before any mutation.
- **Recommended next implementation loop**: (1) execute the scoped 25-event coordinate correction + `venues_cache` bad-row deletion under operator review, with the rollback capture from §8/§9 in place first; (2) add the `shouldUpgradeCoords` distance guard; (3) fix the `vite.config.ts` dev proxy to use `effective_lat`/`effective_lng` (or delegate to `backend/queries.js` directly); (4) point `getEventsByLocation`/`nearby_events` spatial filtering at the effective columns; (5) document the `effective_lat`/`effective_lng` trigger mechanism, which currently exists only as undocumented live infrastructure.
