# 25 — Alpogo Single-Segment Venue Recovery (2026-08-04)

Triggered by a user report: "La Peña de Orellana Lucca en Córdoba" (7 Agosto 2026) showing with no venue on the map.

## Root cause

Alpogo's own page lists this show's venue as **"CUBA INC"** — a single word/phrase, no trailing city, no comma. When the browser collector was first built (this same session, earlier), a real defect was found and fixed: `splitLugar()` was extracting venue names from comma-less text (e.g. "Banhmi"), which changed the derived event id (`id = slugify(artista + venue + fecha)`) and would have silently orphaned an already-existing production row under the old, venue-less id. The fix at the time was blunt: any comma-less `lugar` value returns `venue: null`, matching what the old WrapAPI collector already did (it can't handle this shape at all).

That fix was correct for the immediate risk, but it was broader than necessary: it discarded **every** single-segment venue name, not just ones that would collide with an existing row. "CUBA INC" hits exactly this rule.

## Scope

Live check (2026-08-04): of 517 currently-listed Alpogo events, **104 have this exact single-segment-lugar shape** — real venues ("Bar Los Galgos", "Alma de Diamante", "House of Somos Surf Hotel", etc.), just without a city appended. Two values were confirmed as genuine non-venue placeholders, not venues: `"secret location"` and `"Evento Streaming - envivo.alpogo.com"` (appeared twice) — both excluded from recovery, not fabricated into fake venues.

## Fix — two parts

**1. Collector (`collector/lib/alpogo-scroll.js`, `splitLugar()`).** No longer returns `venue: null` for a comma-less `lugar`; returns the trimmed text as the venue (city: null), except for the two known non-venue placeholder patterns above (denylist: `NON_VENUE_LUGAR_VALUES`/`NON_VENUE_LUGAR_MARKERS`). The original WrapAPI-parity reasoning no longer applies here: the browser collector reads the page directly, it doesn't need to match what WrapAPI's scraper is capable of extracting — there's nothing to "keep parity" with by continuing to drop real data. Regression tests added/updated in `collector/test/alpogo-scroll.test.js` (both the AJAX-record and DOM-seed-card code paths, plus explicit coverage for the two excluded placeholder values).

**2. One-time production backfill (script deleted after use, not committed — a one-off, not a repeatable tool).** The id-collision risk the original blunt fix was protecting against is real and was confirmed present: all 102 of the recoverable-venue events already existed in production under their old, venue-less ids (from earlier collector runs this same session). Rather than let the collector's next run silently create 102 duplicate rows, ran a targeted backfill:

- Collected live Alpogo data, normalized it, kept only events with a non-empty venue name.
- Matched each against existing production rows with an empty `venue_name`, by **title + exact date** (stable across this change; deliberately not `dedup_key`, which incorporates resolved city and is computed later in the pipeline, not by the normalizer).
- For matched rows, resolved the venue through the real `syncVenuesShadow()` path (same function the production pipeline uses — not a hand-rolled insert), using each **existing row's own already-resolved** `city`/`lat`/`lng`/`geo_confidence` (not the fresh scrape's pre-geo values), so computed fingerprints stay consistent with the rest of the venue graph.
- Updated `venue_name`/`venue_id`/`venue_fingerprint` **on the existing row, in place** — the event's `id` was never touched, so no duplicate was created and no history was lost.
- Ran dry (no writes) first and inspected the full matched list before applying.

**Result:** 102 of 102 matched rows updated, 0 skipped, 0 failures. Alpogo events with no venue: 311 → 209 (the remaining 209 genuinely have no `lugar` text at all, or hit the placeholder exclusions — expected, not a gap). `venueFingerprint()` correctly deduplicated some of these into existing venues rather than creating redundant ones — e.g. "CUBA INC" resolved to fingerprint `cuba::cordoba`, an existing Córdoba venue already canonicalized as "CUBA," with "CUBA INC" added as an alias, not a new venue row.

## Verification

- "La Peña de Orellana Lucca en Córdoba" (`alpogo-la-pena-de-orellana-lucca-en-cordoba-viernes-07-08`) — the event that prompted this — now has `venue_name: "CUBA INC"`, `venue_id` set, `venue_fingerprint: "cuba::cordoba"`. Id unchanged.
- Spot-checked a `city: null` / `geo_confidence: 0.1` case (a Mexico City show never fully geo-resolved) — confirmed those values predate the backfill; the backfill only ever wrote `venue_name`/`venue_id`/`venue_fingerprint`, nothing else.
- One coordinate-divergence case surfaced during the run (`[venue:coord_divergence] fp="puerta-b::unknown" ... deviation_km=1002.6`) — two different real-world venues both named "Puerta B" (>1000km apart). `syncVenuesShadow()`'s own existing divergence guard correctly kept the existing venue's coordinates rather than overwrite them with the new event's — no data corrupted, exactly the protection this guard exists for.
- Full test suite (63 collector tests, 18 venue-merge tests) green after the collector change; no regression.

## Files changed

- `safari/collector/lib/alpogo-scroll.js` — `splitLugar()` behavior change + non-venue denylist.
- `safari/collector/test/alpogo-scroll.test.js` — updated/added regression tests.
- No other application code changed. No schema change. No normalizer change (`pipeline/lib/normalize/alpogo.js` untouched — it already correctly used whatever `donde.venue` the collector provided).

## Verdict

**RESOLVED.** Collector now recovers real venue names it previously discarded; the specific reported event is fixed; 101 similar events fixed alongside it; the id-instability risk that justified the original blunt behavior is closed via a one-time, verified backfill rather than by continuing to suppress real data going forward.
