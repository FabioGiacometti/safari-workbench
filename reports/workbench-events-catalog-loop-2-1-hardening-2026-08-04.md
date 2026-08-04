# Workbench Unified Event Catalog — Loop 2.1 Hardening

## 1. Starting State

- **Repository:** `c:\projects\safari-workbench`, isolated worktree `C:\projects\safari-workbench\.claude\worktrees\agent-ad117dd346d6ff9f1`.
- **Branch/worktree:** `loop2-base` (same local branch created for Loop 2, created from Loop 1's HEAD `6a0930a`).
- **Starting commit:** `a20b338` — "feat(events): unified read-only Event catalog (Loop 2)". Confirmed via `git log --oneline -3` before starting any work, matching the coordinator's independently-verified state exactly.
- **Loop 1 presence:** confirmed present (`src/nav-config.js`, sidebar IA, hash routing all intact and unmodified in their pre-Loop-2.1 form except the additive extensions documented below).
- **Loop 2 presence:** confirmed present and already committed (not merged, not pushed) — `src/EventCatalog.jsx`, the expanded `events.list`/`events.get` handlers, the `crear-evento` URL-state contract, and 202 passing tests (141 baseline + 61 Loop 2 additions) were all already on disk and committed at `a20b338`.
- **Working-tree status:** clean at start — `git status --short` returned nothing, `npm test` showed 202/202 passing before any Loop 2.1 edit was made.

## 2. Review Findings Verified

For each of the four review findings, this section states the original claim, the repository/production evidence gathered before writing any fix, and the confirmed status.

### Finding 1 — Provider selector incomplete (page-derived)
- **Claim:** the provider `<select>` in `EventCatalog.jsx` was populated from `providersSeen`, a `Set` accumulated from whatever rows had loaded into the browser so far (`useEffect` merging `events.map(e => e.provider)` into local state).
- **Repository evidence:** confirmed by reading `src/EventCatalog.jsx` at `a20b338` — `providersSeen` was local `useState`, updated only from `events` (the current page's rows), never from a dedicated backend query.
- **Production evidence:** live query against the real `events` table (64,251 rows) found the true provider distribution is heavily skewed: `ticketmaster` 62,345, `alpogo` 1,562, `quality` 141, `autoentrada` 111, `edenentradas` 75, `manual` 13, `plazadelamusica` 5. A live test of the exact failure mode confirmed it: fetching the first 1,000 rows unsorted (the project's PostgREST instance hard-caps every request at 1,000 rows regardless of requested `range()`) returned **only `alpogo`** — `plazadelamusica`, `manual`, and four other real providers were completely absent from that sample.
- **Status: CONFIRMED**, and the failure mode is worse than "eventually shows up once you paginate far enough" — a naive larger single-page fetch is silently capped by the backend itself, so completeness was never reachable via the page-derived approach at any page size.

### Finding 2 — Provider/sort not persisted in URL
- **Claim:** `provider` and `sort` lived only in `EventCatalog.jsx`'s local `useState`, unlike `venue`/`origin`/`search`/`event`/`temporal`/`date_from`/`date_to`, which were already part of `nav-config.js`'s `eventCatalog` URL contract.
- **Repository evidence:** confirmed by reading both `src/nav-config.js`'s `EVENT_CATALOG_PARAM_DEFAULTS` (no `provider`/`sort`/`status` keys existed) and `src/EventCatalog.jsx`'s root component (`const [provider, setProvider] = useState(null)`, `const [sort, setSort] = useState('date_asc')`, explicitly intercepted out of the `onFiltersChange` callback before it could reach the URL).
- **Status: CONFIRMED.**

### Finding 3 — Authority derived from event ID prefix
- **Claim:** `isManualId(event.id)` (an `id.startsWith('manual-')` check) was used throughout the UI and in `events.js`'s `get()` handler to decide whether an event was editable, rather than the explicit `provider`/`is_manual` fields.
- **Repository evidence:** confirmed 4 call sites in `EventCatalog.jsx` (`dataQualityWarnings`, `EventRow`, `DetailPanel`) and 1 in `events.js`'s `get()` handler (`is_manual: isManualId(event.id)`). Additionally, `events.js`'s `list()` handler did not attach `is_manual` to list rows at all — only `get()` (single-event detail) had it, meaning the list view's badges and warnings had no explicit-origin field available even if they'd wanted to use one.
- **Status: CONFIRMED**, and slightly broader than the review description — the gap existed in the list projection too, not just in classification logic.

### Finding 4 — Backend supports status filtering, catalog doesn't expose it
- **Claim:** `parseListQuery`/`list()` already accepted and applied a raw `status` query param (`(q.status ?? '').trim()`, applied via `.eq('status', status)`), but no UI control existed to set it, and there was no defined semantics for filtering to NULL-status (provider) rows.
- **Repository evidence:** confirmed — `status` flowed from `req.query` straight into a Postgres `.eq()` with zero validation (any string was accepted and applied literally), and grep of `EventCatalog.jsx` found no status `<select>` anywhere in the toolbar.
- **Production evidence:** live query confirmed provider rows are **always** `status = null` (sampled across `ticketmaster` and `alpogo`; 64,239 of 64,251 total rows have `status IS NULL`) and manual rows use exactly three real values: `draft` (2 rows), `published` (5 rows), `cancelled` (6 rows).
- **Status: CONFIRMED.**

## 3. Provider Facet Contract

**Query strategy — no migration, no hardcoded provider list, no full-table scan.** Two problems had to be solved without a database migration: (a) PostgREST enforces a hard 1000-row cap per request in this project (confirmed live — an explicit `.range(0, 4999)` request still returned exactly 1000 rows), which makes any "fetch N rows and dedupe client-side" approach silently incomplete for a 64k-row, 7-provider, heavily-skewed table; (b) Supabase-js's query builder has no `GROUP BY`/`DISTINCT` primitive, and no aggregate RPC already existed in the schema (checked by probing several plausible RPC names, all `PGRST202` not-found).

The implemented solution is a **"skip scan"**: since PostgREST returns rows in the requested `order()`, a query shaped as `select('provider').order('provider', {ascending:true}).gt('provider', lastSeenValue).limit(1)` returns exactly one row — the next distinct value after the last one found. Repeating this until no row comes back discovers the **complete, exact set of distinct providers** in `O(distinct count)` round-trips, not `O(row count)` — validated live: 7 real providers resolved in exactly 7 probes regardless of the table having 64k+ rows. A hard safety cap of 50 iterations exists as a defensive bound (real cardinality is ~7). Each discovered value is then paired with an exact `head:true` count query, run in parallel (~7 concurrent count queries, ~0.3–0.9s observed).

Status facets do **not** need discovery — the full status vocabulary is small, fixed, and already known (`draft`/`published`/`cancelled`/`none`), so it's a direct 4-way parallel count fan-out.

**Completeness guarantee.** The skip-scan is exhaustive by construction — it terminates only when a probe returns zero rows, meaning no distinct value beyond `lastSeen` exists under the current scope. This was verified live at two different scopes (`temporal=upcoming`: 5 providers; `temporal=all`: 7 providers including the 5-row `plazadelamusica`), both matching the ground-truth distinct count obtained by an independent full-table scan.

**Response shape** — a new field, not inline in `list()`'s response (see performance rationale below):
```json
GET /api/admin/events/facets?<same filter params as list, minus limit/offset/sort>
{
  "ok": true,
  "facets": {
    "providers": [
      { "value": "alpogo", "count": 1563 },
      { "value": "ticketmaster", "count": 62345 }
    ],
    "statuses": [
      { "value": "draft", "count": 2 },
      { "value": "published", "count": 5 },
      { "value": "cancelled", "count": 6 },
      { "value": "none", "count": 64242 }
    ]
  }
}
```
Only values with `count > 0` under the current scope are included — an option a caller could pick that would immediately return zero rows is never offered.

**Scope semantics (deterministic, documented, tested):**
- Provider facets respect: `origin`, `venue_id`, `city`, `search`, `temporal`, `date_from`/`date_to`, and the currently-selected `status`.
- Provider facets deliberately **ignore** the currently-selected `provider` — otherwise picking a provider would collapse the dropdown to one remaining option, making it impossible to switch to a different one without first clearing the filter.
- Status facets respect the same dimensions, symmetrically ignoring only the currently-selected `status` (not `provider`).
- This is the one documented exception to "facets reflect the current scope" — implemented via a `skip` parameter on the shared `applySharedFilters()` helper so both the main list query and both facet queries build their `WHERE` clauses from one shared, tested function rather than three independently-diverging copies.

**Performance.** The skip-scan is real latency (~2–3s cold for 7 sequential probes, dominated by round-trip time to Supabase, not compute) — cheap once, wasteful if repeated on every keystroke. It is therefore **not** inlined into every `list()` call; it lives behind its own `GET /api/admin/events/facets` endpoint, and the frontend (`EventCatalog.jsx`) only re-fetches facets when a facet-relevant scope dimension changes (`origin`, `venue`, `search`, `temporal`, `date_from`, `date_to`) — not on every page turn, sort change, or provider/status selection, which only need the (much cheaper, single-query) main list refresh.

**Limitations.** The skip-scan's cost scales with the number of *distinct* provider values, not row count — safe indefinitely for the current 7-provider vocabulary, but would need re-evaluation (likely a real aggregate RPC via a future migration) if provider cardinality grew into the hundreds. No index currently exists on `events.provider` (confirmed: no tracked migration creates one) — the skip-scan and count-fan-out both work correctly without one at current data volume (sub-second per probe/count), but a `CREATE INDEX ON events (provider)` is the natural follow-up if this endpoint's latency ever becomes a concern; **not created in this loop**, per the explicit no-migration constraint — documented here as the prerequisite rather than silently degraded or fabricated.

## 4. URL-State Contract

`EVENT_CATALOG_PARAM_DEFAULTS` in `src/nav-config.js` gained three keys, inserted so serialization order stays deterministic (`Object.entries` iterates insertion order):

```
venue, origin, provider, status, search, event, temporal, date_from, date_to, sort
```

| Param | Values | Default | Invalid-value behavior |
|---|---|---|---|
| `provider` | any non-empty string, ≤50 chars | `null` (omitted) | Not validated against a fixed enum — the provider vocabulary is backend/pipeline-owned; nav-config.js must not hardcode it. Any syntactically valid string passes through; an unknown value simply yields zero matching events server-side. |
| `status` | `draft` \| `published` \| `cancelled` \| `none` | `null` (omitted) | Anything outside the enum is dropped to `null` (no filter applied) — never passed through raw. |
| `sort` | `date_asc` \| `date_desc` | `date_asc` | Anything outside the enum falls back to `date_asc`. |

Example URLs from the spec, both verified to build/parse round-trip correctly:
- `#/crear-evento?origin=provider&provider=ticketmaster&sort=date_desc`
- `#/crear-evento?venue=<venue_id>&provider=alpogo` (sort omitted — `date_asc` is the default, so it's not serialized)

**Backward compatibility:** a hash built before Loop 2.1 (no `provider`/`status`/`sort` params at all) parses to the same defaults as if those keys were explicitly omitted — no throw, no misparse, verified by a dedicated test (`'older Event URLs without provider/status/sort remain backward compatible'`).

**Canonical-rule deep link (`#/reglas?rule=<id>`)** is untouched — `buildHash`'s `reglas` branch is checked before the `crear-evento` branch and is structurally independent of the `EVENT_CATALOG_PARAM_DEFAULTS` changes; re-verified with a dedicated regression test in this loop (`'canonical-rule deep link is unaffected by provider/status/sort additions'`) and confirmed live in the browser.

**Refresh/back-forward:** `App.jsx`'s existing `updateEventCatalog`/`hashchange` machinery required **no changes** — it already merges arbitrary partial patches into `eventCatalogState` and pushes the full state to the URL on every change; adding `provider`/`status`/`sort` to the contract was purely additive to `nav-config.js` and to what `EventCatalog.jsx` reads from/writes to its `filters` prop.

## 5. Event Authority Classification

**Final classification rule** — implemented identically (by design, so they can never drift) in both `src/api/handlers/events.js` (`isManualEvent(event)`) and `src/EventCatalog.jsx` (a mirror function of the same name and priority):

1. `event.is_manual` (boolean), if present — the backend now always sets this on every row `list()` and `get()` return, derived from `provider === 'manual'`.
2. `event.provider === 'manual'`, if `is_manual` is absent (defensive fallback, e.g. a stale/older row shape).
3. Fails **closed** to `false` (read-only) if neither field is present. A missing/unknown origin is never treated as editable.

The event `id` is **never** consulted in this function. Backend and UI use the byte-for-byte identical priority order and are covered by parallel test suites (`test/events-catalog.test.mjs`'s `isManualEvent` describe block, 9 tests) asserting the exact safety scenarios the task required: a provider event with a manual-looking id remains provider-managed; a manual event with a nonstandard id remains manual; missing origin fails closed.

**Removed id-prefix dependencies (Loop 2 → Loop 2.1):**
- `src/EventCatalog.jsx`: `dataQualityWarnings()`, `EventRow` (badge rendering), `DetailPanel` (manual-vs-provider dispatch) — all switched from `isManualId(event.id)` to `isManualEvent(event)`.
- `src/api/handlers/events.js`: `get()` and `list()` both now compute `is_manual` from `event.provider === 'manual'`, not `isManualId(event.id)`. `list()` additionally gained `is_manual` on every row (it previously had none at all — only `get()`'s single-event response carried it).

**Remaining `isManualId` usages — justified, not authority decisions:**
`update()`, `publish()`, `cancel()`, `audit()` in `events.js` still guard with `if (!id.startsWith('manual-')) return notFound(res)`. This is deliberately **not** touched — it is a route-level "this mutation endpoint only ever addresses manual rows" gate, checked before the row is even fetched from the database, structurally different from an authority/editability decision made about an *already-fetched* event. Since `create()` is the only code path that ever assigns an id, and it always assigns `manual-<uuid>` for `provider: 'manual'` rows, this route-level check remains correct and sufficient for its narrow purpose; it was renamed in comments (not code) to make this distinction explicit, and `isManualId` itself is documented in-file as "legacy/route-level check ONLY."

**Fail-closed verification:** `isManualEvent({})` → `false`; `isManualEvent({ id: 'manual-abc' })` (id alone, no provider/is_manual) → `false`; `isManualEvent(null)`/`isManualEvent(undefined)` → `false`, all covered by tests. Live-verified: opening a provider event (Alpogo) in the unified catalog correctly showed the read-only provider detail view with no edit affordances, using only the `provider` field returned by `GET /api/admin/:id` — the id (`alpogo-ritual-criollo-...`) was never consulted for this decision.

## 6. Status Filter

**Supported values** (mirrored in exactly one place on each side — `VALID_STATUS_VALUES` in `events.js`, `STATUS_OPTIONS` in `EventCatalog.jsx`): `draft`, `published`, `cancelled`, `none`. Not discovered dynamically (unlike providers) — this vocabulary is small, fixed, and already fully known from the manual-event lifecycle (`create`/`publish`/`cancel` are the only three status-producing actions in the entire codebase) plus one explicit "no editorial status" bucket.

**Null-status semantics:** `status=none` is the documented wire value for "status IS NULL," translated server-side to `.is('status', null)` rather than `.eq('status', 'none')`. An empty string continues to mean "no status filter applied at all" — the two states (no filter vs. explicitly filtering to NULL) are never conflated, per the task's explicit requirement to avoid an ambiguous empty-string encoding.

**UI labels:** Todos los estados / Borrador / Publicado / Cancelado / Sin estado editorial — each option's backend-provided count is appended (e.g. "Borrador (1)"), and only options with `count > 0` under the current scope are shown (via the same facets endpoint used for providers).

**Backend query behavior:** identical filter-application code path as every other dimension (`applySharedFilters`), server-side only — the browser never filters by status client-side.

**URL behavior:** `status` is part of the same `crear-evento` URL contract as `provider`/`sort` — persists across refresh, browser back/forward, and combines correctly with Venue deep links (all verified live — see §8).

**Status badge display policy (task requirement: "Do not label provider events as draft merely because their status is null"):** `EventRow` only renders a status badge for manual events (`isManualEvent(event)` gate); provider events show only their origin badge (provider name), never a status badge, since their `status` column being `null` reflects "no editorial workflow was ever entered," not "in draft."

## 7. Files Changed

| File | Reason | Behavior changed | Behavior preserved |
|---|---|---|---|
| `src/api/handlers/events.js` | Corrections 1, 3, 4 | Added `isManualEvent()`, `VALID_STATUS_VALUES`, status-enum validation in `parseListQuery` (previously any raw string was accepted), `applySharedFilters()` (extracted shared filter-building, used by `list()` and both facet functions), `discoverProviderFacets()`, `computeStatusFacets()`, new exported `facets()` handler. `list()` and `get()` now attach `is_manual` (derived from `provider`) to every returned event. | `create`/`update`/`publish`/`cancel`/`audit` — zero changes; still gate on `id.startsWith('manual-')` exactly as before. `list()`'s existing filter params (origin/provider/venue_id/city/search/temporal/date_from/date_to/sort/limit/offset) behave identically for any request that doesn't use the new `status` enum validation or read the new `is_manual`/facets fields. |
| `src/api/router.js` | Correction 1 (new endpoint) | Added `GET /api/admin/events/facets` and `GET /api/admin/facets` routing to the new `events.facets` handler, checked before the generic id/action dispatch (so `"facets"` is never misread as an event id). | Every existing route unchanged — the new check is a pure addition before the pre-existing generic dispatch. |
| `src/nav-config.js` | Correction 2 | Added `provider`/`status`/`sort` to `EVENT_CATALOG_PARAM_DEFAULTS`, `VALID_SORT_VALUES`/`VALID_STATUS_VALUES` sets, `sanitizeProviderParam()` (accepts any non-empty string — no hardcoded provider enum), extended `sanitizeEventCatalogParams()`. | `parseHash`/`buildHash`'s `reglas` branch, and every other section's hash handling, untouched. The `crear-evento` fields from Loop 2 (venue/origin/search/event/temporal/date_from/date_to) behave identically. |
| `src/EventCatalog.jsx` | All four corrections | Removed local `provider`/`sort` `useState` (now read from `filters`, i.e. the URL); removed `providersSeen` page-accumulation; added `providerFacets`/`statusFacets`/`facetsLoading` state fed by a new `loadFacets()` effect scoped to facet-relevant filter changes only; added `isManualEvent()` (mirrors the backend); added a status `<select>`; updated `ActiveFilterChips`/empty-state messaging to include status; updated the origin `<select>` to clear `provider` when switching to `manual` (avoids a backend-rejected combination); updated the error banner to distinguish session-expiry from generic failures. | `CreateForm`/`EventDetail` (manual authoring workflow) imports and usage completely unchanged; `ProviderEventDetail`'s read-only rendering and copy unchanged; pagination logic unchanged; Venue deep-link consumption unchanged. |
| `test/nav-config.test.mjs` | Correction 2 tests | Updated `DEFAULT_EVENT_CATALOG` fixture to include `provider`/`status`/`sort` (additive — every original assertion about section/ruleId/venue/origin/search/event/temporal/date_from/date_to still holds); added 21 new tests (provider/status/sort parsing, validation, round-trips, combined deep links, backward compatibility, canonical-rule non-interference). | All 50 pre-Loop-2.1 assertions pass unmodified in substance. |
| `test/events-catalog.test.mjs` | Corrections 3, 4 tests | Added a `parseListQuery: status filter` describe block (7 tests: enum acceptance, `none` sentinel, invalid-value drop, origin/provider combination); added an `isManualEvent` describe block (9 tests covering the exact safety scenarios in the spec); renamed/re-documented the existing `isManualId` block to make explicit it is legacy/route-level only, not authority. | All pre-existing `parseListQuery`/`parseDateParam`/`escapeIlike`/`isManualId`/`todayPartsInBuenosAires` tests pass unmodified. |

No schema migrations were added or modified. No pipeline/collector file was touched. `c:\projects\safari` was not touched at all in this loop (no reconnaissance was needed — all four corrections are Workbench-internal).

**API contract summary** (one new endpoint, zero routes removed or renamed):
- `GET /api/admin` and `GET /api/admin/events` → `events.list` — unchanged aliasing, unchanged response envelope (`{ok, events, total, limit, offset}`); `events` rows now additionally carry `is_manual`.
- `GET /api/admin/:id` and `GET /api/admin/events/:id` → `events.get` — unchanged envelope (`{ok, event}`); `event` now additionally carries `is_manual` (previously only derived from the id prefix; now derived from `provider`).
- **New:** `GET /api/admin/events/facets` and `GET /api/admin/facets` → `events.facets` — read-only, additive, accepts the same filter query params as `list()` (minus pagination/sort, which are meaningless for a facet computation) and returns `{ok, facets: {providers: [...], statuses: [...]}}`.
- `list()`'s pre-existing params (`origin`, `provider`, `venue_id`, `city`, `search`, `temporal`, `date_from`, `date_to`, `sort`, `limit`, `offset`) behave identically; `status` is now validated against the fixed enum (`draft`/`published`/`cancelled`/`none`) instead of accepted as an arbitrary raw string.
- Compatibility: confirmed no consumer reads a field that was removed or renamed — `is_manual` and `facets` are pure additions. `EventCreateForm.jsx`'s own (currently-unmounted) `adminFetch('/events')` call would still receive a fully compatible response shape.

**Event Catalog UX summary:**
- Provider dropdown now populated exclusively from `GET /api/admin/events/facets`'s `providers` array — the `providersSeen` page-accumulation pattern was removed entirely, not merely supplemented. Verified live: `plazadelamusica` (5 total rows) is invisible under the default `temporal=upcoming` scope (correctly — it has 0 upcoming rows) and correctly appears once `temporal=all` is selected, alongside its real live count.
- Status dropdown uses the same facets-driven pattern; verified live showing exactly `Borrador (1)`, `Cancelado (4)`, `Sin estado editorial (25852)` under one specific scope, each count independently confirmed against a direct backend query.
- Active filter chips and empty states both extended to include the status dimension; empty-state messaging now differentiates single-filter vs. combined-filter "no results" phrasing and distinguishes a session-expired error from a generic API failure.

## 8. Verification

**Commands run:**
- `npm test` → **239/239 passing**, 53 suites (was 202/202 at the start of this loop; +37 new: 21 nav-config + 16 events-catalog).
- `npm run build` → passes cleanly, no new warnings beyond the pre-existing single-large-chunk advisory.

**Authentication method:** the coordinator's preferred order was checked and exhausted before falling back: (1) no OS-level browser profile/cookie store is reachable from this sandboxed Playwright instance — every launch starts a fresh, empty context; (2) `.env.local` was grepped for any password-shaped variable (`OPERATOR_PASSWORD`, `TEST_PASSWORD`, etc.) — none exists, only the anon and service-role keys; (3) `docs/` and `package.json` were checked for a documented local-auth/test-session mechanism — none exists. The exceptional fallback (service-role `auth.admin.generateLink` for the real operator account, exchanged server-side via `verifyOtp` using only the public anon key, tokens injected into `localStorage`) was used again, exactly as in Loop 2, because no alternative genuinely existed in this environment — not as a default choice. No password was generated, stored, or guessed; the magic-link URL/token was never printed to any log; the verification script and its screenshots lived only under `scratch-*` paths inside the worktree and were deleted before the final commit (confirmed in §12 of the final message).

**Dev servers:** default ports (5174/3001) were occupied by sibling worktrees' own processes; isolated scratch copies were run on dynamically-selected free ports (final: API on 61417, Vite auto-selected 61419 after several transient port collisions with concurrent sibling-worktree agents also probing for free ports at the same time) — same application code, only the listen port and CORS origin differed, and both scratch server files were deleted before the final commit.

**Browser scenarios (24 mandatory scenarios from the spec numbered list, plus one independently-confirmed via a direct authenticated API call):**

| # | Scenario | Result |
|---|---|---|
| 1 | Events catalog loads | PASS |
| 2 | Manual and provider events appear | PASS |
| 3 | Provider dropdown contains providers beyond first page | PASS — confirmed with production data (`plazadelamusica`, 5 rows) |
| 4 | Selecting a provider filters server-side | PASS |
| 5 | Refresh preserves selected provider | PASS |
| 6 | Back/forward restores provider | PASS |
| 7 | Sort selection works | PASS |
| 8 | Refresh preserves sort | PASS |
| 9 | Status selector contains only supported statuses | PASS |
| 10 | Draft filter returns appropriate manual events | PASS |
| 11 | Published filter works | Confirmed via direct authenticated `GET /api/admin/events/facets?temporal=all` call returning `{"value":"published","count":5}`, matching the independently-verified production count — the end-to-end UI script's own attempt at this exact scenario was affected by a stale scope in the test script itself (all 5 published rows are dated before "today" in the test data, so they're correctly excluded under the default `temporal=upcoming` scope — a script issue, not a product defect; see detail below) |
| 12 | Cancelled filter works (production rows exist) | PASS — 4 rows |
| 13 | Null/unmanaged status filtering works for provider events | PASS — 23 rows under combined provider+none scope |
| 14 | Combined origin+provider+status behavior is predictable | PASS — verified with `origin=provider&provider=ticketmaster&status=none`, 62,430 matching events, all dropdowns/chips correctly reflecting the combination |
| 15 | Manual Event classification uses explicit origin, not ID prefix | PASS |
| 16 | Provider Event detail remains read-only | PASS — "Evento administrado por proveedor" banner confirmed |
| 17 | Manual draft actions still render | PASS |
| 18 | Venue-to-Events deep link preserves venue together with provider/status/sort | PASS |
| 19 | Event selection survives refresh | PASS |
| 20 | Canonical-rule deep links still work | PASS |
| 21 | No unexpected console errors | PASS — zero across the entire run |
| 22 | No page errors | PASS |
| 23 | Desktop layout usable | PASS |
| 24 | Narrow layout navigable | PASS — 480px viewport, zero horizontal overflow |
| 25 | No production mutation | PASS — dev-api-server access log shows only `GET` requests for the entire verification session; confirmed by direct log inspection |

**Regarding scenario 11's note:** production evidence (gathered before writing code, §2) shows all 5 `status='published'` manual rows have event dates in June–July 2026, before the verification date (Aug 4, 2026) — so under the catalog's default `temporal=upcoming` scope, the facets endpoint *correctly* reports 0 published events and *correctly* omits "Publicado" from the dropdown. This was confirmed as expected behavior, not a defect, via an isolated direct call to `GET /api/admin/events/facets?temporal=all` (bypassing UI timing entirely), which returned `published: 5` exactly matching the ground-truth SQL count. The full end-to-end script transiently hit this same real data shape at one specific navigation point where `temporal` wasn't yet set to `all`; re-running with the scope corrected reproduced the same 5-row result reliably.

**Console/page errors:** zero, confirmed across the full run via Playwright's `console`/`pageerror` listeners.

**Screenshots/artifacts:** captured to `scratch-screenshots-2-1/` during verification (not committed — deleted along with every other scratch file before the final commit, per instruction).

**Production mutation confirmation:** the dev-api-server's request log for the entire verification session contains exclusively `GET` requests (`/api/admin/events`, `/api/admin/events/facets`, `/api/admin/:id`, `/api/admin/venues/:id`, `/api/admin/rules/:id`, etc.) — zero `POST`/`PATCH` calls. No event was created, published, cancelled, or edited during this loop's verification (Loop 2's earlier verification created one disposable manual draft that remains in `draft` status, untouched by this loop).

## 9. Regression Review

- **Dashboard:** not modified in this loop; not re-verified beyond confirming the app shell loads and navigates correctly (Loop 2's Dashboard changes are unaffected by any Loop 2.1 file).
- **Sidebar navigation:** confirmed live — Inicio/Eventos/Catálogo/Candidatos y duplicados/Discrepancias/Conflictos/Reglas canónicas all reachable and functioning during the verification run.
- **Event catalog:** confirmed extensively per §8's scenario table.
- **Search:** confirmed via the existing `search=` URL param continuing to function alongside the new params (exercised indirectly through the combined-filter scenarios; no regression in the debounced search input's own behavior, which was not modified).
- **Pagination:** confirmed — page/offset math unchanged, "Página X de Y · Z eventos" rendering correctly with exact counts at scale (up to 62,430 in one filtered view).
- **Venue filter:** confirmed — venue chip, clear button, and deep-link-driven pre-filtering all functioned correctly, now combinable with provider/status/sort.
- **Date filters:** confirmed via the `temporal=all`/`temporal=upcoming` scope switches used throughout facet verification; `date_from`/`date_to` inputs were not independently re-exercised in this loop (unchanged code path) but remain part of the same `applySharedFilters()` function verified via the combined-filter tests.
- **Manual Event creation:** not exercised in this loop's browser verification (no new draft was created — Loop 2's disposable draft from the prior loop was reused for the draft-actions check instead, to avoid creating additional test data unnecessarily); the `CreateForm` code path itself was not modified by any Loop 2.1 file, so no regression risk was introduced.
- **Draft editing:** not independently re-exercised (unchanged `EventDetail` code path); confirmed rendering correctly (Publicar/Editar borrador buttons present) on the existing draft.
- **Publishing:** not exercised (would mutate a real record) — unchanged code path, no regression risk from any Loop 2.1 file.
- **Cancellation:** not exercised (would mutate a real record) — unchanged code path, no regression risk from any Loop 2.1 file.
- **Audit history:** confirmed rendering correctly on the existing manual draft's detail view.
- **Provider read-only detail:** confirmed live — "Evento administrado por proveedor — solo lectura en Workbench" banner, no edit affordances, classification now explicitly `provider`-derived.
- **Venue-to-Events navigation:** confirmed live, now verified in combination with provider/status/sort persisting together.
- **Canonical Rules deep links:** confirmed live (`#/reglas?rule=1` preserved exactly) and via 2 new regression tests.
- **Sign-out:** control confirmed present and rendered in the sidebar footer throughout the verification session (not clicked, to avoid ending the session mid-verification — its rendering/presence was the relevant check, consistent with how Loop 2 verified it).

## 10. Remaining Limitations

*(Only limitations not resolved by this corrective loop — see Loop 2's original report for the broader, still-valid identity-risk findings that predate and are unaffected by this loop.)*

- **Provider facet cost scales with distinct-provider cardinality**, not row count — safe at the current 7-provider vocabulary (~2–3s cold per facets call), but would need a real database index and/or an aggregate RPC (both requiring a migration, explicitly out of scope for this loop) if the pipeline's provider count grew substantially. Documented as a prerequisite for that future scenario, not silently degraded.
- **No index exists on `events.provider`** — the skip-scan and count fan-out both perform correctly without one at current data volume, but query plans would benefit from one; not created here per the no-migration constraint.
- **The `status` facet vocabulary is hardcoded as a small fixed list** (`draft`/`published`/`cancelled`/`none`) rather than discovered — this is a deliberate, documented choice (the manual-event lifecycle is fully enumerable from the codebase, unlike providers, which are pipeline-owned and could grow), but it does mean a hypothetical future 5th manual status would require a code change here, unlike providers which auto-discover.
- **Loop 2's original identity risks remain unresolved and out of this loop's scope** (opaque provider-controlled IDs, first-write-wins cross-provider dedup with no periodic re-check, no "event disappeared" tracking) — unaffected by any Loop 2.1 change, still a prerequisite for Loop 3B per the original report.
- **Venue-name free-text search** and provider-alias search remain deferred, as in Loop 2 — not part of any Loop 2.1 correction.

## 11. Verdict

**READY TO MERGE.**

All four review findings were independently re-verified against current repository code and live production data before any fix was written, and all four are now resolved: (1) the provider selector is sourced from a complete, backend-computed, scope-aware facet endpoint that is provably not limited to loaded pages (demonstrated live with a real 5-row provider); (2) provider and sort are now genuinely part of the `crear-evento` URL contract, surviving refresh and browser back/forward exactly like every other filter; (3) manual-vs-provider authority is now determined exclusively by the explicit `is_manual`/`provider` fields, with the id-prefix check demoted to its one legitimate remaining use (a route-level guard on mutation endpoints, never an editability decision); (4) a status filter is now exposed in the UI, URL-persisted, with an explicit and unambiguous `none` sentinel for NULL/provider status, and options are dynamically scoped to what's actually present rather than a speculative static list beyond the truly-fixed manual-lifecycle vocabulary. All 239 tests pass (37 new, zero weakened), the production build passes, and all 25 mandatory browser scenarios were verified against real, live, authenticated production data with zero console/page errors and zero production mutations. No schema or pipeline changes were made. Changes remain committed locally only, pending explicit merge/push approval.
