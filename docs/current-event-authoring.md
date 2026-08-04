---
verified: 2026-06-28
status: current
---

# Current Event Authoring Capability

This document records the verified behavior of the event-authoring system as of
2026-06-28. It is a reference, not a specification. Do not modify event
behavior to match this document — update this document when behavior changes.

## Authentication and authorization

All event-authoring routes require a Bearer token issued to an operator email.
The token is a Supabase session JWT obtained via the Workbench login screen.
`requireOperator()` in [src/api/auth.js](../src/api/auth.js) validates the token
and checks the email against `OPERATOR_EMAILS`. The actor is always derived
server-side from `user.email` — never from the request body.

## Available routes

All routes are under `/api/admin/` and dispatched by
[src/api/router.js](../src/api/router.js).
Handled by [src/api/handlers/events.js](../src/api/handlers/events.js).

| Route | Method | Description |
|---|---|---|
| `/api/admin/` | GET | List all `provider=manual` events (100 most recent) |
| `/api/admin/` | POST | Create a draft event |
| `/api/admin/:id` | GET | Fetch a single manual event by id |
| `/api/admin/:id` | PATCH | Update a draft event |
| `/api/admin/:id/publish` | POST | Publish a draft |
| `/api/admin/:id/cancel` | POST | Cancel a published event |
| `/api/admin/:id/audit` | GET | Fetch audit log entries for an event |

## Lifecycle

```
draft ──[publish]──→ published ──[cancel]──→ cancelled
  ↑
[create]
```

- `draft → published`: allowed; re-validates venue coordinates; sets
  `published_by` and `published_at`.
- `published → cancelled`: allowed; requires a non-empty `reason` in the body;
  sets `cancelled_by`, `cancelled_at`, `cancellation_reason`.
- No other transitions are implemented. A draft cannot be cancelled or deleted
  via the API. A cancelled event cannot be restored.

## Supported fields

### On create (POST)

Required: `title`, `venue_id`, `year`, `month`, `day`

Optional: `start_time`, `timezone`, `artist_name`, `artist_profile_url`,
`description`, `image_url` (stored as `media`), `price_min`, `price_max`,
`currency`, `ticket_url`, `category`, `source_url`, `extraction_meta`

Fields set automatically: `id` (`manual-{uuid}`), `provider` (`manual`),
`status` (`draft`), `created_by`, `dedup_key`, `venue_name`, `lat`, `lng`,
`city`, `region`, `geo_confidence`, `scraped_at`

### On update (PATCH, drafts only)

`title`, `year`, `month`, `day`, `start_time`, `timezone`, `artist_name`,
`artist_profile_url`, `description`, `image_url`, `price_min`, `price_max`,
`currency`, `ticket_url`, `category`, `source_url`, `extraction_meta`

`venue_id` cannot be changed after creation. Status cannot be changed via PATCH.

## Venue selection

The Workbench `VenuePicker` component searches canonical venues via
`/api/admin/venues/search`. The selected venue must exist, not be merged into
another venue, and have coordinates. Venue coordinates, city, region, and
`geo_confidence` are copied from the venue at creation time and are not
re-synchronized automatically.

## Deduplication

A `dedup_key` of the form `manual::{slug}::{venueName}::{date}` is built at
creation time. The DB has a UNIQUE constraint on this column; an exact collision
returns HTTP 409. There is no fuzzy duplicate detection.

## How published events reach Safari

Published manual events satisfy Safari's feed filter:
`status IS NULL OR status = 'published'`.
They appear in city-mode queries and the `global_feed_events` RPC once their
date is >= today in the Argentina timezone. Safari's `/api/events` response
is cached `s-maxage=300` — maximum propagation delay is 5 minutes.

## Known limitations

- Published events cannot be edited. Editing requires cancel + recreate.
- Drafts cannot be cancelled or deleted via the API.
- Cancelled events cannot be restored.
- `venue_id` cannot be changed after creation.
- `nearby_events` (radius-mode) does not filter on `status` — cancelled events
  remain visible in radius queries.
- `geo_entity_id` is always null for manual events, which affects region-based
  feed partitioning in the global feed.
- No duplicate detection beyond exact `dedup_key` match.
- No pre-publish completeness validation beyond required fields.
- No event preview before publication.
- Audit failure is non-fatal and silently swallowed.
- `price_max` exists in the schema and PATCH allowlist but is never surfaced
  in the creation form.
- `source_url` and `extraction_meta` (added 2026-08-03 for the browser-extension
  authoring flow) are plain nullable columns with no uniqueness or shape
  constraint — dedup still relies solely on `dedup_key`.
