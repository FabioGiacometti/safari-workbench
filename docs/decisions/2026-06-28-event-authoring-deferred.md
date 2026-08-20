---
date: 2026-06-28
status: decided
---

# Decision: Robust Editorial Event Authoring Deferred

## Decision

Robust event authoring is postponed. The current Draft / Publish / Cancel
implementation is sufficient for the present MVP stage.

## Rationale

Basic event authoring is operational. The immediate bottleneck is not authoring
capability — it is public-product discovery, usage validation, and growth. A
full editorial lifecycle redesign (field ownership, duplicate detection, preview,
timezone hardening, pipeline coordination) would add architectural complexity
ahead of confirmed operational need.

This is a prioritization decision. The work is valuable and has been fully
analyzed. It is deferred, not rejected.

## Current capability (verified 2026-06-28)

Operators can create a draft event, edit it, publish it, and cancel it through
the Workbench admin API. Published events appear in Safari's public feed within
five minutes. See [current-event-authoring.md](../current-event-authoring.md)
for the full capability record.

## What is not implemented

See [backlog/robust-editorial-event-authoring.md](../backlog/robust-editorial-event-authoring.md).

## Re-entry triggers

Resume this initiative when any of the following occurs:

- Manual event volume becomes operationally significant
- Duplicate manual events appear in the public feed
- Published-event editing is repeatedly required by operators
- Venue or timezone errors cause visible public-facing mistakes
- More than one operator needs to author events concurrently
- Venues, organizers, or bands need publishing access
- Pipeline upserts overwrite editorial decisions
- Manual events fail to propagate correctly into Safari discovery

## Immediate priority

Public product: discovery, usage, validation, growth.
