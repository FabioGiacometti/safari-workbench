---
status: deferred
deferred: 2026-06-28
---

# Backlog: Robust Editorial Event Authoring

Status: **DEFERRED**. Not scheduled. See
[decisions/2026-06-28-event-authoring-deferred.md](../decisions/2026-06-28-event-authoring-deferred.md)
for the rationale.

## Possible future capabilities

All items below are deferred, not committed.

### Lifecycle hardening
- Edit published events without cancel + recreate
- Cancel or delete a draft
- Restore a cancelled event to published
- Pre-publish completeness validation (required fields gate)
- Re-sync venue geo at publish time, not only at create

### Canonical venue selection
- Change `venue_id` after draft creation
- Submit a venue candidate from within event creation when no canonical match exists
- Support virtual events and "venue to be announced"

### Duplicate detection
- Pre-publish fuzzy duplicate check against existing events
- Return `exact_duplicate` / `likely_duplicate` / `possible_related` / `no_match`
- Bypass flag for confirmed repeated performances

### Timezone and time fields
- `end_time` field
- DB-computed UTC start timestamp for precise ordering and expiry detection
- Fix `nearby_events` RPC to filter on `status` (currently exposes cancelled events)
- Timezone-aware date filter in public feed

### Enriched metadata
- `sale_status` editable by operator
- `genre` / `subgenre` fields
- Multiple images in `media` array
- `importance` editable for ranking

### Authoritative preview
- `GET /api/admin/:id/preview` returning `rowToEvent()`-shaped JSON
- Signed short-lived preview token
- Safari `GET /api/preview?token=` route rendering the event in the real Safari UI
- "Preview in Safari" button in Workbench

### Audit history
- Surface before/after diff in the Workbench UI (backend already implemented)
- Fix non-fatal audit swallow — audit failure should at minimum be logged

### Pipeline and editorial field ownership
- Explicit field-level ownership model: editorial-owned vs pipeline-owned vs computed
- Formal rule preventing pipeline from overwriting editorial decisions
  (currently a soft filter in `backend/queries.js`, not a DB constraint)
- `geo_entity_id` resolution for manual events

### Future publisher compatibility
- `org_id` nullable FK for future organization ownership
- `source_type` enum (`manual`, `scraped`, `imported`, `api`)
- `approval_status` column for operator-submitted events pending editorial review
- Stable `owner_id` UUID instead of email in `created_by`

## Re-entry question

When this initiative resumes, the first loop must begin from observed operational
evidence:

> **What concrete failures or recurring editorial tasks now prevent the existing
> event-authoring flow from supporting product growth?**

Do not resume from this backlog document or from a speculative domain redesign.
Resume from a bounded audit of real usage and failure patterns.

## Reference files

| File | Role |
|---|---|
| [src/api/handlers/events.js](../../src/api/handlers/events.js) | All event-authoring server handlers |
| [src/EventCreateForm.jsx](../../src/EventCreateForm.jsx) | Workbench event-authoring frontend |
| [src/api/router.js](../../src/api/router.js) | Route dispatch |
| [supabase/migrations/20260624_events_lifecycle.sql](../../supabase/migrations/20260624_events_lifecycle.sql) | Lifecycle columns migration |
| Safari `backend/queries.js` | Public event feed queries and `rowToEvent()` transform |
| Safari `api/events.js` | Public `/api/events` handler |
| Safari `backend/schema.sql` lines 73–160 | `nearby_events` and `global_feed_events` RPCs |
| [docs/current-event-authoring.md](../current-event-authoring.md) | Verified current capability |
| [CLAUDE.md](../../CLAUDE.md) | Security architecture post-rotation |
