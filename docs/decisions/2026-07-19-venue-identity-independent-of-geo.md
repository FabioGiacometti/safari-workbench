# ADR — Venue Identity Is Independent from Geographic Canonicalization

- **Status:** Accepted
- **Date:** 2026-07-19
- **Deciders:** Product owner (Fabio), based on the 2026-07-17 venue identity pipeline audit
- **Location note:** this repo's established decision-documentation location is `docs/decisions/` (existing example: `2026-06-28-event-authoring-deferred.md`, same dated-filename convention). A verbatim copy ships as `reports/editorial-integrity-adr-2026-07-19.md` for the report bundle.

## Context

The 2026-07-17 audit (`reports/venue-identity-pipeline-audit-2026-07-17.md` and companions) established with code and live-DB evidence `[C]`:

- Venue identity is currently `venueFingerprint(name, city)` — `venues.fingerprint UNIQUE`. The city half is the least stable value in the system; ~94% of all merges (201 `null_city` + CABA/Buenos-Aires-style splits) repair fingerprint divergence the pipeline itself created.
- Geographic canonicalization (`geo_entities`, 894 rows) is not read by any public retrieval path; it is editorial/administrative metadata that currently leaks into identity (via the city label) and into coordinates (via centroid fallbacks: 51 venues on the Córdoba centroid, 47 on the Buenos Aires centroid).
- The correction layer is structurally disconnected: merge-created VENUE_OVERRIDE rules can never fire (D1), provider-scoped rules never receive provider context (D2), and re-ingestion can attach events to merged tombstones (D4).
- Ticketmaster supplies a stable provider venue ID that the pipeline currently discards (D3).

## Decision

1. **City is descriptive metadata, not identity.** City, region, neighborhood, and `geo_entity_id` are excluded from the primary identity of a venue. City drift must never independently mint a new venue identity.
2. **`geo_entity_id` is derived metadata.** `geo_entities` becomes derived editorial/administrative metadata: the pipeline may fill it, editorial tooling may consume it, and nothing in identity resolution or ingestion gating may depend on it.
3. **Provider venue identifiers are the preferred identity evidence.** When a source supplies a stable venue ID (e.g. Ticketmaster `_embedded.venues[0].id`), it is the highest-priority identity evidence.
4. **Supporting evidence, in descending priority** (the "identity evidence priority"):
   1. provider venue ID (per provider namespace);
   2. editorial override (operator merge/rule/decision);
   3. verified coordinates + normalized name proximity (real geocodes or provider coords only);
   4. address and country corroboration;
   5. normalized name + aliases alone (lowest tier — may only *propose*, never silently create-and-collide).
   City may corroborate but never decide.
5. **Centroid coordinates are not verified venue coordinates.** City-entity centroids and national-default coordinates are display fallbacks for events; they must never be treated as a venue's physical location for identity, matching, or merge-candidate generation.
6. **Editorial authority outranks later ingestion.** Operator merges, rules, and field edits must have durable, greater authority than any future automated ingestion pass. Ingestion may propose; it may not silently revert an editorial decision.
7. **Existing venue UUIDs and event UUIDs are preserved.** No re-keying of `venues.id` or `events.id`; public identities remain stable.
8. **Identity V2 begins in compare mode.** Any new identity model runs as a read-only shadow (compare/dry-run) with measured diffs before it affects a single production assignment, following the proven `VENUE_MATCHER_V2` off/compare/on pattern.

## Explicit non-goals

- This ADR does **not** remove `geo_entities`, `canonical_cities`, or the conflict/rule editorial workflow — they remain the backbone of scraped-source triage.
- It does **not** change the fingerprint definition, geocoding, merge history, or any historical data.
- It does **not** activate the 207 dormant VENUE_OVERRIDE rules (see sequencing in the Editorial Integrity Loop plan).
- It does **not** define the final Identity V2 algorithm; it fixes the constraints any such algorithm must satisfy.

## Consequences

- The Editorial Integrity Loop (D1/D2/D4) becomes the first sanctioned change: reconnecting editorial authority to ingestion is a prerequisite of principle 6.
- `venueFingerprint` remains, temporarily, the operative identity key — acknowledged as legacy; new code must not deepen dependence on its city half.
- Ingestion code paths that gate on `geo_entity_id` (none found today `[C]`) are prohibited going forward.
- Merge-candidate generation must stop trusting centroid coordinates (principle 5) — scheduled in later loops, not this ADR.

## Migration constraints

- All identity-model changes ship behind feature flags with per-provider granularity.
- Additive schema only (new columns/tables); no destructive migrations; no re-keying of existing rows.
- Every bulk correction routes through the existing audited RPCs (`venue_merge_candidates` machinery), never direct UPDATEs.
- Compare-mode evidence (diff rate, sampled review) is required before any activation step.

## Reversibility

Reversible today: this ADR changes recorded intent, not data. It becomes materially harder to reverse after (a) Identity V2 activation begins reassigning events, or (b) historical cleanup merges are executed at scale. Both are gated behind separate approvals.

## Risks

- Dormant-rule activation risk: fixing D1/D2 makes 207 venue rules + 35 provider-scoped geo rules *reachable*; several are provably unsafe (see `reports/venue-override-rule-audit-2026-07-19.md`). Mitigated by the mandatory audit-→ repair → dry-run → flag → incremental activation sequence.
- Provider-ID capture (D3) is approved in principle here but implemented in a later loop; until then TM identity remains name+city-based.
- Documentation drift between the two repos; mitigated by updating both CLAUDE.md files when the loop lands.

## Follow-up loops

1. **Editorial Integrity Loop** (this iteration's plan): D1 + D2 + D4 only.
2. Loop 1 remainder (geocoder gate, quarantine, null_city stop) per `venue-identity-next-loops-2026-07-17.md`.
3. Identity V2 (provider IDs, city-free identity) in compare mode.
4. Canonicalization role reduction (Loop 3), Workbench UX (Loop 4), historical repair (Loop 5), artist/organizer audit (Loop 6).
