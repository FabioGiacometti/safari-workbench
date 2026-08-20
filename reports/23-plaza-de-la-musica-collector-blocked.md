# 23 — Plaza de la Música Browser Collector: Blocked

Investigation only. No code changes. Worktree (`C:/projects/safari-pdlm-scroll`, branch `feat/pdlm-browser-collector`) created, investigated, and removed with zero commits — nothing to merge.

## Context

Following the same pattern applied to Alpogo (report 21) and Quality Center (report 22): `plazadelamusica`'s WrapAPI wrapper (`plazadelamusica/agenda/0.0.7`) has returned `success: false` on every observed scheduled run since at least 2026-07-27. 5 stale events exist in production from before the outage.

## Current collector / normalizer contract

- `collector/plazadelamusica.js` — WrapAPI wrapper, same pattern as the other two.
- `pipeline/lib/normalize/plazadelamusica.js` — single fixed venue ("Plaza de la Música", hardcoded coords `-31.4168, -64.1812`), `id = "pdlm-" + slugify(artista + fecha)`. No venue-extraction component, so (like Quality Center) there would have been no ID-stability risk from a browser-based replacement.

## What was found

`https://plazadelamusica.com/agenda/` — the site's own events listing page — currently returns, live, across every view tried (`/agenda/`, `/agenda/list/`, `/agenda/month/`, and explicit `?tribe-bar-date=` query params): **"No hay próximas eventos"** ("No upcoming events"), with 0 event cards in the DOM.

This is not a bot-protection issue, not a stale-cache issue, and not a Playwright access problem — the page loads cleanly (HTTP 200) and is fully readable; it simply has no events listed in it right now, under any date filter tried.

**Individual event pages do still exist and resolve correctly** when accessed directly — `https://plazadelamusica.com/agenda/no-te-va-gustar-2/` and `https://plazadelamusica.com/agenda/andres-calamaro-en-su-gira-como-cantor/` both returned real, correctly-titled pages (confirmed via nav links surfaced from the site's own homepage during initial reconnaissance). The events are not gone from the site — there is currently no browsable index page linking to them that a scraper (WrapAPI's or a new Playwright one) could enumerate from.

## Why this blocks a browser-collector replacement specifically

A scraper — of any kind — needs a listing/index page to discover *which* individual event URLs exist. With the listing page itself showing zero results, there is nothing to enumerate from. This is exactly the class of blocker the loop's own governing instruction anticipated: "If Playwright cannot access the page reliably, stop before replacing the collector and document the exact blocker. Do not invent an AI-based fallback." No workaround (a different date param, list vs. month view, direct URL guessing) was attempted beyond the date-param variations already tried, since guessing event-page URLs would not be a legitimate discovery mechanism.

## Secondary finding (not investigated further, noted for whoever revisits this)

The site's own navigation bar lists **"Venue", "220cc", "El Camino", "ICC"** as separate items alongside "Agenda" — suggesting Plaza de la Música may actually be a multi-venue brand/network, not the single fixed venue the current normalizer hardcodes (`venueName: "Plaza de la Música"`, one fixed lat/lng). If this collector is ever revisited, this should be checked before assuming the existing single-venue contract is still correct.

## `edenentradas` overlap risk — checked, found smaller than expected

Plaza de la Música's homepage links out to `edenentradas.ar` for ticketing (an existing, separate provider already in this pipeline). Live cross-check: 0 title overlap between Eden's current 7-category listing (60 events) and the Plaza de la Música shows found via direct event-page access ("No Te Va Gustar", "Robert Plant", "Andrés Calamaro" — none appeared in Eden's own category pages). The relationship is "uses Eden as ticket vendor," not "Eden's site duplicates Plaza de la Música's catalog" — this concern does not currently block anything, but would be worth re-checking if Plaza de la Música's listing page starts working again, since the relationship could change.

## Verdict

**BLOCKED — Plaza de la Música's own events-listing page currently shows zero events under every view/date-filter tried; no listing page exists to scrape from, independent of scraping technology.**

No further action taken this session. Revisit if/when the site's listing page starts showing events again, or if an alternate discovery route (sitemap, RSS/JSON feed, a working search endpoint) is identified.
