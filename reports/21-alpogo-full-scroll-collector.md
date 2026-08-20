# 21 — Alpogo Full-Scroll Collector

Implementation loop. Root cause and mission context: `reports/20-alpogo-silent-loss-audit.md` (this same collaboration, prior loop) — the existing WrapAPI wrapper only ever scrapes Alpogo's initial homepage render (~23 unique events), so the majority of Alpogo's live national catalog was never collected, including the concrete example that triggered this work ("Gustavo Chazarreta" at "La Cúpula Espacio Cultural", Córdoba).

---

## 1. Repository / worktree

`safari` — isolated worktree `C:/projects/safari-alpogo-scroll`, branch `feat/alpogo-full-scroll-collector`, based on `origin/dev` @ `fea787f916eb2d09b0de67bff3a1002e92b74900`. Created specifically to avoid disturbing unrelated, unfinished work present in the main `safari` checkout (a `feat/lightbox-flip-expand`-style change spanning `EventCardDock.tsx`, `EventListItemRow.tsx`, `EventPanel.tsx`, `EventsListPanel.tsx`, `ImageLightbox.tsx`, `Index.tsx`, `survey-config.ts`, `image-lightbox.test.tsx` — none of it touched, staged, or read beyond `git status`/`git diff --stat`).

Two commits on this branch:
- `45a1fb7` — initial browser collector + WrapAPI fallback + test suite.
- `7899d0c` — fix for two defects found during Phase 7's live comparison (see §9).

---

## 2. Current collector contract (audited before any change)

- `collector/alpogo.js` — `export async function collect()`, fetches a WrapAPI-hosted wrapper (`fabio_giacometti/alpogo/inicio/0.0.1`) that scrapes Alpogo's **home page only**, writes the raw JSON envelope to `data/raw/alpogo/latest.json` + a timestamped copy, returns a raw event count.
- Raw envelope shape (per `collector/CLAUDE.md`'s own documented contract): `{ success, outputScenario, data: { evento: [...] } }`. Each `evento` record: `{ artista, cuando: { hora: [...], fecha: [...] }, donde: { venue: [...]|null, localidad: [...]|null }, imagen, restriccion, cta: { href, innerText } }`.
- `collector/run.js` calls each provider's `collect()`, logs `✓ {name}: {count} raw events`, `try/catch`-isolated per provider — no changes needed here since `collect()`'s signature/return type is unchanged.
- `pipeline/lib/normalize/alpogo.js`'s `normalizeAlpogoEvent(raw)` — the sole consumer of this shape. Rejects if `artista`/`cuando`/`donde` missing, or `cuando.fecha[0]` unparseable by `parseArDateShort()` (expects `"<word> DD/MM"`). Derives `id: "alpogo-" + slugify(artista + venue + fecha)` — **the event's identity is entirely a function of these three raw field values**, not any payload-level ID. This is the single most important fact governing this loop's design: reproducing the same field *content* for events WrapAPI already sees guarantees ID stability, with no special-casing needed.
- `collector/CLAUDE.md`'s room contract: "Write the raw response exactly as received — do not transform," reinforcing Option A (same raw shape) as the correct choice over inventing a new format.

---

## 3. Phase 1 — Browser automation strategy verification

**Playwright was already a first-class dependency**: `@playwright/test` (v1.57, resolved to 1.58.2), Chromium already installed locally (`chromium-1208`), an existing `playwright.config.ts` and `e2e/` suite for the app's own UI tests, and `npm run test:e2e` already wired. No new dependency was added.

Live verification against `https://www.alpogo.com/` (headless Chromium):
- Loads cleanly, HTTP 200, **no bot block, no CAPTCHA, no login wall, no interactive consent**.
- Confirmed via direct DOM inspection: `.evento[data-id]` / `.acciones[data-id]` cards, each with a real canonical URL (`https://alpogo.com/evento/<slug>-<numeric-id>`) and a stable numeric provider event ID (`data-id`) — a materially better identity signal than anything WrapAPI's raw shape exposes.
- **Correction to the mission's stated assumption**: the site does **not** use scroll-triggered lazy loading. It uses a **click-triggered "Ver mas eventos" button** (`#cargar-eventos`, `data-limit="12"`) that calls `POST /inicio/cargarMasEventos` with `limit`/`offset` form params and returns JSON (`{estado, eventos: [...]}`) — genuine, well-behaved offset/limit pagination, just exposed via a button instead of scroll position. This is functionally equivalent for exhaustion purposes (a deterministic "load more" action to repeat until it stops adding data) and was adopted as the actual mechanism, documented in code and here rather than silently forcing a scroll-based implementation that wouldn't match the real page behavior.
- **A real, confirmed site bug, not a bot-detection measure**: `https://www.alpogo.com/` (with `www`) is a different origin from where its own AJAX calls are hardcoded (`https://alpogo.com`, no `www`) — this trips a same-origin/CORS failure in the site's own JavaScript for **any** browser, headless or not, real user or automated. Confirmed via direct console-error inspection (`Access to XMLHttpRequest at 'https://alpogo.com/inicio/cargarMasEventos' from origin 'https://www.alpogo.com' has been blocked by CORS policy`). **Fix**: the collector navigates to `https://alpogo.com/` (no `www`) directly, which has no such issue.
- Province-selector (`select2` widget) interaction was probed and found to have its own click-interception quirk in headless mode, but was **not needed** — the default "Todos los eventos" (all events, national) view already includes Córdoba and every other province, confirmed by the final coverage numbers (§8). This avenue was abandoned once shown unnecessary, not left as an unresolved blocker.

**Verdict: Playwright/Chromium access is reliable.** No blocker requiring the mission's stop condition ("if Playwright cannot access the page reliably, stop") was hit.

---

## 4. DOM selectors and why

| Selector | Purpose | Why chosen |
|---|---|---|
| `.acciones[data-id]` | Event card identity + wait target | Every real card carries a stable numeric `data-id`; used both as `waitForSelector`'s target and as the seed-extraction root |
| `.nombre-artista` | Title | Direct text content, no ambiguity |
| `a` (closest to `.nombre-artista`) `[href]` | Canonical event URL | Contains the provider's own numeric ID embedded in the slug — the strongest identity signal available |
| `.fecha` (first, inside `.acciones`) | Combined date + time text | `"Viernes 24/07, 19:00 hs"` — split on the comma |
| `.lugar-link` | Venue + city text | `"Venue Name, City"` — comma-delimited, matching WrapAPI's own `donde.venue`/`donde.localidad` split exactly (see §9 for the one behavioral nuance this required) |
| `.imagen img[src]` | Image URL | |
| `.btn-comprar` | Price/sold-out text + ticket href | `"Comprar desde $X"` or sold-out state |
| `.restriccion` | Age restriction label | |
| `#cargar-eventos` | Load-more control | `data-limit`, `data-offset` attributes confirm it's a real pagination control, not decorative |

All selectors are plain class/attribute selectors against the site's existing, semantically-named markup — no positional/index-based selectors, no generated/hashed class names relied upon.

---

## 5. Scrolling / pagination algorithm

Two-phase collection, both feeding the same in-memory dedup map:

1. **Seed phase**: extract the already-server-rendered initial cards directly from the DOM (deterministic selectors above) — necessary because, as discovered during Phase 7 (§9), Alpogo's `cargarMasEventos` endpoint refuses to re-serve `offset=0` (returns a literal non-JSON `":)"` body). This phase alone reproduces WrapAPI's own ~20-23-event coverage.
2. **Load-more phase**: repeatedly click `#cargar-eventos`, awaiting the matching `cargarMasEventos` XHR response (via `page.waitForResponse`, not a fixed sleep), parse its `eventos` array, ingest into the same dedup map. After each click: also read `document.documentElement.scrollHeight` as a secondary growth signal.

Every ingested record passes through: placeholder detection → required-field checks (title, link/identity, date) → shape mapping → deduplication, with each rejection counted by reason (§7).

---

## 6. Deterministic stop condition

Implemented as `ExhaustionTracker` (`collector/lib/alpogo-scroll.js`), a small state machine, unit-tested in isolation (no live-site dependency):

- `record(uniqueCount, height)` called after every load-more attempt.
- Growth in **either** unique-identifier count **or** document height resets a `consecutiveStable` counter to 0.
- No growth in either → `consecutiveStable++`.
- Stops with reason `"stable"` once `consecutiveStable >= 3` (three consecutive attempts with zero new unique identifiers and zero height growth).
- Independently stops with reason `"max_iterations"` at a hard ceiling of 200 iterations, and the collector additionally enforces a wall-clock ceiling (4 minutes) — **both are safety-only**, never the normal completion path in practice (live runs completed via the `"stable"` reason at 49 iterations, never approaching either ceiling).
- The live-rendered button also disappearing/hiding is treated as an independent, immediate stop signal (the page's own exhaustion indicator).

This satisfies the mission's explicit requirement that the safety limit "must not define normal completion" — confirmed in practice: every live run stopped via `"stable"`, ~49 iterations, nowhere near the 200-iteration or 4-minute ceilings.

---

## 7. Fallback behavior

`collector/alpogo.js`'s `collect()`:

1. Always attempts the browser collector first (`collectAlpogoViaBrowser()`).
2. On `ok: true` — writes the browser-collected raw envelope (`outputScenario: "browser_full_scroll"`), logs the structured summary (§8), returns the count. **WrapAPI is never invoked on a successful browser run** — no blind combination of both feeds.
3. On `ok: false` — logs the concrete failure reason via `console.warn` (never concealed), then runs the legacy `collectViaWrapApi()` (byte-equivalent to the original pre-loop implementation), logs its own summary tagged `wrapapi_fallback` with the triggering `fallback_reason`.

Concrete failure reasons the browser path can report (each independently unit-tested against a mocked Page, per Phase 6 item 11): `page_load_failed`, `event_selector_never_appeared`, `bot_block_detected` (via a body-text heuristic: `captcha|verify you are human|access denied|attention required`), `zero_valid_events_extracted`, `browser_launch_failed`, `browser_process_error`.

---

## 8. Observability

One structured JSON log line per collection run (`[alpogo:collect] {...}`), never containing secrets/cookies/tokens/full HTML:

```
collection_mode, dom_cards_observed, unique_identifiers, valid_events,
placeholders_rejected, duplicates_removed, scroll_iterations,
consecutive_stable_at_completion, duration_ms, fallback_reason (if applicable),
rejections_by_reason: { missing_title, missing_link_or_identity, missing_date,
                         placeholder, malformed, duplicate }
```

Example from a live run (536-549 unique events depending on Alpogo's live catalog state at fetch time):
```json
{"provider":"alpogo","collection_mode":"browser_full_scroll","dom_cards_observed":574,
 "unique_identifiers":549,"valid_events":549,"placeholders_rejected":0,
 "duplicates_removed":12,"scroll_iterations":49,"consecutive_stable_at_completion":3,
 "duration_ms":91999,"rejections_by_reason":{"missing_title":0,
 "missing_link_or_identity":0,"missing_date":0,"placeholder":0,"malformed":0,
 "duplicate":12}}
```

---

## 9. Tests and results

`collector/test/alpogo-scroll.test.js` (24 tests, pure functions, no live dependency) and `collector/test/alpogo-browser.test.js` (6 tests, mocked Playwright `Page`, no live dependency) — added as a new `"collector"` Vitest project in `vitest.config.ts` (plain Node, no DOM), following the same per-project isolation pattern already established for `"backend"`.

All 12 mission-required Phase 6 cases covered, plus extras found necessary during implementation:

| # | Case | Status |
|---|---|---|
| 1 | Dedup by canonical event URL | ✅ |
| 2 | Same title, different venue → 2 events | ✅ |
| 3 | Same title, different date → 2 events | ✅ |
| 4 | Repeated homepage card deduplicated | ✅ |
| 5 | Placeholder "Nombre" card rejected | ✅ |
| 6 | Missing optional venue preserved, not fabricated | ✅ |
| 7 | Stop condition after 3 stable iterations | ✅ |
| 8 | New cards reset the stable counter | ✅ |
| 9 | Max-iteration guard prevents infinite loop | ✅ |
| 10 | Existing Alpogo fixture normalization compatible | ✅ (both AJAX-shaped and legacy WrapAPI-shaped raw records) |
| 11 | Browser failure activates WrapAPI fallback | ✅ (4 distinct failure-reason sub-cases) |
| 12 | Successful browser scrape does not invoke fallback | ✅ |

**Two additional defects were found and fixed only because Phase 7's live comparison was run** (not caught by unit tests alone, since the mocked tests couldn't know about live-site-specific behavior) — see below. Regression tests were added for both.

**Full suite results:**
- `collector` project: 30/30 passed.
- `backend` project: 11/11 passed (unaffected).
- `pipeline/test/venue-tombstone-chain.test.ts` + `venue-shadow-link-only.test.ts` (Loop 2B's own merge-following tests): 16/16 passed — **no regression in venue merge-following behavior**.
- Full repo suite (all projects): confirmed against a clean `origin/dev` baseline stash/pop — **same 18 pre-existing failures in 8 unrelated frontend files** (`ui-hooks`, `registered-verticals`, `city-coords-sync`, `app-route-state`, `env`, `events-cache-keys`, `quality-geo-scope`, `theme` — all traceable to the unrelated in-progress lightbox/UI work in the main checkout, not touched by or related to this loop), zero new failures introduced.

---

## 10. WrapAPI vs. browser comparison (Phase 7 live run)

Full machine-readable artifact: `reports/21-alpogo-collector-comparison.json`.

| Metric | WrapAPI | Browser (full-scroll) |
|---|---|---|
| Total raw rows | 40 | 574 (before dedup) |
| Valid unique events | 23 | 549 |
| Duration | ~1.9s | ~92s |
| Scroll/click iterations | n/a | 49 |
| Consecutive stable at completion | n/a | 3 (stopped via `"stable"`, not the safety ceiling) |
| Bot protection encountered | No | No |
| Intermittent failures | No | No |

**Events only in WrapAPI: 0.** **Events in both: 23 (100% of WrapAPI's own output).** **Events only in browser: 526.** The browser collector is a confirmed strict superset.

### La Cúpula result

- `Gustavo Chazarreta` at `La Cúpula Espacio Cultural`, Sábado 25/07 19:30: **present in the browser collector, absent from WrapAPI** — the exact defect this loop set out to fix, confirmed resolved.
- Other La Cúpula events in the live catalog at comparison time: none beyond this one (the venue's other 2 known historical events, per the prior audit, were already past-dated and had aged out of Alpogo's live listing by the time of this comparison — expected, not a gap).

### Córdoba coverage

- WrapAPI: 13 Córdoba events.
- Browser: 198 Córdoba events (189 of them net-new, not present in WrapAPI's output at all).

### Required samples (all inspected, full detail in the JSON artifact)

- 10+ browser-only events: inspected (15 sampled) — spans multiple provinces/cities, realistic mix of resolved and unresolved venues, no anomalous/malformed content.
- All Córdoba-only-in-browser events (189 total, 20 sampled in the artifact for readability): consistent structure, real venues (Casa Astral, Pez Volcán, Club Paraguay Guemes, Studio Theater, etc.), realistic upcoming dates through November.
- All missing-venue records in the browser output (110 of 549, ~20%): confirmed every one has `donde.venue: null` (not an empty string, not a fabricated placeholder) — the same conservative "unknown, not guessed" behavior WrapAPI itself exhibits for these cases, verified field-by-field.

---

## 11. Two defects found during Phase 7 and fixed (commit `7899d0c`)

**Both were caught specifically because the live comparison was run** — this is exactly why the mission required Phase 7 before considering Phase 8, and both are documented here in full per that requirement.

**Defect 1 — broken initial-page seed.** The first implementation attempted to seed from `POST cargarMasEventos` with `offset=0&limit=100`, assuming the endpoint would re-serve the already-rendered first page. It doesn't: `offset=0` returns a literal non-JSON `":)"` body (confirmed by direct probing, not assumed) — the first page is server-rendered only, never available via the AJAX endpoint. This silently dropped the first ~20-23 events from the browser collector's output, producing 11 "only in WrapAPI" events in the first comparison run. **Fixed** by extracting those cards directly from the DOM (the same selectors already used elsewhere), before any click occurs.

**Defect 2 — a venue-extraction improvement that broke ID stability.** `splitLugar()` initially extracted a venue name from single-segment `lugar` text (no comma, e.g. `"Banhmi"`) — more complete than WrapAPI, which leaves `donde.venue: null` for these same records (confirmed: WrapAPI's own raw scrape has `{venue: null, localidad: null}` for this exact event, not a comma-parsing artifact on my side). Since `normalizeAlpogoEvent()`'s `id` incorporates the venue name, this produced a **different id than WrapAPI** for an event **already present in production** under the venue-less id (`alpogo-jimena-gonik-en-lima-dj-set-en-banhmi-viernes-24-07`, confirmed via a direct read-only production query) — exactly the mission's explicit stop condition ("the new collector changes existing event IDs"). **Fixed** by matching WrapAPI's own conservative behavior exactly: a single-segment `lugar` now yields `venue: null`, not a venue name — trading a small, recoverable data-quality improvement for guaranteed ID continuity, which the mission's constraints require. Regression tests added for this exact case in both the AJAX-record and DOM-card code paths.

**Post-fix verification**: re-ran the full live comparison — `only_in_wrapapi` dropped from 11 → 0. Separately, cross-checked all 65 pre-existing production `alpogo` events the browser collector would also produce: 0 id mismatches, 0 identity mismatches (an initial city-field spot-check appeared to show mismatches, but was found to be comparing the browser's raw provenance field against production's *post-pipeline canonicalized* city column, not a real discrepancy — confirmed by inspecting a full production row: `raw_city` matches exactly, only the separately-resolved `city`/`geo_entity_id` columns differ, as expected since those are computed by pipeline stages this loop doesn't touch).

---

## 12. Runtime and estimated GitHub Actions cost

- Live browser collection: ~90-95 seconds (49 click/wait iterations, ~1.2-2s settle time each, plus ~2-3s page load).
- WrapAPI fallback (when triggered): ~2 seconds, unchanged from before.
- The existing `ingest.yml` workflow has a 20-minute job timeout; this collector's ~95s addition is a small fraction of that budget, well within the existing `npm run collect` step's allowance alongside 5 other providers.
- No new paid service, no new external dependency — Chromium download is already part of the existing `@playwright/test` devDependency footprint; **GitHub Actions runners do not currently install Playwright's browser binaries** (confirmed: `ingest.yml` never calls `npx playwright install`), so **activating this collector in CI requires adding that install step** — flagged explicitly as a prerequisite for Phase 8, not yet done (see §14).

---

## 13. Production activation status

**Not activated.** Per the mission's explicit gating ("If and only if the controlled comparison is successful") and its git requirement ("Do not push directly to a shared branch until tests and the controlled comparison pass" — which passed — but production activation, i.e. Phase 8's workflow wiring and controlled ingestion trigger, was not authorized to proceed automatically without a checkpoint given the CI-environment prerequisite identified in §12).

All Phase 1-7 work is complete, committed, and passing:
- Branch: `feat/alpogo-full-scroll-collector`
- Commits: `45a1fb7` (implementation), `7899d0c` (Phase-7-driven fixes)
- **Not yet pushed to any shared/remote branch** — exists only in the local worktree `C:/projects/safari-alpogo-scroll`.

**Phase 8 (wiring into `ingest.yml`, triggering one controlled Alpogo-only ingestion, verifying no regressions) was intentionally not started.** Reason: `ingest.yml`'s `npm ci` step does not install Playwright's browser binaries (only the npm package, not the Chromium download) — the collector would fail with `browser_launch_failed` on its very first CI run, correctly triggering the WrapAPI fallback (so ingestion itself would not break), but the browser collector's benefit would never actually be realized in production until this is added. This is a small, well-understood, one-line addition (`npx playwright install --with-deps chromium` as a workflow step), but making an unrequested CI workflow change and then immediately triggering a real ingestion run against it crosses into exactly the kind of "shared system, hard to reverse" action this collaboration's standing principles ask to pause on — especially stacked on top of an already-large implementation loop.

---

## 14. Exact next command / action required

To proceed to Phase 8:

1. Review this report and the comparison artifact (`reports/21-alpogo-collector-comparison.json`).
2. Approve adding a Playwright-browser-install step to `.github/workflows/ingest.yml` (the one concrete, required change before the browser collector can succeed in CI rather than always falling back).
3. Once approved, push `feat/alpogo-full-scroll-collector` to `origin` (not directly to `dev` — as a reviewable branch/PR, or merged the same way Loop 2B's config change was, at the requester's discretion) and add the install step.
4. Trigger one controlled `workflow_dispatch` run with `providers=alpogo`, and verify per the mission's Phase 8 checklist: workflow succeeds, `collection_mode` in the logs reads `browser_full_scroll` (not `wrapapi_fallback`), event counts materially exceed the ~23-event baseline, Gustavo Chazarreta ingests if still live, no existing Alpogo event IDs change, no increase in failed upserts, no regression in merge-following behavior (already spot-checked via the existing test suite in this loop; a live post-ingestion check would still be prudent).

If instead the browser collector should first prove itself over more than one live comparison run (e.g., across a few days, to see natural catalog turnover), that is also a reasonable, smaller next step before touching CI at all.

---

## 15. Unresolved risks

- **CI browser-binary installation** (§12/§13) — the one concrete blocker to real production benefit; not yet addressed, flagged explicitly rather than silently worked around.
- **Runtime variance**: 49 iterations/~92s was this run's behavior; Alpogo's live catalog size is not under this collector's control and could grow, increasing runtime proportionally. The safety ceilings (200 iterations / 4 minutes) bound worst-case behavior, but a much larger catalog would mean a much longer collection step — worth monitoring after activation, not a blocker now.
- **The `www` vs. bare-domain CORS bug is Alpogo's own defect**, not something in this codebase's control — if Alpogo fixes it, or changes their pagination mechanism/markup entirely, this collector's selectors would need re-verification. This is an inherent, ongoing maintenance cost of any site-specific scraper, not unique to this implementation.
- **The single-segment-`lugar` venue-null behavior (§11, Defect 2 fix)** is a deliberate trade-off, not a permanent limitation — ~20% of browser-collected events currently have no venue, matching WrapAPI's own gap rather than closing it, specifically to preserve ID stability. A future, separate, explicitly-scoped loop could revisit this once a safer path to recovering these venue names (e.g., keying normalizeAlpogoEvent()'s id off the provider's own numeric event id instead of content-derived slugs) is deliberately designed — out of this loop's scope per its own explicit constraints ("do not change... the schema... unless required").
- **Two-defects-found-via-live-comparison is itself a signal**: unit tests with mocked data cannot substitute for live verification against a real, occasionally-surprising external site. Any future change to this collector should re-run the Phase 7 comparison, not rely on the existing test suite alone.

---

## Verdict

**ALPOGO FULL-SCROLL COLLECTOR READY — ACTIVATION REQUIRES APPROVAL**
