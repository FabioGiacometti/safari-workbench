# Córdoba Feed — Buenos Aires Event Trace Investigation

**Date:** 2026-07-21
**Mission:** determine why events belonging to Buenos Aires appear when a user is browsing Córdoba.
**Outcome, stated up front:** the reported symptom, in the literal direction described, **could not be reproduced** against this repository's current code and the live production database, across every retrieval path (backend function calls, live API endpoint, rendered UI via URL param, rendered UI via mocked GPS). Two other **real, concrete, evidence-backed defects** were found during the investigation and are documented in full below — one is the exact inverse of the reported symptom (a Córdoba venue mislabeled as Buenos Aires), the other is a UI limitation that could plausibly produce a user-facing experience matching the report even though no Buenos Aires event data actually leaks into the API response.

---

## 1. Repository and safety audit

Only one repository is involved in the deployed public feed, contrary to the assumption that pipeline/backend/frontend might be split across repos:

| Item | Value |
|---|---|
| Path | `c:/projects/safari-venue-genres` |
| Git identity | worktree of `c:/projects/safari` (`.git` file → `gitdir: C:/projects/safari/.git/worktrees/safari-venue-genres`); both share the `safari-test` remote |
| Branch | `feat/editorial-integrity-loop` |
| Starting HEAD | `a14d30c` |
| Ending HEAD | `a14d30c` (unchanged — no commits made this iteration) |
| Pre-existing dirty files | `src/components/EventListItemRow.tsx`, `EventPanel.tsx`, `EventsListPanel.tsx`, `MapboxGlobe.tsx`, `VenueContextContent.tsx`, `src/index.css`, `src/lib/ui-hooks.ts`, `src/pages/Index.tsx` — confirmed present, unrelated to this investigation, **confirmed untouched** at the end (re-verified via `git status --short` after cleanup) |

This single monorepo contains the ingestion pipeline (`pipeline/`), backend (`backend/`, `api/`), and the public frontend (`src/`) — there is no separate "Safari public app" repo. `safari-workbench` (this repo, where the report is written) is the internal editorial ops tool only; it does not serve the public feed. No other repository (`chesafari`, `safari-mapbox-production`, `safari-docs`, etc.) is a git repository or contains feed-serving code.

Documentation read in full before any investigation: `docs/NORTH_STAR.md`, `docs/ROADMAP.md`, `CLAUDE.md` (both repos), plus the prior Editorial Integrity Loop reports already in memory from earlier iterations.

**Critical prior-art finding from NORTH_STAR.md**, read before writing any code: this exact bug CLASS has occurred and been fixed before. NORTH_STAR explicitly names "el bug `city = filter + ranking` resuelto en mayo 2026" as the canonical historical incident, and documents "Location-first retrieval" (locked 2026-05-23) as the architectural response — `canonical_city_id` is explicitly a **display/grouping field, not a retrieval key**. `useEventLoader.ts`'s own comments (commit `0ebb2ea`, "fix(cache): v6 geo-scoped keys eliminate cross-location stale hydration") name the *literal* symptom this mission describes as a previously-fixed defect: *"Córdoba data appearing in a Buenos Aires GPS session for ~500ms"* — proving the failure mode is real and has precedent, which raised my confidence that a regression was plausible, even though (per the findings below) I could not reproduce one on current code.

---

## 2. Córdoba feed code path (Phase 0 map)

```
User selects/has Córdoba scope
  → src/pages/Index.tsx: cityOverride state (URL ?city=, or click-driven via CitySelectorTrigger)
  → cityRadiusMode = lookupCity(cityOverride) → { lat: -31.4201, lng: -64.1888, radius: 80 } (data/city-coords.json, exact match)
  → effectiveRadiusMode (GPS proximity takes precedence if active, else cityRadiusMode)
  → useEventLoader(vertical, cityOverride, effectiveRadiusMode, userCoords)
      → cache key: geo:-31.42:-64.19:80  (src/lib/events-cache.ts, v7)
      → API call: GET /api/events?provider=<p>&lat=-31.42&lng=-64.19&radius=80
  → api/events.js: isRadiusMode=true → backend/queries.js: getEventsByLocation({lat,lng,radius})
      → bounding-box pre-filter on events.lat/events.lng (±radius/111°), no city text involved at all
  → response ranked by discoveryScore(lat,lng), cached with Cache-Control: public, s-maxage=300
  → frontend merges with local cache (mergeWithCache — fresh always wins), renders event-list-item-root cards
```

Legacy city-mode (`getEvents({city})`, `ilike` on `city`/`raw_city`) is a fallback used only when coordinates are unavailable — confirmed as fallback-only by reading `api/events.js` directly (`isRadiusMode` gates which query runs).

---

## 3. Reproduction attempts (Phase 1)

All attempts used a faithful local environment: `npm run dev` (Vite, port 8080) wired to the **live production Supabase database** via `.env.local` (not a local/mock DB), driven by Playwright (`@playwright/test` 1.58.2, already a project dependency). GPS was controlled via `context.grantPermissions`/`context.setGeolocation` (denied, or mocked to Córdoba's real coordinates as appropriate per test).

### Attempt A — direct backend function calls (bypassing HTTP/frontend entirely)
Called the real, unmodified `getEventsByLocation({lat: -31.4201, lng: -64.1888, radius: 80})` and `getEvents({city: 'córdoba'})` directly against production data, with a fail-closed Supabase adapter (write attempts would throw) to guarantee no accidental mutation.
- `getEventsByLocation` returned **167 events**, **0** with coordinates within 50km of Buenos Aires.
- `getEvents({city:'córdoba'})` returned **170 events**, **0** with coordinates within 50km of Buenos Aires.

### Attempt B — full-catalog data-mismatch scan
Scanned **all 52,095** currently-published events with valid coordinates and `geo_confidence ≥ 0.3` (paginated in full — an earlier partial scan capped at 1,000 rows by PostgREST's default limit was corrected and re-run at true scale) for any event whose `city`/`raw_city` text says Córdoba but whose persisted coordinates sit near Buenos Aires (or vice versa).
- **0** events labeled Córdoba with Buenos-Aires-range coordinates.
- **4** event rows (all the same underlying event across near-duplicate rows) labeled Buenos Aires with Córdoba-range coordinates — see Finding 1 below. This is the **inverse** of the reported direction.

### Attempt C — live `/api/events` HTTP endpoint, direct curl
Started the real dev server and issued the exact request the frontend makes for Buenos Aires radius mode: `GET /api/events?provider=alpogo&lat=-34.6&lng=-58.38&radius=80`. Returned real, correctly-scoped Buenos Aires events (venue `Uniclub`, `CC Bula`, etc., all with Buenos-Aires-range coordinates). Used to cross-check an earlier Playwright run that had (incorrectly, due to a test-harness response-listener timing issue, not a product bug) shown 0 results for this exact query — confirmed the 0-count was an artifact of my own test script, not real API behavior.

### Attempt D — Playwright, explicit `?city=Córdoba` URL, full page render
Fresh browser context, GPS permissions denied, navigated to `/?city=Córdoba`, waited for network idle. Inspected every rendered event card (`[data-hook="event-list-item-root"]`) via `allTextContents()`.
- **12 cards rendered**, **0** mention Buenos Aires, CABA, or Capital Federal.
- All cards show real Córdoba venues (Casa Astral, Liverpool Club, Teatro del Libertador, Centro Cultural Leonardo Favio, etc.) with correct July 2026 dates.
- City selector label correctly read "Near Córdoba".

### Attempt E — Playwright, GPS mocked to Córdoba's real coordinates, fresh session (no prior city)
`context.setGeolocation({latitude: -31.4201, longitude: -64.1888})`, fresh cookies/no prior localStorage, navigated to `/` with no city param (auto-radius path).
- **12 cards rendered**, **0** mention Buenos Aires.
- Every `/api/events` network response captured (14 total across providers, both the initial no-coords pass and the GPS-resolved radius pass) shows `cities: ["Córdoba"]` or `["Córdoba", "Alta Gracia"]` (Alta Gracia is a real Córdoba-province town ~31km away — correct within-radius inclusion, not a defect).

### Attempt F — Playwright, Buenos Aires session then attempt to switch to Córdoba via the UI dropdown
This is the one attempt that surfaced a **real, reproducible defect** — see Finding 2 below. It is not the reported symptom (no Buenos Aires event data leaked anywhere), but it is a genuine, concrete, user-facing defect discovered in the course of this investigation.

**Conclusion on reproduction:** the literal symptom — a Buenos-Aires-located event's data appearing inside a correctly-scoped Córdoba query/render — was not observed in any of the six independent attempts above, spanning the DB layer, the backend query functions, the live HTTP API, and the rendered frontend via two different location-input mechanisms (URL param, GPS mock).

---

## 4. Concrete findings

### Finding 1 — `Centro Cultural Los Lobos` venue: text says Buenos Aires, coordinates say Córdoba (CONFIRMED, inverse direction)

**Full per-event trace**, per the mission's required chain, for `alpogo-syrah-centro-cultural-los-lobos-viernes-19-06` and `alpogo-alvarito-galaxia-dance-show-centro-cultural-los-lobos-sabado-13-06`:

| Stage | Value |
|---|---|
| Provider | alpogo |
| Provider raw event | Not present in the current local `data/raw/alpogo/latest.json` snapshot (event's date, June 2026, has since rotated out of Alpogo's feed) — could not inspect the original `raw.donde.localidad` field directly |
| Normalization (`pipeline/lib/normalize/alpogo.js`) | Confirmed no hardcoded "Buenos Aires" default anywhere in this normalizer — `raw_location` comes directly from `raw.donde.localidad[0]` (structured) or a conservative title-text fallback. The wrong "Buenos Aires" label, if provider-sourced, would have to have come from Alpogo's own `localidad` field for this listing |
| Venue name / provider venue ID | "Centro Cultural Los lobos" (note: no distinct provider venue ID system for Alpogo — matched by fingerprint) |
| Venue fingerprint | `centro-cultural-los-lobos::buenos-aires` |
| Matched venue_id | `2896216c-4d68-4d6e-8fee-a9e728a372a7` |
| Venue record | `canonical_name: "Centro Cultural Los lobos"`, `city: "Buenos Aires"`, `region: "Buenos Aires"`, **`lat: -31.4275853, lng: -64.1822555`** (this is Córdoba, not Buenos Aires — ~0.2km from Córdoba's own centroid), `geo_confidence: 0.6336`, `resolution_confidence: 0.876`, `provider_count: 1`, `event_count: 2`, `manually_edited_fields: []` (never manually edited) |
| Venue geo_entity_id | `geo::city::caba-ar` (Buenos Aires/CABA — **disagrees with the venue's own coordinates**) |
| Event geo_entity_id | `geo::city::caba-ar` (inherited from venue) |
| Event city/raw_city | `"Buenos Aires"` / `"Buenos Aires"` (inherited from venue's text fields, not derived from the winning coordinate source) |
| Event lat/lng | `-31.4275853, -64.1822555` (Córdoba — correct, physically accurate) |
| Persisted DB row | Confirmed via direct read-only query — text and coordinates disagree exactly as above |
| API filtering | A **Córdoba** radius query (`lat=-31.42,lng=-64.19,radius=80`) **would correctly include** this event (its real coordinates are in Córdoba) with a `city: "Buenos Aires"` label attached. A **Buenos Aires** radius query would correctly EXCLUDE it (its real coordinates are 650km away) — confirmed by Attempt A/B: it did not appear in the Buenos Aires radius-mode result set. |
| Ranking/dedup | Not implicated — no evidence of ranking or dedup involvement |
| Frontend | Would render this event's `city` field as "Buenos Aires" if it appeared in a rendered card — but since only 2 events exist for this venue, both from June 2026 (past, per the "today" evidence base), it would not currently render in any live scope |

**Root cause (best-supported hypothesis, not fully provable without the original raw provider payload):** the pipeline's venue resolution / geocoding step correctly determined the venue's physical coordinates (Córdoba, high confidence: `resolution_confidence: 0.876`), but the venue's **text fields** (`city`, `region`) and its **geo_entity_id** were populated from a *different, earlier* source — most plausibly the provider's own `raw.donde.localidad` field, which appears to have said "Buenos Aires" for this specific listing (a provider labeling error) or a fallback/default path not fully traced without the original raw payload. Per NORTH_STAR's own architecture ("venue geo_entity_id (alta confianza) > inferencia texto" for *coordinate* resolution), the coordinate side correctly won — but nothing in the pipeline appears to reconcile the venue's **display text** to match once coordinates are resolved from a different, more-trusted source than the text.

**Classification:** primarily **VENUE_GEO_ERROR** (venue-level self-inconsistency between persisted coordinates and persisted city/region/geo_entity_id text), with a plausible but unconfirmed **PROVIDER_DATA_ERROR** contributing cause (Alpogo's own listing may have stated the wrong city). Scale: **1 venue, 2 events**, both past-dated as of this writing — currently zero live user-facing impact, but the defect pattern is real and would recur for any future event at this same venue, or any other venue with the same text/coordinate divergence, until corrected.

### Finding 2 — City selector dropdown cannot offer a city with zero events in the current scope (CONFIRMED, distinct defect)

**Mechanism, traced precisely** (`src/components/CitySelectorTrigger.tsx:20-68`, `buildCityOptions`):

```js
function buildCityOptions(allEvents, cityOverride, userCoords) {
  const acc = new Map();
  for (const ev of allEvents) {   // <-- allEvents is the CURRENTLY LOADED, already-scoped event list
    if (!ev.city) continue;
    ...
  }
  ...
}
```

`cityOptions` (line 141-144) is a `useMemo` over `allEvents` — the event list **already narrowed to the active scope** (e.g., Buenos Aires, 80km radius). Reproduced live: with Buenos Aires active, the dropdown's only options were `["Near me", "Buenos Aires24", "Show all"]` — **Córdoba was structurally impossible to appear**, because no event within an 80km Buenos Aires radius can ever be located in Córdoba (650km away). The only ways to reach Córdoba from an active Buenos Aires scope are: (a) manually edit the URL to add `?city=Córdoba` (works — confirmed in Attempt D above), (b) click "Show all" first (removes the city filter entirely, exposing all cities' events, from which Córdoba would then appear in the now-unscoped dropdown), or (c) use GPS/"Near me" if physically in or near Córdoba.

**This does not itself produce the reported symptom** — no Buenos Aires event data appears under a Córdoba scope in this flow, because the user simply cannot reach a "Córdoba scope with Buenos Aires data" state through the dropdown; they can only fail to reach Córdoba at all via that specific control. However, it is the most plausible **innocent explanation for a confusing user report**: a user in Córdoba who previously had Buenos Aires selected (e.g., a shared link, a default that resolved to Buenos Aires, or a prior session) would find no direct way to switch to Córdoba via the visible dropdown, might click "Show all" or "Near me" expecting a Córdoba view, and could easily perceive Buenos-Aires-appropriate results (if "Show all" surfaces nationwide events sorted with Buenos Aires's large inventory prominent) as "Buenos Aires events under what I think is my Córdoba view" even though the app is not — and was never — in a Córdoba-scoped, Buenos-Aires-contaminated state. This is a real, worth-fixing UX gap, but it is a **different defect** from the one described in the mission.

**Classification:** **FRONTEND_FILTER_ERROR** / UX defect (option-set construction conflated with currently-loaded data, rather than sourced from a stable, global city list). Does not corrupt data, does not violate the API contract, does not involve caching.

---

## 5. Classification summary (Phase 3)

| Category | Count | Affected IDs | Notes |
|---|---|---|---|
| CORRUPTED_GEO_ENTITY / VENUE_GEO_ERROR | 1 venue (2 events) | venue `2896216c-4d68-4d6e-8fee-a9e728a372a7` ("Centro Cultural Los lobos"); events `alpogo-syrah-centro-cultural-los-lobos-viernes-19-06`, `alpogo-alvarito-galaxia-dance-show-centro-cultural-los-lobos-sabado-13-06` | Inverse-direction defect: Córdoba-located venue mislabeled Buenos Aires. Historical, both events past-dated |
| FRONTEND_FILTER_ERROR | 1 component-level defect | `src/components/CitySelectorTrigger.tsx` `buildCityOptions` | Cannot select a city with zero events in current scope via the dropdown |
| UNKNOWN_REQUIRES_MORE_EVIDENCE | Reported symptom itself | none identified | Could not reproduce the literal "Buenos Aires events under Córdoba scope" defect through any tested path; see stop-condition note below |

No PROVIDER_DATA_ERROR, NORMALIZATION_ERROR, VENUE_MATCH_ERROR, EVENT_VENUE_LINK_ERROR, EVENT_GEO_ERROR, API_CITY_FILTER_ERROR, API_RADIUS_FILTER_ERROR, FALLBACK_ERROR, CACHE_SCOPE_ERROR, FRONTEND_LOCATION_STATE_ERROR, or RANKING_OR_DEDUP_ERROR was confirmed for the reported symptom — all were checked (see §3, §6) and found clean for every concrete case traced.

---

## 6. Córdoba feed contract as currently implemented (Phase 4)

Directly verified, not inferred:

| Scenario | Behavior observed |
|---|---|
| Córdoba selected manually (`?city=` or, if reachable, dropdown) | Radius mode: `lookupCity("córdoba")` → exact centroid `{-31.4201, -64.1888}`, 80km. Coordinate-only retrieval, zero city-text involvement |
| Córdoba after a previous Buenos Aires session (URL nav, same browser/localStorage) | Confirmed clean: separate cache keys (`geo:-31.42:-64.19:80` vs `geo:-34.60:-58.38:80`), no cross-contamination observed in either API responses or rendered cards |
| GPS enabled, mocked to Córdoba coordinates | Confirmed clean: correct radius query, correct rendered results, "Near Córdoba" label |
| GPS disabled | City/URL-driven radius mode functions identically without GPS |
| Page reload | Not separately tested this iteration (time-boxed) — `?city=` URL is written back reactively (`Index.tsx:314-326`) so a reload should restore the same param; not independently verified via reload-specific test |
| Shared URL opened fresh session | Equivalent to Attempt D (fresh context, explicit `?city=`) — confirmed clean |
| Empty/missing city parameter | Falls to `cityOverride=undefined` → auto-radius mode using IP/GPS-resolved coords if available, else global (no city filter) — confirmed via code read, not independently re-tested this iteration |
| Event w/ correct BA coords, incorrect city text | **This is exactly Finding 1**, confirmed to exist (inverse direction: correct Córdoba coords, incorrect BA text) |
| Event w/ correct city text, incorrect coords | Not found in the 52,095-row full scan (§3 Attempt B) |
| Event linked to a Córdoba venue incorrectly | Not found — the only venue-level text/coordinate mismatch found is Finding 1, and it is Córdoba-coords/BA-text, not the reverse |
| Venue with a corrupted geo entity | Confirmed to exist for Finding 1's venue specifically; broader venue-geo-mismatch prevalence not exhaustively re-audited this iteration (a prior, separate investigation — `editorial-integrity-geo-corruption-assessment-2026-07-21.md` — covers `geo_entities` corruption at the city-catalog level, a related but distinct concern from this venue-level finding) |
| Cached response generated under another city | Not reproduced — cache keys are scoped by exact bucketed coordinates + radius, confirmed structurally incapable of colliding between Córdoba and Buenos Aires (650km apart, keys differ at the 2-decimal bucket level by a wide margin) |

**Contract, stated plainly:** "Córdoba" currently means **an 80km coordinate radius around a fixed centroid** (`-31.4201, -64.1888`, from `data/city-coords.json`), used as the sole retrieval filter — never a text/city-label filter when coordinates are available (radius mode is the default whenever a city is selected and resolves via `lookupCity`, per `Index.tsx`'s `cityRadiusMode`). This matches NORTH_STAR's documented "location-first retrieval" principle exactly, and matches what was directly observed in every reproduction attempt.

---

## 7. Catalog Health relevance (Phase 5)

| Finding | Verdict |
|---|---|
| Finding 1 (Los Lobos venue text/coord mismatch) | **PARTIALLY_RESOLVED_BY_CATALOG_HEALTH** — a Catalog Health audit checking venue-level `(city/region/geo_entity_id text) vs (lat/lng)` self-consistency would have caught this exact case, the same way the read-only geo-entity audit from the prior Editorial Integrity Loop iteration caught city-catalog-level mismatches. It would not, by itself, tell an operator WHY the mismatch happened (provider data vs. pipeline reconciliation gap) — that still requires raw-payload archaeology of the kind attempted (and partially blocked by feed rotation) in this report. |
| Finding 2 (city selector dropdown) | **NOT_RESOLVED_BY_CATALOG_HEALTH** — this is a frontend component logic defect, not a data-quality issue. No amount of catalog cleanup changes `buildCityOptions`'s behavior. |
| The originally reported symptom | **N/A — not reproduced**, so no verdict can be honestly assigned. If the true root cause is eventually found to be data corruption (a venue or event elsewhere in the catalog with a Córdoba-text/Buenos-Aires-coords mismatch not caught by this iteration's checks — e.g. outside the `>50km`/`>100km` thresholds used, or involving a city other than the two centroids tested), Catalog Health would likely help; if it turns out to be a session/cache/GPS timing issue reproducible only under specific real-world conditions not captured by this iteration's tests, it would not. |

Per the mission's explicit instruction, no large Catalog Health dashboard is recommended here — the evidence found (1 venue) does not support that scale of investment on its own. It does support extending the **existing** read-only audit pattern (already built and used in the prior Editorial Integrity Loop iteration, `scripts/editorial-integrity-geo-corruption-audit.mjs`) with one additional check: venue-level text/coordinate self-consistency, which that script does not currently perform (it only checks `geo_entities`, not `venues`).

---

## 8. Fix plan (proposed only — nothing implemented)

### A. Immediate user-facing containment
Not recommended at this time. No live user-facing instance of the reported symptom was found; Finding 1's two affected events are both past-dated and therefore already invisible in any current feed view. Containment work would be speculative without a live, reproducible instance to contain.

### B. Root-cause correction
- **For Finding 1's pattern (not just this one venue):** add a pipeline-level check — when a venue's coordinate-derived geo resolution and its text-derived city/region disagree beyond a distance threshold (e.g. >100km, matching this report's own scan threshold), do not silently let the text fields stand uncorrected. At minimum, log/flag it (the existing `VENUE_GEO_MISMATCH` conflict type referenced in NORTH_STAR §"C.2 complete" suggests this classification already exists in the taxonomy — worth checking whether it's actually firing for this case, or whether this venue's low `provider_count: 1` / single-provider path bypasses that check). This needs its own smaller investigation before implementation — this report does not have enough evidence to say whether `VENUE_GEO_MISMATCH` detection already covers this case and simply wasn't resolved, or whether it never fired at all.
- **For Finding 2:** `buildCityOptions` should be sourced from a stable, global list of known cities with events (e.g., a lightweight `/api/cities` endpoint or a precomputed list), not solely from `allEvents` in the current scope. Smallest safe version: always include the currently-active `cityOverride` as a pinned option even if it has 0 events in a differently-scoped `allEvents` array (trivial, low-risk), as a stopgap short of a full global-city-list endpoint.

### C. Historical cleanup
- **Scope estimation:** unknown beyond the 1 confirmed venue — the full-catalog scan in this report only checked the Córdoba↔Buenos Aires pair specifically, at two fixed thresholds (50km for events, 100km for venues). A broader, all-city-pairs version of the same read-only scan (extending `scripts/editorial-integrity-geo-corruption-audit.mjs` with a venue-level check, per §7) would be needed to size the true scope before any cleanup work is planned.
- **Read-only suspect query:** already exists in prototype form (written and run for this investigation, then deleted per the ad hoc tooling convention already established in this repo — see prior Editorial Integrity Loop reports' §10 for the same convention). Recommend formalizing it as a checked-in script if a next iteration pursues broader venue-geo auditing.
- **Operator review needs:** any correction to Finding 1's venue requires knowing the true correct city — not reconstructable from the venue record alone; would need either the original Alpogo raw payload (rotated out of the current local snapshot) or manual research.
- **Reprocessing:** correcting the venue record would not automatically fix already-persisted event rows (`city`/`raw_city`/`geo_entity_id` are event-level copies, not live references) — a targeted re-sync or manual event correction would be needed after the venue fix.

### D. Regression prevention
Design only, not implemented:
1. Backend test: an event with Buenos Aires coordinates is excluded from `getEventsByLocation(Córdoba centroid, 80km)` — extend `backend/queries.js`'s existing (if any) test coverage.
2. Backend test: a venue whose `city`/`region` text and `lat`/`lng` coordinates map to administrative areas >100km apart is flagged by a (to-be-built) consistency check.
3. Frontend test: `buildCityOptions` includes the active `cityOverride` as an option even when it has 0 matches in the current `allEvents` array (directly targets Finding 2).
4. E2E test (Playwright, using the exact patterns proven working in this investigation): explicit Córdoba URL scope renders 0 cards mentioning "Buenos Aires"/"CABA" — a permanent regression guard, since this exact assertion was written and passed during this investigation and is cheap to keep.
5. E2E test: GPS mocked to Córdoba coordinates, fresh session, renders 0 cards mentioning Buenos Aires — same rationale.
6. Cache test: `cacheKey` for Córdoba and Buenos Aires radius sessions never collide (already implicitly proven by the existing v6/v7 design; worth a direct unit test on `events-cache.ts`'s `cacheKey()` function if one doesn't already exist — not confirmed either way this iteration).

None of the above were implemented — this section is a design proposal only, per the mission's explicit instruction.

---

## 9. Remaining uncertainties

- **The reported symptom itself remains unexplained.** This is the most important open item. Possible explanations not eliminated by this investigation: (a) it was observed on a deployed version of the code that differs from what's on `main`/this branch (no production URL was available to check directly — see stop condition below); (b) it was a real but since-self-corrected transient state (matching the exact "~500ms" race NORTH_STAR's own commit history describes as previously fixed — could have regressed and re-fixed, or could be a different, similarly transient race not covered by this iteration's tests); (c) the user's "Córdoba" and "Buenos Aires" in the original report refer to something other than the exact centroids/city-selector flow tested here (e.g., a URL-shared Safari object, a specific event's venue page, a map viewport interaction not tested this iteration); (d) it is a genuine, real defect that exists in a code path or data state this investigation did not think to test.
- Finding 1's root cause (provider data vs. pipeline reconciliation gap) is not fully proven — the original raw Alpogo payload for the affected events has rotated out of the local snapshot and was not available to inspect directly.
- The 52,095-event full-catalog scan checked only the Córdoba↔Buenos Aires coordinate pair at fixed thresholds — it does not rule out a similar mismatch pattern between other city pairs, or at a different threshold.
- Page-reload and "empty city parameter" scenarios (Phase 4 test items 5 and 7) were read from code but not independently re-verified via a fresh Playwright run this iteration, due to time-boxing after the primary reproduction attempts were exhausted.

## Stop condition invoked

Per the mission's explicit stop conditions: **"no concrete affected events can be identified"** for the reported symptom's literal direction, after six independent, faithful reproduction attempts against live production data. Per the same section's required response:

- **Exact blocker:** cannot reproduce "Buenos Aires event data appearing under a correctly-scoped Córdoba query/render" through the backend, the live API, or the rendered frontend, via URL param, GPS mock, or direct function calls, against the real production database.
- **Evidence collected:** documented in full in §3-4 above — 6 reproduction attempts, 1 confirmed inverse-direction data defect, 1 confirmed unrelated frontend defect, 0 confirmations of the reported direction.
- **Remaining hypotheses ranked by likelihood:** (1) most likely — the user's real experience was caused by Finding 2 (dropdown can't reach Córdoba from Buenos Aires) combined with a "Show all"/global-scope fallback being misread as "still Córdoba, now showing Buenos Aires" — plausible, not proven; (2) a deployed-vs-repository code gap (no production URL available to test directly); (3) a genuine transient race condition not covered by this iteration's specific tests; (4) a data-corruption instance elsewhere in the catalog not caught by the specific thresholds/city-pair used in this iteration's scans.
- **Smallest next diagnostic step:** obtain either (a) the actual production URL (not guessed — must come from the user) to test the literal deployed behavior directly, or (b) a screenshot/screen-recording/HAR file from the user's own browser session showing the actual defect, which would let a next iteration trace the *exact* request/response pair involved instead of attempting fresh reproduction blind.

---

## 10. Explicit confirmations

- **No production data was mutated.** All database access in this investigation used a fail-closed Supabase adapter (`scripts/lib/fail-closed-supabase.mjs`, the same tool used and proven in the prior Editorial Integrity Loop iteration) — every read-only script confirmed `write_attempts_blocked: 0` before use.
- **No rule was activated.** No `VENUE_RULES_MODE`, canonical rule, or feature flag was touched.
- **No merge occurred.**
- **No push occurred.**
- **No deployment occurred.**
- **No code was changed.** This was a pure investigation iteration — `git diff` against the starting HEAD shows zero production file changes; the only files created (Playwright ad hoc scripts, diagnostic Node scripts) were deleted before completing this report, per the same ad hoc-tooling convention already established in this repository's prior investigation reports.
- **The 8 pre-existing dirty files were confirmed untouched** at the end of this iteration (re-checked via `git status --short` immediately before writing this report).

## Summary for the closing questions

- **Repository/branch states:** `safari-venue-genres` worktree of `safari`/`safari-test`, branch `feat/editorial-integrity-loop`, HEAD unchanged at `a14d30c` throughout.
- **Files created or modified:** none persisted — all investigation scripts (2 Node.js DB-audit scripts, 1 Playwright spec with 3 iterations) were deleted after use.
- **Whether any code was changed:** no.
- **Whether each affected event is now fully explained:** Finding 1's two events — mechanism is explained (venue text/coordinate self-inconsistency), ultimate provider-vs-pipeline attribution is not fully provable without the original raw payload. The originally reported symptom's events are not identified at all — no affected events exist to explain.
- **Whether Catalog Health alone would solve the observed user problem:** cannot be assessed for the reported problem itself (no confirmed instance exists to test against); would partially help with Finding 1's defect class if extended to cover venue-level (not just geo-entity-level) consistency checks.
- **Recommended next implementation loop:** obtain direct evidence from the user (production URL, screenshot, or HAR file) before writing more code — implementing any of the fix-plan items in §8 without a confirmed reproduction of the actual reported symptom risks fixing the wrong thing. If the user cannot supply that, the next-best iteration is: (1) extend the existing geo-corruption audit script with a venue-level text/coordinate consistency check (small, safe, reuses proven tooling) to size Finding 1's pattern across the full catalog, and (2) fix Finding 2's dropdown limitation (small, safe, well-understood, directly improves a real UX gap found during this investigation) — both independently valuable regardless of whether they explain the original report.
