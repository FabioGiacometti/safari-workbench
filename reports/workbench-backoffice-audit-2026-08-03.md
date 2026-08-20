---
date: 2026-08-03
status: final
type: audit
---

# Workbench Back-Office Readiness Audit — 2026-08-03

## 1. Executive Summary

**Verdict: PROCEED WITH PREREQUISITES.** The Workbench codebase is a real, serverized, audited editorial tool — every write goes through `/api/admin/*`, every privileged mutation runs a service-role-only Postgres RPC, and venues already prove out a working field-level editorial-override pattern (`manually_edited_fields`) with a durable mutation log (`venue_edit_log`, `venue_mutations`, `venue_merge_event_log`) that survives merges and rollbacks. Events do not have any of that: there is no field-level override tracking, no mutation log, and no rollback path, and a published event cannot be edited at all (cancel + recreate is the only route) — so before Workbench can become the operational back office for events specifically, it needs an events-side equivalent of the venue editorial-override/durability pattern. The two authoring paths (pipeline ingestion → conflict queue → canonical_rules, versus manual creation → draft → publish) are completely disjoint today: manual events resolve their venue via a direct FK lookup (`resolveVenue()` in `src/api/handlers/events.js:62-72`) and never touch `resolution_conflicts` or `canonical_rules`, which is architecturally clean but means none of the conflict-queue's editorial machinery protects manual event data.

## 2. Evidence

- **Repo / branch / commit:** FabioGiacometti/safari-workbench, branch `master`, commit `c38267a5e8db91799131c88e2f9ae33916b000e2` (2026-08-03 21:53:03 -0300), per task brief (already established this session).
- **Files read in full** (not excerpted, not skimmed):
  - `src/App.jsx` (1558 lines, both halves)
  - `src/conflict-meta.js`
  - `src/LoginForm.jsx`
  - `src/main.jsx`
  - `src/EventCreateForm.jsx`
  - `src/VenueCandidates.jsx`
  - `src/VenueCatalog.jsx`
  - `src/VenueDiscrepancies.jsx`
  - `src/GeoEntityCombobox.jsx`
  - `src/RulesScreen.jsx`
  - `src/VenueCreateForm.jsx`
  - `src/GenreSelector.jsx`
  - `src/VenueEditForm.jsx`
  - `src/GeoEntityCreateForm.jsx`
  - `src/VenueMergeProposeForm.jsx`
  - `src/api/router.js`
  - `src/api/auth.js`
  - `src/api/handlers/events.js`
  - `src/api/handlers/venues.js`
  - `src/api/handlers/candidates.js`
  - `src/api/handlers/conflicts.js`
  - `src/api/handlers/discrepancies.js`
  - `src/api/handlers/genres.js`
  - `src/api/handlers/rules.js`
  - `docs/current-event-authoring.md`
  - `docs/backlog/robust-editorial-event-authoring.md`
  - `docs/decisions/2026-06-28-event-authoring-deferred.md`
  - `docs/decisions/2026-07-19-venue-identity-independent-of-geo.md`
  - `reports/events-source-url-extraction-meta-2026-08-03.md`
  - Migrations (full read): `20260624_events_lifecycle.sql`, `20260803_events_source_url_extraction_meta.sql`, `20260630_create_manual_venue.sql`, `20260630_venues_catalog_add_provenance.sql`, `20260627_edit_venue_rpc.sql`, `20260628_edit_venue_geo_entity.sql`, `20260627_conflict_rpcs.sql`, `20260629_canonical_rules_status.sql`, `20260627_venue_candidate_rpcs.sql`, `20260627_secure_venue_merge_rpcs.sql`, `20260628_venue_genres.sql`, `20260712_create_manual_merge_candidate.sql`, `20260713_restore_from_rolled_back.sql`, `20260628_reconcile_venue_without_geo.sql`
  - Migrations (partial/skim read, sufficient to confirm schema/RPC signature and intent): `20260711_create_geo_entity.sql`, `20260713_merge_transfer_genres.sql`, `20260713_export_merge_rpcs.sql`
  - Not read (out of scope — no product-relevant schema/RPC change expected beyond what other migrations already document): `20260627_fix_edit_venue_array_append.sql`, `20260627_cleanup_test_venue_mef.sql`, `20260630_create_manual_venue_fix_required_cols.sql`, `20260630_create_manual_venue_fix_slug.sql`
- **Glob confirmed:** full component inventory, full handler inventory, full migrations list (21 files), full `reports/` inventory (28 entries), `docs/backlog/*`, `docs/decisions/*`.
- **Browser verification: not performed.** `.env.local` exists (Supabase URL + anon key present), and `npm run dev` would start the Vite dev server, but (a) no `vercel dev` process was started, so `/api/admin/*` would 404 locally regardless, and (b) any authenticated screen beyond the login form requires a live Supabase Auth session for `fabiog.inbox@gmail.com` (the sole entry in `OPERATOR_EMAILS`, `src/api/auth.js:7`), credentials this audit does not have and should not attempt to bypass. Every UI claim in this report is instead derived from direct, full reads of the component source (see file list above), and every API/DB claim from direct reads of the handler and migration source. No screenshot or live UI behavior is claimed anywhere in this report.

## 3. Current Navigation

Full navigation tree reconstructed from `src/App.jsx`. Two structurally distinct layouts exist:

- **Conflicts layout** (`activeSection === 'conflicts'`, the default, `App.jsx:1326-1541`): top tab bar + two-panel Conflict Queue (left list, right detail), with keyboard nav (`↑`/`↓`/`Esc`, `App.jsx:1273-1281`).
- **Flat-panel layout** (all other tabs, `App.jsx:1295-1324`): same top tab bar, single full-height panel below it.

Tab bar (`App.jsx:1300-1305` and `1330-1335`, identical set in both layout branches):

| Tab label | `activeSection` value | Component | File:line rendering it | Classification |
|---|---|---|---|---|
| Conflictos | `'conflicts'` (default) | Inline in `App.jsx` (`ClusterItem`/`ClusterDetail`) | `App.jsx:1044-1541` | **Queue** — left list of `resolution_conflicts` rows with trust-tier filters, batch mode, right-side resolution detail. Not an object; a triage worklist over a derived table. |
| Venue Candidates | `'venues'` | `VenueCandidates` | `App.jsx:1312`, component at `src/VenueCandidates.jsx:376-802` | **Queue** — filterable, paginated list over `venue_merge_candidates` with status tabs (pending/approved/rejected/merged/rolled_back/all), batch merge mode. See dedicated recommendation below. |
| Venues | `'venues-catalog'` | `VenueCatalog` | `App.jsx:1313`, component at `src/VenueCatalog.jsx:759-1160` | **Object** — canonical Venue object browser: search/filter/paginate list (left), detail/edit/create/merge-propose panel (right). This is the closest thing in the repo to a true object screen. |
| Discrepancias | `'discrepancies'` | `VenueDiscrepancies` | `App.jsx:1314`, component at `src/VenueDiscrepancies.jsx:234-490` | **Queue** — flat filterable table over `venue_discrepancies`, resolved inline (keep_manual / accept_provider / dismissed). |
| Crear Evento | `'crear-evento'` | `EventCreateForm` | `App.jsx:1316-1320`, component at `src/EventCreateForm.jsx:512-559` | **Object + Operational workflow** — the only Event object screen: list of manual events, detail/audit view, create form, publish/cancel actions. Despite the tab name ("Create Event"), it is really the entire manual-events object screen (list + detail + lifecycle), just mis-scoped by its label. |
| Reglas | `'reglas'` | `RulesScreen` | `App.jsx:1315`, component at `src/RulesScreen.jsx:565-723` | **Reference data / Configuration** — browsable, filterable list of `canonical_rules` with disable/enable/correct actions. Functions as governance/config for the conflict-resolution engine, not an operational object of its own. |

No **Dashboard** screen exists anywhere in the tab bar (see Section 8 — none of the "operational information" candidates are currently aggregated anywhere; each lives only inside its own tab).

### Sub-navigation not in the top tab bar

- **Duplicados** sub-view inside Venues (`VenueCatalog.jsx:1006-1017`, `DuplicateGroups` component `695-753`) — a second, purple-toggle left-panel mode that replaces the venue list with duplicate-group scan results (`GET /venues/duplicates`). Classification: **Queue**, but scoped as a child of the Venue object screen, not a separate tab. This is the only existing precedent in the repo for "child queue nested inside an object screen" — directly relevant to the VenueCandidates recommendation below.
- **Proponer merge** panel (`VenueMergeProposeForm.jsx`) — opened from within Venue detail (`VenueCatalog.jsx:252-260`, `1108-1117`) or from a Duplicados pair (`DuplicateGroups` "Proponer merge" button, `VenueCatalog.jsx:737-747`). Classification: **Operational workflow**, child of Venue object, writes into the same `venue_merge_candidates` table the Venue Candidates tab manages.
- **Ver regla # →** deep link (`ClusterDetail`, `App.jsx:994-1002`, `onNavigateToRule` `App.jsx:1525-1528`) — jumps from a resolved conflict directly into `RulesScreen` with `rulesDeepLinkId` set. This is the only cross-tab navigation link in the app.

### Venue Merge Candidates: stay top-level or become a child workflow?

**Recommendation: fold it into the Venue object as a child section/queue, not a standalone top-level tab**, once a proper Venues section exists in a redesigned nav (see Section 9). Evidence:

- **How it's wired today:** `activeSection === 'venues'` is a sibling of `'venues-catalog'` in the exact same `setActiveSection` state machine (`App.jsx:1045`, tab buttons at `1301`/`1331`) — there is no structural reason the two are split except history (VenueCandidates was serverized first, per `CLAUDE.md` migration table, and VenueCatalog later grew its own Duplicados+Propose-merge child workflow that duplicates the same underlying object).
- **What data it operates on:** `venue_merge_candidates` rows always reference exactly two `venues.id` values (`keep`/`drop`, `src/api/handlers/candidates.js:19-26`). Every row is inherently venue-scoped; there is no candidate that exists independent of a venue pair.
- **Is it addressable independent of a venue?** Not meaningfully — the UI already lets an operator jump into merge-proposal from a venue's detail panel (`⧉ Proponer merge` button, `VenueCatalog.jsx:252-260`) and from the Duplicados sub-view scoped to specific venues. The only reason the current top-level "Venue Candidates" tab has value as a separate screen is that it is the *global* triage queue across **all** pending pairs — which is a legitimate cross-venue operational need (an operator wants to burn down the whole backlog, not just one venue's pairs).
- **Verdict:** the underlying data model argues for "child of Venue," and the existing Duplicados/Propose-merge pattern already proves this UX works as a child workflow. But the *global* triage need is real and evidenced by the batch-mode functionality already built into `VenueCandidates.jsx` (`toggleBatchMode`, `handleBatchConfirm`, lines 460-552) — that bulk-workflow use case does not fit naturally as "a tab of a single venue's detail panel." The correct target state is: **Venues → Duplicates/Candidates as a child section that defaults to the global cross-venue queue view** (mirroring how email clients put "Inbox" as a child of "Mail" while still showing everything, not "just this contact's messages"). This is a navigation-restructuring change, not a data-model change — no schema evidence blocks it.

## 4. Domain Objects

| Object | Exists? | Identifier | Ownership (writer) | Lifecycle | Relationships | Current UI | Current APIs | Current DB support | Future nav placement | Confidence |
|---|---|---|---|---|---|---|---|---|---|---|
| **Venue** | Real | `venues.id` (uuid) | Pipeline (ingestion) + Workbench operators (`create_manual_venue`, `edit_venue` RPCs) | active → merged (`merged_into` set); no delete | `events.venue_id` FK; `venue_genres`; `canonical_rules.venue_id`; `venue_merge_candidates.venue_id_keep/drop`; `venue_discrepancies.venue_id` | `VenueCatalog.jsx`, `VenueEditForm.jsx`, `VenueCreateForm.jsx` | `GET/POST /venues`, `GET/PATCH /venues/:id`, `GET /venues/search`, `GET /venues/duplicates` | `venues` table; `create_manual_venue` (`20260630_create_manual_venue.sql`), `edit_venue` (`20260627_edit_venue_rpc.sql`, extended `20260628_edit_venue_geo_entity.sql`) | Venues (top-level) | High |
| **Event** | Real, but manual-only in Workbench | `events.id` (text; `manual-{uuid}` for Workbench-authored rows, per `events.js:118`) | Pipeline (all `provider != 'manual'` rows — never touched by Workbench) + Workbench operators (`provider='manual'` rows only) | draft → published → cancelled (`docs/current-event-authoring.md:36-49`); no delete of drafts, no restore of cancelled | `events.venue_id` FK to `venues.id` (direct, not resolved via canonical_rules — see Section 6) | `EventCreateForm.jsx` (list is filtered to `provider='manual'` server-side, `events.js:81-94`) | `GET/POST /`, `GET/PATCH /:id`, `POST /:id/publish`, `POST /:id/cancel`, `GET /:id/audit` | `events` table (pipeline-owned base + lifecycle columns added `20260624_events_lifecycle.sql`, `source_url`/`extraction_meta` added `20260803_events_source_url_extraction_meta.sql`) | Events (top-level; today mislabeled as "Crear Evento") | High |
| **Venue Discrepancy** | Real | `venue_discrepancies.id` (bigint) | Pipeline (detection) + Workbench operators (resolution) | open → keep_manual / accept_provider / dismissed | `venue_discrepancies.venue_id` FK | `VenueDiscrepancies.jsx`, inline in `VenueCatalog.jsx` detail (`DiscrepancyInline`) | `GET /discrepancies`, `GET /venues/:id/discrepancies`, `POST /discrepancies/:id/resolve` | `venue_discrepancies` table; `resolve_venue_discrepancy` RPC (referenced in `discrepancies.js:192`, body not migrated into this repo — same untracked-RPC pattern flagged for `merge_venue_pair` before `20260713_export_merge_rpcs.sql`; **not yet exported here**) | Venues → Discrepancies (child) | High |
| **Merge Candidate** | Real | `venue_merge_candidates.id` (uuid) | Pipeline (`null_city`/`same_coords`/`fuzzy_name` types) + Workbench operators (`manual` type, `20260712_create_manual_merge_candidate.sql`) | pending → approved/rejected → merged → rolled_back → (restorable to pending from any of approved/rejected/rolled_back, `20260713_restore_from_rolled_back.sql`) | `venue_id_keep`/`venue_id_drop` FKs to `venues.id`; `created_rule_id` FK to `canonical_rules.id`; `transferred_genre_ids` (`20260713_merge_transfer_genres.sql`) | `VenueCandidates.jsx`, `VenueMergeProposeForm.jsx` | `GET/POST /venue-candidates`, `POST .../approve|reject|restore-pending|merge|rollback` | `venue_merge_candidates` table; `review_venue_merge_candidate`, `workbench_merge_venue_candidate`, `workbench_rollback_venue_merge` RPCs (`20260627_venue_candidate_rpcs.sql`); inner `merge_venue_pair`/`rollback_venue_merge` exported verbatim in `20260713_export_merge_rpcs.sql` | Venues → Candidates (child, see Section 3) | High |
| **Canonical Rule** | Real | `canonical_rules.id` (integer/bigint) | Pipeline (bootstrap) + Workbench operators (conflict resolution, venue merge side-effects) | active ⇄ disabled; `correct_rule` mutates `geo_entity_id` in place, keeping `previous_geo_entity_id` | `canonical_rules.geo_entity_id` FK to `geo_entities.id`; `canonical_rules.venue_id` (nullable, used by VENUE_OVERRIDE type per `venues.js:250-253`) | `RulesScreen.jsx`; also surfaced read-only inside `VenueDetail` (`VenueCatalog.jsx:396-419`) and `ClusterDetail`'s "Rule history" (`App.jsx:1006-1034`) | `GET /rules`, `GET /rules/:id`, `POST /rules/:id/disable|enable|correct` | `canonical_rules` table + status columns (`20260629_canonical_rules_status.sql`); created via `resolve_conflict_with_rule` (`20260627_conflict_rpcs.sql`) and merge side-effects | Editorial → Rules, or Venues → Rules (child), or both (cross-linked) | High |
| **Genre** | Real | `genres.id` (serial) | Workbench-seeded controlled vocabulary; editorial-only, pipeline forbidden by explicit invariant (`20260628_venue_genres.sql:10-13`) | active/inactive (`is_active`); no per-genre UI to add/deactivate — seed-only today | `venue_genres` join table (venue_id, genre_id) | `GenreSelector.jsx` (embedded in `VenueEditForm.jsx`) | `GET /genres`, `GET/PUT /venues/:id/genres` | `genres`, `venue_genres` tables; `set_venue_genres` RPC | Venues → Genres (child); no standalone genre-management screen exists or is evidenced as needed yet | High |
| **Source** (ingestion provider) | Aspirational as an object; real only as a string field | n/a — `events.provider`, `resolution_conflicts.provider`, `canonical_rules.match_provider` are free-text/enum-like string columns, not rows in a `sources` table | Pipeline | n/a | Implicit only (string equality) | Filter dropdowns in `VenueDiscrepancies.jsx` (`filterProvider`), `RulesScreen.jsx` (`provider` filter), conflict grouping in `App.jsx` (`rawValuePatternKey`) | No dedicated `/sources` route | **No `sources` table found in any migration.** Provider identity is a bare string everywhere. | Sources (top-level, aspirational — would need a real table before this is more than a filter facet) | High confidence that no Source object exists; this is a direct finding, not an inference |
| **Operator** | Real, but minimal | `user.email` (Supabase Auth identity) | n/a (authenticated humans) | n/a | Every editorial write's `actor` column | No dedicated screen; email shown top-right (`App.jsx:1307`, `1337`) and as `created_by`/`resolved_by`/etc. throughout | `requireOperator()` (`src/api/auth.js:21-44`) gates every route | `OPERATOR_EMAILS` — a **hardcoded array literal in source code** (`src/api/auth.js:7`), not a DB table. Adding an operator requires a code change + redeploy (comment on line 5). | Settings → Users (aspirational — today this is a code constant, not data) | High |
| **User** (distinct from Operator) | No evidence found | — | — | — | — | — | — | **No evidence found.** There is exactly one identity concept in the repo (`Operator`, gated by email allowlist). No separate "User" role, no read-only/viewer role, no public-facing account system is referenced anywhere in handlers or migrations. | n/a | High confidence in absence |
| **Artist** | No evidence found | — | — | — | — | `artist_name`/`artist_profile_url` are plain text fields on `events` (`EventCreateForm.jsx:454-462`, `events.js` allowlists) | — | No `artists` table; no FK; free text only | Would require new schema | High confidence in absence as an entity — exists only as denormalized text on Event |
| **Organizer** | No evidence found | — | — | — | — | — | — | **No evidence found** — no `organizers` table, no FK on `events` or `venues`, no UI field. `docs/backlog/robust-editorial-event-authoring.md:62` lists `org_id nullable FK` as a *deferred, not-built* future item. | Would require new schema | High confidence in absence |
| **Claim** (e.g. venue/organizer ownership claim) | No evidence found | — | — | — | — | — | — | **No evidence found** in any migration, handler, or component. Not even a backlog mention. | Flag as aspirational, no basis to place in nav | High confidence in absence |
| **Audit Log** | Real | `editorial_actions.id`; also `venue_edit_log`, `venue_mutations`, `venue_merge_event_log` (venue-specific logs) | System-written on every privileged RPC | Append-only | `entity_type`/`entity_id` polymorphic reference (no FK enforced — text column) | `EventDetail`'s "Historial de auditoría" (`EventCreateForm.jsx:309-323`), `RuleDetail`'s "Historial de cambios" (`RulesScreen.jsx:521-547`), `VenueDetail`'s merge/mutations sections (`VenueCatalog.jsx:352-393`) | `GET /:id/audit` (events only); rule history via `GET /rules/:id`; venue history bundled into `GET /venues/:id` | `editorial_actions` table (referenced across nearly every RPC); `venue_edit_log` (`edit_venue` RPC); `venue_mutations` (referenced in `venues.js:242-247`, not created in a tracked migration — same untracked-origin caveat as `merge_venue_pair`); `venue_merge_event_log` (`20260713_export_merge_rpcs.sql:23-33`, documented but never `CREATE TABLE`d in-repo) | Audit (top-level, cross-entity view) — currently only accessible piecemeal per-entity, no global audit screen exists | High for `editorial_actions`; Medium for `venue_mutations`/`venue_merge_event_log` since their schema is inferred from SELECT column lists, not a tracked `CREATE TABLE` |

## 5. Event Capability Matrix

This is the audit's primary focus. Classification key: **Verified** (works end-to-end, evidenced), **Partial** (works but with caveats/gaps), **Backend only** (write path exists, no reader), **UI only** (UI exists, no backing capability), **Missing** (no evidence anywhere), **Unsafe** (evidenced but risky as implemented).

| Capability | Classification | Evidence |
|---|---|---|
| Global list | **Partial** | `events.list()` (`events.js:81-94`) hard-filters `.eq('provider', 'manual')` and caps at 100 rows, newest-first. There is no view of pipeline-sourced (non-manual) events anywhere in Workbench — "global" event visibility does not exist; only the manual subset is listed. |
| Filters | **Missing** | `EventList` (`EventCreateForm.jsx:138-174`) takes no filter props at all — no status, date, venue, or provider filter UI exists for the event list. Compare to `VenueCatalog`'s rich filter bar (`VenueCatalog.jsx:912-1037`) or `RulesScreen`'s (`RulesScreen.jsx:637-677`) — events has nothing equivalent. |
| Detail | **Verified** | `EventDetail` (`EventCreateForm.jsx:178-326`) fetches `GET /:id` + `GET /:id/audit` in parallel and renders full field grid, status badge, and action buttons. |
| Manual creation | **Verified** | `CreateForm` (`EventCreateForm.jsx:339-508`) → `POST /` (`events.js:104-160`); required-field validation client-side (`validate()`, lines 351-361) and server-side (`missing_fields`, `events.js:109-110`); venue resolved and validated (`resolveVenue`, `events.js:62-72`); dedup via unique `dedup_key` (`buildDedupeKey`, `events.js:74-77`), 409 on collision (`events.js:153`). |
| Manual editing | **Partial** | `PATCH /:id` (`events.js:162-192`) works **only while `status === 'draft'`** (`conflict(res, 'not_a_draft')`, line 168). Once published, no field can be changed through any API route — `docs/current-event-authoring.md:97` confirms this as a documented, current limitation, not a bug. |
| Provider updates | **Missing** (by design) | Nothing in Workbench writes to non-manual events. `events.list/get/update` all gate on `provider='manual'` or `id.startsWith('manual-')` (`events.js:81,97,163,195,226,258`). This is the correct ownership boundary per `CLAUDE.md`, not a gap — but it means Workbench has zero visibility or control over provider-sourced event data quality. |
| Pipeline interaction | **Missing** | No canonical_rules, no resolution_conflicts row is ever created or consulted for a manual event. See Section 6. |
| Identity | **Partial** | `id = manual-{randomUUID()}` (`events.js:118`) guarantees uniqueness but carries no semantic identity; the only collision guard is `dedup_key` (title+venue+date slug, exact match only — `events.js:74-77`, confirmed by `docs/current-event-authoring.md:105`: "No duplicate detection beyond exact dedup_key match"). |
| History | **Verified** (append-only) | `auditEvent()` (`events.js:28-42`) inserts into `editorial_actions` on create/update/publish/cancel; surfaced via `GET /:id/audit` and rendered in `EventDetail` (`EventCreateForm.jsx:309-323`). Caveat: audit insert failure is caught and silently swallowed (`events.js:39-41`, confirmed non-fatal by design per `docs/current-event-authoring.md:108`). |
| Permissions | **Verified** | Every route requires `requireOperator()` (`src/api/auth.js:21-44`); actor is always `user.email`, never client-supplied (`events.js:133,157,177,210,219,241,251` — explicit comments enforcing this). Single-operator allowlist today (Section 4). |
| Visibility | **Missing** | No concept of "hidden" or operator-controlled visibility distinct from `status`. A published event is visible to Safari's public feed the moment `status='published'` (`docs/current-event-authoring.md:89-93`) — there is no separate "unlisted" or "preview-only" state. |
| Archive | **Missing** | No archive state or action anywhere in the lifecycle (`draft → published → cancelled` is exhaustive, `docs/current-event-authoring.md:38-42`). |
| Delete | **Missing** | No DELETE route in `router.js`, no delete handler in `events.js`. A draft cannot be removed once created — confirmed limitation (`docs/current-event-authoring.md:98`, backlog item `docs/backlog/robust-editorial-event-authoring.md:19`). |
| Cancel | **Verified** | `POST /:id/cancel` (`events.js:225-255`) requires non-empty `reason`, only from `published` status, sets `cancelled_by/at/reason`. |
| Duplicate detection | **Backend only / Unsafe** | Only exact `dedup_key` string match via a DB unique constraint → HTTP 409. No fuzzy matching, no pre-submit warning UI. Classified Unsafe-adjacent because the operator gets no signal until after form submission fails, and near-duplicates (same event, slightly different title) pass silently. |
| Venue relationship | **Verified but rigid** | `venue_id` set once at creation via `resolveVenue()` (`events.js:62-72`, requires venue to exist, not be merged, and have coordinates) and is **immutable after creation** — no route accepts `venue_id` in `ALLOWED_UPDATE_FIELDS` (`events.js:16-24`), confirmed by `docs/current-event-authoring.md:71`. If the wrong venue was picked, there is no fix path short of cancel + recreate. |
| `source_url` | **Backend only** (expected, not a new finding) | In `ALLOWED_CREATE_FIELDS`/`ALLOWED_UPDATE_FIELDS` (`events.js:14,23`); nullable `text` column (`20260803_events_source_url_extraction_meta.sql:17`). No reader anywhere — not in `EventList`, `EventDetail`, `venues_catalog`, or any query. Confirmed as the intended, already-known state per task brief and `reports/events-source-url-extraction-meta-2026-08-03.md:64-66`. |
| `extraction_meta` | **Backend only** (expected, not a new finding) | Same as above; nullable `jsonb` column (`20260803_events_source_url_extraction_meta.sql:18`), in both allowlists, zero readers. |

Cross-reference against `docs/current-event-authoring.md` "Known limitations" (lines 95-113): every limitation listed there was independently re-confirmed against current handler code during this audit (not-a-draft gate, no delete/restore, immutable `venue_id`, `nearby_events` status-filter gap — out of scope for Workbench since it's a Safari-side RPC, `geo_entity_id` always null for manual events, dedup limited to `dedup_key`, no pre-publish validation beyond required fields, no preview, silent audit-failure swallow, unsurfaced `price_max`, and the `source_url`/`extraction_meta` note). The document is **not stale** — it already reflects the 2026-08-03 migration; no correction was needed.

## 6. Editorial Authority

Four authority layers exist in the repo:

1. **Provider data** — raw pipeline-ingested `events` rows (`provider != 'manual'`), never touched by any Workbench write path.
2. **Manual data** — Workbench-authored `events` rows (`provider = 'manual'`), owned exclusively by Workbench.
3. **`canonical_rules`** — a persistent string→geo_entity mapping layer that the **pipeline** consults on future ingestion runs to resolve `raw_location`/`venue_hint` into `geo_entity_id` (inferred from RPC comments, e.g. `resolve_conflict_with_rule`'s audit note "On the next pipeline run, matching events will resolve via manual_override," `conflict-meta.js:161-162` — the pipeline itself lives in a separate repo not read in this session, so the consuming side is inferred, not directly verified here).
4. **Resolved/published state** — `resolution_conflicts.status` (open/in_review/resolved/dismissed/provider_bug/resolution_failed/auto_resolved) governs whether a pipeline-ingestion-time ambiguity is considered editorially settled; `events.status` (draft/published/cancelled) governs whether a manual event is publicly visible. These are two **separate state machines on two different tables** with no shared vocabulary.

**Trace 1 — raw provider event → conflict queue → canonical_rules → published state:**
`resolution_conflicts` rows are created by the pipeline (not evidenced in this repo — pipeline code lives elsewhere) when geo/venue resolution is ambiguous. An operator resolves via `POST /conflicts/:id/resolve-rule` → `resolve_conflict_with_rule` RPC (`20260627_conflict_rpcs.sql:86-168`), which **creates a `canonical_rules` row** (upserted on `(match_raw_location, match_provider)`) and marks the conflict `resolved`. Critically, per the RPC's own return payload wording and `COPY.consequenceNoRewrite` in the UI (`conflict-meta.js:484`, rendered at `App.jsx:494`): **"Los eventos existentes no se reescriben"** — existing events are never rewritten. The rule only affects the **next pipeline ingestion run**. This means resolving a conflict today does not fix any already-ingested event; it only prevents the same ambiguity from recurring.

**Trace 2 — manual creation → draft → published:**
`POST /` (`events.js:104-160`) → `resolveVenue()` does a **direct `venues` table lookup by `venue_id`** (`events.js:62-72`) — no `canonical_rules`, no `resolution_conflicts`, no geo-matching logic of any kind. The operator picks the venue explicitly via `VenuePicker`'s search UI (`EventCreateForm.jsx:54-127`), and `city`/`lat`/`lng`/`geo_confidence` are copied straight from the venue row at creation time (`events.js:126-132`), never re-derived. `status: 'draft'` at creation; `POST /:id/publish` transitions to `published` after re-validating the venue still resolves (`events.js:194-223`).

**Do these two paths ever converge?** No — confirmed directly by reading `resolveVenue()` line-by-line: it is a single `.select(...).eq('id', venueId).single()` call against `venues`, with zero references to `canonical_rules` or `resolution_conflicts` anywhere in `events.js`. This is architecturally correct given the stated ownership boundary (Workbench never touches provider events), but it also means **none of the conflict-queue's editorial safeguards (trust tiers, confidence scoring, low-confidence acknowledgment, name-mismatch warnings) apply to manual event authoring** — an operator can pick any active venue with coordinates, with no automated sanity check beyond "does it have lat/lng."

**Which model should event field editing use? (A/B/C/D)**

Venues already prove out **Model B (field-level editorial overrides)**: `edit_venue` computes a diff against current values, and every changed field is added to `venues.manually_edited_fields` (`20260627_edit_venue_rpc.sql:350-410`, extended for `geo_entity_id` in `20260628_edit_venue_geo_entity.sql`). This array is then read elsewhere as a protection signal — `VenueEditForm.jsx:250-255` shows a "→ protegido" badge on any pipeline-writable field once edited, and `discrepancies.js`'s `resolve_venue_discrepancy` flow explicitly removes a field from `manually_edited_fields` when `accept_provider` is chosen (`VenueDiscrepancies.jsx:85-88` comment, confirmed by the preview copy in `AcceptPreview`). This is a real, working, evidenced pattern — not aspirational.

Events have **none of this**. There is no `events.manually_edited_fields` column (not in any migration), and the only "protection" mechanism is binary and blunt: **the `status` gate itself** (`existing.status !== 'draft'` → 409, `events.js:168`). A published event's fields are not merely protected from pipeline overwrite — they are frozen from *any* edit, including a corrective one by the operator who published it.

**Recommendation: Model B, mirroring venues.** Justification:
- It is already proven, audited, and understood by the operator (same person edits both).
- The "published events cannot be edited" limitation is explicitly called out as unresolved in `docs/current-event-authoring.md:97` and listed as the very first backlog item under "Lifecycle hardening" (`docs/backlog/robust-editorial-event-authoring.md:17`) — the current published-immutable state is a known gap, not an intentional design choice being reaffirmed.
- Model C (separate editorial projection table) would duplicate the venues-vs-events asymmetry the codebase has otherwise avoided — venues use in-place fields + a tracking array, not a shadow table, and Model C would be new architectural surface with no local precedent.
- Model A (direct mutation, no tracking) is what currently exists for drafts and is exactly what makes published-event editing unsafe to add naively — a manual correction to a published event with no tracking would be indistinguishable from a future pipeline write if events ever gain a pipeline-write path (they don't today, but the isolation is what currently makes Model A tolerable — extending editability to published events without B's tracking would erode that safety margin).
- This directly affects sequencing (see Section 11): a unified Event catalog that lets operators edit **any** event (manual or provider-sourced) must not ship before an events-side `manually_edited_fields` equivalent exists, because that is the only mechanism proven to survive a future re-ingestion without silently reverting an editorial correction (see Section 7).

## 7. Pipeline Compatibility

Durability of an editorial decision against future provider re-ingestion or venue merge:

| Dimension | Durable? | Evidence |
|---|---|---|
| Provider refresh (re-ingestion overwriting a field) | **Durable for venues; N/A for events** (events are never pipeline-refreshed while `provider='manual'`; the risk only exists on the far side of a future unified catalog) | Venues: `manually_edited_fields` explicitly exists so a future pipeline write can check "is this field operator-protected" — though note `manually_edited_fields` is tracked but **not itself enforced as a lock anywhere in `edit_venue`** (confirmed in prior-session memory: "edit_venue does NOT enforce manually_edited_fields as a lock"); it is a signal for consumers (like the discrepancy flow), not a hard constraint. |
| Dedupe (pipeline re-matching an event to a different record) | **Not durable** | No mechanism exists to pin a manual event against a future pipeline dedupe pass, because manual events are entirely outside the pipeline's write scope today. If this boundary ever changes, nothing in `events.js` would protect a manual event's fields. |
| Identity changes (venue_fingerprint / merge) | **Durable for the FK, not for denormalized copies** | `merge_venue_pair` (referenced, body exported in `20260713_export_merge_rpcs.sql`) reassigns `events.venue_id` via `venue_merge_event_log` (old/new venue id + fingerprint per event) — this is a real, audited log. But `events.venue_name/city/lat/lng` are **copied at event-creation time** (`events.js:126-131`) and are never confirmed to be re-synced on a venue merge — this repo does not show `events.js` or any RPC updating those denormalized columns when a venue merges. This is the single largest evidenced durability gap for events. |
| Venue reassignment | **Durable (venue-side only)** | Same `venue_merge_event_log` mechanism; `rollback_venue_merge` can reverse it. This is the **only** durable, rollback-capable mutation-tracking mechanism in the entire repo, and it exists exclusively for venues. |
| `source_url` | **N/A / Durable by default** | Nullable, never overwritten by anything except an explicit operator PATCH; no pipeline writes to manual events at all. |
| Manual edits | **Durable while draft; frozen (not overwritten, but also not editable) once published** | See Section 6 — the `status='draft'` gate means there's no overwrite risk, but only because there's no edit path at all post-publish. "Durable" and "immutable" are not the same guarantee, and the current design achieves durability by eliminating editability rather than by protecting it. |
| Hidden events | **N/A — capability does not exist** | No visibility state beyond `status`. |
| Deleted events | **N/A — capability does not exist** | No delete route. |
| Cancelled events | **Partial** | `cancelled_by/at/reason` are durable audit fields, but `docs/current-event-authoring.md:101-102` confirms `nearby_events` (a Safari-side RPC, not read in this session) does not filter cancelled events out of radius queries — a cancellation is durable in Workbench's own data but not fully honored by every public read path. |
| Historical events (past dates) | **Not specially protected** | No evidence of any special handling — a past-dated draft could theoretically still be published; no guard found in `publish()` (`events.js:194-223`) checking date-in-past. |

**Cross-check against venue durability infrastructure:** venues have three purpose-built append-only logs — `venue_edit_log` (field-level diffs from `edit_venue`), `venue_mutations` (referenced in `venues.js:242-247`, schema inferred from the SELECT, not a tracked `CREATE TABLE`), and `venue_merge_event_log` (per-event old/new venue_id + fingerprint on every merge, enabling `rollback_venue_merge` to restore exact prior state). **Events have exactly one log: `editorial_actions`**, a generic polymorphic audit table with no entity-specific structure and, critically, **no rollback mechanism of any kind** — there is no `rollback_event_publish` or equivalent. If a manual event is published with a wrong venue, the only recovery path today is cancel + manually recreate from scratch, re-typing every field, because `venue_id` is immutable (Section 5) and there is no cancel→uncancel or draft-restore RPC.

## 8. Dashboard Proposal

No dashboard exists today (Section 3). Evaluating each candidate against what is queryable **today, with zero new instrumentation**:

| Candidate | Include? | Justification |
|---|---|---|
| Pipeline failures | **Include** | `resolution_conflicts` already classifies `EXTRACTION_FAILURE`/`PROVIDER_PARSER_FAILURE`/`NO_LOCATION_SIGNAL`/`PROVIDER_NOISE` as non-actionable system-bug types (`conflict-meta.js:10-15`); a count-by-type widget needs no new query, just `conflicts.list()` (`conflicts.js:7-17`) aggregated client- or server-side. |
| New discrepancies | **Include** | `venue_discrepancies` with `status='open'` is already a direct `discrepancies.list()` query (`discrepancies.js:93-124`); the open count is already computed client-side in `VenueDiscrepancies.jsx:326`. Trivial to surface as a tile. |
| Merge queue | **Include** | `venue_merge_candidates` with `status='pending'` count is the default view of `VenueCandidates.jsx` already; `candidates.list()` returns `total` (`candidates.js:35-41`). Zero new instrumentation. |
| Events missing venues | **Exclude (not queryable today without new work)** | Every manual event **requires** `venue_id` at creation (`events.js:109-110`); there is structurally no such thing as a manual event without a venue. For provider-sourced events, Workbench has no read access at all (Section 5) — this metric would require either a new provider-events read path or a pipeline-side query outside this repo. |
| Events missing images | **Exclude (partially queryable, low value)** | `image_url`/`media` is queryable on manual events (`events` table), but since Workbench cannot see provider events, this would only ever describe the tiny manual subset — low operational value until a unified Event catalog exists (Section 11, Loop 2). |
| New manual events | **Include** | `events.list()` already returns manual events ordered by date; a "created in last N days" tile needs only a `created_at`-style filter (the table has `scraped_at` per `docs/current-event-authoring.md:63`, worth confirming the exact timestamp column before implementing, but the data source is real). |
| Venue completeness | **Include** | `venues_catalog` view already exposes `open_discrepancy_count`, `manually_edited_fields`, and null-city venues are already a first-class filter in `VenueCatalog.jsx` (`noCity` toggle, `venues.js:172`). A "N venues missing city / missing coordinates" tile is a direct aggregate of existing columns. |
| Source health | **Exclude (no Source object, Section 4)** | Without a `sources` table, "health" would have to be inferred from `provider` string grouping across `resolution_conflicts`/`events` — possible as an ad hoc query, but there's no canonical definition of "healthy" anywhere in the schema (no last-successful-run timestamp, no error-rate column). Flag as needing new instrumentation before it's dashboard-ready, not an outright exclusion forever. |
| Operator activity | **Include, trivially** | `editorial_actions` already has `actor`+`created_at` on every row across every entity type — a "recent actions by operator" feed is a single query away. With only one operator today (Section 4), low urgency, but cheap to build and directly useful once multi-operator (Section 12). |
| Review queue | **Include** | This is effectively "Conflictos" + "Discrepancias" + "Merge queue" unified into one cross-cutting count — all three data sources already exist and are already independently queryable; the dashboard's job would be aggregation, not new querying. |

**Summary:** 6 of 10 candidates are dashboard-ready today with zero new instrumentation (pipeline failures, new discrepancies, merge queue, new manual events, venue completeness, operator activity/review queue). Events-missing-venues and events-missing-images are blocked on the events-visibility gap (Section 5/10). Source health is blocked on the Source object not existing (Section 4).

## 9. Navigation Proposal

Evidence-justified sidebar, built only from sections with a backing table/handler/component already confirmed in this audit:

```
Dashboard        [new — aggregates existing queries per Section 8]
Events           [rename of "Crear Evento"; EventCreateForm.jsx already IS list+detail+create+lifecycle]
  - All events    (currently manual-only; provider visibility is Loop 2, Section 11)
  - Create draft
Venues           [VenueCatalog.jsx]
  - Overview      (VenueDetail's "Campos del registro" section, VenueCatalog.jsx:298-333)
  - Events        (VenueDetail's "Eventos asociados", VenueCatalog.jsx:335-350)
  - Genres        (venue_genres via GenreSelector, embedded in VenueEditForm)
  - Discrepancies (VenueDetail's inline DiscrepancyInline list, also full-table in Discrepancias tab)
  - Merge Candidates / Duplicates  (VenueCandidates.jsx + DuplicateGroups, folded per Section 3 recommendation)
  - History       (merge_history + mutations sections, VenueCatalog.jsx:352-393 — "Merge history" + "venue_mutations")
  - Rules         (canonical_rules filtered by venue_id, VenueCatalog.jsx:396-419)
Editorial        [RulesScreen.jsx, renamed/reframed]
  - Canonical Rules
  - Conflict Queue  (today's "Conflictos" tab — arguably belongs here more than as the app's default landing tab)
Data Quality      [aggregates Discrepancias + parts of Conflictos non-actionable types]
Sources           [ASPIRATIONAL — no table exists; do not build until a real sources object exists, Section 4]
Users             [ASPIRATIONAL — OPERATOR_EMAILS is a code constant today, not data, Section 4]
Audit             [new top-level screen over editorial_actions — currently only visible piecemeal per-entity]
Settings          [ASPIRATIONAL — nothing evidenced today maps here]
```

Venue child sections explicitly cross-checked against Section 4's object inventory, per the brief's instruction to flag unsupported sections rather than silently include them:

- **Overview, Events, Genres, Discrepancies, History, Rules** — all backed by an existing table/handler/component (cited above). Include.
- **Location** — not a separate section in current code; lat/lng/city/region are fields within "Overview" (`VenueCatalog.jsx:303-306`). Could be split out for UX clarity, but there is no existing precedent for treating it as distinct — **include only as a visual grouping within Overview, not a separate nav-level child**, since that's what the code actually does today.
- **Editorial** — the `manually_edited_fields` badge display (`VenueCatalog.jsx:285-289`) is the closest existing "editorial" concept, but it's a badge inline in Overview, not a distinct child screen. **Aspirational as a separate child section** — flagging rather than inventing.
- **Sources** — no per-venue source/provenance breakdown exists beyond the single `origin`/`created_by` pair (`20260630_create_manual_venue.sql`). **Aspirational.**
- **Claims** — confirmed in Section 4: **no evidence found anywhere in this repo.** Flagged as aspirational/not-yet-built per the brief's explicit instruction; do not include in any shipped nav.

## 10. Workbench vs CRM

Per the brief: Workbench today has zero contact/organizer/artist-relationship data, so the boundary is currently trivial — **Workbench owns everything that exists.** The substantive analysis is which current Workbench objects need a stable shared identifier with a future CRM.

**Exclusive Workbench responsibilities (today, confirmed by code):**
- Editorial catalog (Venue, Event object CRUD)
- Venue quality (discrepancies, merge/dedup, genre curation)
- Event quality/lifecycle (draft/publish/cancel, though limited per Section 5)
- Publication (the only publish gate in the system is `events.publish()`)
- Canonicalization (`canonical_rules`, `geo_entities`)
- Ingestion supervision (conflict queue triage)
- Auditability (`editorial_actions` and venue-specific logs)
- Data quality (discrepancies, drift badges, duplicate scans)

**Exclusive future-CRM responsibilities (not built anywhere in this repo — confirmed absent in Section 4):** contacts, organizer relationships, artist relationships, opportunities, negotiations, onboarding workflows. None of these have any table, RPC, or UI trace in this repository.

**Shared objects:** **Venue** is the only current Workbench object with an obvious future CRM counterpart (a CRM "Venue relationship" record — contacts at the venue, contract status, outreach history). **Organizer** and **Artist** exist today only as free-text fields on `events` (`artist_name`, `artist_profile_url` — no table), so there is no real shared object yet, only a shared *name string* with no identity behind it.

**Shared identifiers — the concrete implication for schema now:** `venues.id` (uuid) is already the stable, foreign-keyed anchor for every venue-related table in this repo (`events.venue_id`, `venue_genres.venue_id`, `venue_merge_candidates.venue_id_keep/drop`, `venue_discrepancies.venue_id`, `canonical_rules.venue_id`). **This audit recommends treating `venues.id` as the stable cross-system key a future CRM's Venue-relationship record should FK against**, rather than inventing a new "venue business key." This is a low-cost recommendation precisely because the id is already uuid, already stable across merges (a merge changes `merged_into`, never `id` — confirmed by every merge RPC read in Section 4/7), and already the join key for six different tables in this repo. The same cannot yet be said for Artist or Organizer, because no `id` exists for either — a future CRM would need to define those identities first; Workbench has nothing to hand it beyond a display string.

**Shared APIs / future integration points:** none exist today (no webhook, no export endpoint, no CRM-facing API surface anywhere in `router.js`). This is expected at this stage — flagging it as a clean slate, not a gap.

## 11. Recommended Loops

User-offered starting sequence: Loop 0 (this audit), Loop 1 (navigation restructuring), Loop 2 (unified Event catalog), Loop 3 (editorial event detail), Loop 4 (visibility/archive/soft delete/history/pipeline protection/permissions).

**Evidence-based reordering recommendation:** swap Loop 3 ahead of Loop 2, or merge them, based directly on Section 6's finding. A "unified Event catalog" (Loop 2) implies exposing provider-sourced events to operators for viewing and — eventually — editing. Section 6 established that venues' only proven safe-editing mechanism is Model B (`manually_edited_fields`), and Section 7 established that events currently have **zero** durability infrastructure equivalent to venues' three-log system. Exposing a unified catalog with editing capability *before* an events-side field-override/protection mechanism exists would recreate, for events, the exact class of bug that `20260628_reconcile_venue_without_geo.sql` had to be written to fix for venues (a pipeline re-run silently clobbering an operator's resolved state) — except worse, because events have no reconciliation RPC at all yet.

Recommended order:
- **Loop 0** — this audit. Done.
- **Loop 1** — navigation restructuring (Section 9). Low risk, no schema change, immediately clarifies the object model for future work. Includes folding Venue Candidates into Venues (Section 3).
- **Loop 1.5 (new, inserted)** — build the events-side durability primitive: `events.manually_edited_fields` (or equivalent) + an events-specific mutation log mirroring `venue_edit_log`, **before** any unified catalog work begins. This is additive schema only, consistent with the project's established migration discipline (every migration read in this audit was additive — `ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION` — never destructive).
- **Loop 2** — unified Event catalog (now safe to expose provider-sourced events for *viewing*, with editing gated behind Loop 1.5's protection existing first).
- **Loop 3** — editorial event detail (field-level override UI, mirroring `VenueEditForm.jsx`'s change-summary/protected-field-badge pattern, which is a proven, working UX in this exact codebase).
- **Loop 4** — visibility/archive/soft delete/history/pipeline protection/permissions, as originally scoped. Multi-operator permissions (today: one hardcoded email) should be sequenced here too, since Section 8's "operator activity" dashboard tile and Section 4's "Operator" object both become materially more useful once more than one operator exists.

## 12. Open Product Decisions

These require a human product owner, not further code archaeology:

1. **Should published events ever become editable?** Currently: no, cancel+recreate only (Section 5). Is this acceptable long-term, or a hard blocker for operator usability once event volume grows? (`docs/decisions/2026-06-28-event-authoring-deferred.md` explicitly lists "Published-event editing is repeatedly required by operators" as a stated re-entry trigger for this exact question — it has not yet been evaluated against real usage.)
2. **How many operators will Workbench actually need to support?** The re-entry trigger "More than one operator needs to author events concurrently" (`docs/decisions/2026-06-28-event-authoring-deferred.md:43`) is unresolved — `OPERATOR_EMAILS` is a one-line hardcoded array (Section 4). This is a business-growth question, not an architecture one.
3. **Should Workbench ever gain provider-event editing rights**, or should the pipeline-vs-manual ownership wall (Section 5/6) remain permanent? This determines whether Loop 1.5/2/3 (Section 11) should design for eventual provider-event editing or intentionally keep it read-only forever.
4. **What is the actual target definition of "Source health"** (Section 8)? The schema has no concept of a healthy/unhealthy ingestion run — someone needs to decide what signal (staleness, error rate, event-count delta) matters before this can be built.
5. **Is Artist/Organizer identity a near-term need, or genuinely deferred?** `docs/backlog/robust-editorial-event-authoring.md` already lists `org_id` as a future item; this audit confirms zero schema progress toward it. A product decision on priority (versus, e.g., the CRM's eventual ownership of this domain per Section 10) determines whether Workbench should ever build it at all, or wait for the CRM.
6. **Should the Conflict Queue remain the default landing tab**, or should Events/Dashboard become the default once they're built out (Section 9)? This is a workflow-priority call about what operators do first when they open Workbench.

## 13. Verdict

**PROCEED WITH PREREQUISITES.** The codebase's foundations are sound — every write is serverized, audited, and actor-attributed, and the venue object already proves out a durable, field-level editorial-override pattern that events can directly copy rather than invent from scratch. The prerequisite is narrow and well-evidenced: events need their own `manually_edited_fields`-equivalent and mutation log (mirroring `venue_edit_log`/`venue_mutations`) before a unified Event catalog exposes provider-sourced events to operator editing, because today's events have zero mechanism to survive a future pipeline re-ingestion without silently losing an editorial correction — the exact failure class venues already hit once and fixed (`20260628_reconcile_venue_without_geo.sql`).
