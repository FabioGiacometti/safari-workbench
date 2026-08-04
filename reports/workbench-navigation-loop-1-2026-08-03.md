# Workbench Navigation Restructuring — Loop 1

Date: 2026-08-03
Scope: Information architecture, navigation, URL/state preservation, layout composition only. No event lifecycle, schema, pipeline, editorial-authority, or permissions changes.

## 1. Starting State

- Repository: `safari-workbench`, working in isolated git worktree at
  `C:\projects\safari-workbench\.claude\worktrees\agent-ab98b862198d0def8`
  (branch `worktree-agent-ab98b862198d0def8`).
- Starting commit: `c38267a5e8db91799131c88e2f9ae33916b000e2` ("Merge
  feat/events-source-url-extraction-meta: source_url + extraction_meta on
  events") — matches the handoff's stated ground truth exactly.
- Working-tree status at start: clean except pre-existing untracked noise
  (`.serena/`, `docs/`, `reports/`, `run_conflicts_matrix.mjs`,
  `supabase/.temp/`) — none of it touched.
- Current navigation mechanism (pre-refactor): a single `useState('conflicts')`
  called `activeSection` in `App.jsx`, no URL involvement at all. Refresh
  always landed on the Conflict Queue regardless of what the operator had
  open. Two structurally separate render branches (`venues`/`venues-catalog`/
  `discrepancies`/`crear-evento`/`reglas` vs. the `conflicts` fallback) each
  carried their own hand-duplicated row of `<TabButton>` elements. The one
  existing deep link (Conflicts → "Ver regla" → Reglas with a specific rule
  preselected) was wired via a second piece of ad hoc state
  (`rulesDeepLinkId`) with no URL representation — a refresh lost it.

## 2. Decisions

### Final sidebar structure

```
Inicio                          (dashboard)      — default landing
Eventos                         (crear-evento)   — renamed from "Crear Evento"
Venues
  Catálogo                      (venues-catalog)
  Candidatos y duplicados       (venues)
  Discrepancias                 (discrepancies)
Calidad de datos
  Conflictos                    (conflicts)
  Reglas canónicas              (reglas)
```

Internal section identifiers were **kept unchanged** (`venues`,
`venues-catalog`, `crear-evento`, `discrepancies`, `conflicts`, `reglas`) —
only labels and grouping changed, per the "don't rename identifiers merely
for aesthetic consistency" instruction. `dashboard` is the one genuinely new
identifier. No "Sources / Users / Settings / Artists / Organizers / Claims /
CRM" placeholders were added.

### URL-state mechanism

**Hash-based** (`#/section` or `#/reglas?rule=<id>`), implemented in
`src/nav-config.js`. Chosen over query params or a routing library because:

- It requires **zero changes** to `vite.config.js` or `vercel.json`. A hash
  is never sent to the server, so a hard refresh always re-serves
  `index.html` regardless of path — no SPA-fallback wiring needed on either
  the vite dev server or the Vercel rewrite rules.
- It was empirically confirmed that Vite's dev server *already* serves
  `index.html`'s transformed output for arbitrary unmatched paths (observed
  while building the browser-verification harness), which independently
  answers audit question 4 ("does real URL routing exist") — it doesn't, and
  a hash avoids depending on that fallback behavior at all.
- No routing library was added, per the constraint.

`src/nav-config.js` centralizes: valid section list + metadata (`SECTIONS`),
group definitions (`GROUPS`), `DEFAULT_SECTION`, `isValidSection`,
`resolveSection` (fallback-to-Dashboard), and `parseHash`/`buildHash`
(pure, no DOM dependency beyond the string itself — testable with plain
`node --test`, no JSDOM).

### Dashboard scope

Implemented (`src/Dashboard.jsx`) with three real, cheaply-countable tiles
and three link-only cards:

| Card | Backing call | Count source |
|---|---|---|
| Conflictos abiertos | `GET /conflicts` | `rows.length` (endpoint already scopes to active statuses only, unpaginated) |
| Candidatos pendientes | `GET /venue-candidates?status=pending` | `total` — exact Postgres count (`count: 'exact'`), independent of the returned page |
| Venues sin ciudad | `GET /venues?no_city=true&limit=1` | `total` — exact Postgres count; `limit=1` keeps the row payload minimal since only the count is used |
| Discrepancias | `GET /discrepancies` | **no number shown** — see omissions below |
| Eventos manuales | (none — link only) | **no number shown** — see omissions below |
| Reglas canónicas | (none — link only) | descriptive card, no count needed/available cheaply |

**Metrics deliberately omitted (and why):**

- **Open venue discrepancies count** — `discrepancies.list`
  (`src/api/handlers/discrepancies.js`) has no `total`/count field; it
  returns up to `MAX_LIMIT = 500` rows with no exact-count option. Showing
  `discrepancies.length` would either require fetching up to 500 rows just
  to produce a tile number (explicitly discouraged by the task) or would
  silently under-represent the true count once it exceeds 500. Card shows a
  description and links to the section instead of a number.
- **Recent manual events** — `events.list` (`src/api/handlers/events.js`)
  returns up to 100 rows (`.limit(100)`) with no `total` field and is not
  filtered to "recent" (it's the full manual-events list, ordered by date
  desc). A raw `events.length` capped at 100 would misrepresent itself as an
  exact total. Card shows a description and links to Eventos instead.
- **Recent editorial activity** — no cross-entity audit-read endpoint exists.
  `editorial_actions` is only exposed scoped to a single event id via
  `GET /:id/audit` (confirmed in `src/api/handlers/events.js`). Omitted
  entirely, consistent with the Audit-section deferral below — implementing
  it would require a new backend contract, out of scope for this loop.

No new backend endpoints, tables, or aggregation queries were added.

### Audit section

**Not added as a top-level sidebar item.** Verified: `venues.js`,
`candidates.js`, `discrepancies.js`, `conflicts.js`, and `rules.js` expose no
cross-entity audit read; the only audit read in the codebase is
`events.audit()` at `GET /api/admin/:id/audit`, scoped to one event id. Per
the task's explicit rule ("otherwise: keep audit history inside current
object detail views; omit the top-level Audit item; document it as
deferred"), audit history stays exactly where it already lived (inside
`EventDetail` in `EventCreateForm.jsx`, which was untouched) and a top-level
Audit item was not built. This is a real backend-scope gap, not a
navigation-design choice — building a genuine cross-entity audit view would
require a new query/endpoint and is explicitly deferred, not silently
dropped.

### Why no event-lifecycle/schema changes

Out of scope by direct instruction (both the task's implementation
constraints and the standing correction to the architecture audit's
roadmap). `EventCreateForm.jsx` was read in full and confirmed to already
contain list/detail/create/draft-edit/publish/cancel/audit-history
capability entirely internally (`view` state: `'list' | 'create' |
'detail'`) — the rename to "Eventos" is a navigation-label change only; the
component itself was not modified.

## 3. Files Changed

| File | Reason | Structural impact | Behavior preserved |
|---|---|---|---|
| `src/nav-config.js` (new) | Single source of truth for section/group metadata and URL (de)serialization | New pure module, no React/DOM dependency | N/A (new) |
| `src/Sidebar.jsx` (new) | Persistent sidebar UI, replaces both duplicated inline tab-bar blocks | New presentational component; receives `activeSection`/`onNavigate`/`session`/`onSignOut`/`collapsed` | Sign-out and operator-email display carried over verbatim from the old tab bar |
| `src/Dashboard.jsx` (new) | New default landing screen | New component; fetches 3 endpoints already used elsewhere in the app, no new backend surface | N/A (new capability, additive only) |
| `src/App.jsx` (modified) | Replace `activeSection` flat `useState` + duplicated tab markup with hash-synced navigation + shared `AppShell` | Added `goToSection`, `hashchange` listener, initial-hash-seed effect, `AppShell` wrapper component; removed the now-dead `TabButton` component; both former render branches (flat-panel vs. two-panel Conflict Queue) now share one `AppShell` instead of each owning its own tab-bar markup | All existing screen mounts (`VenueCandidates`, `VenueCatalog`, `VenueDiscrepancies`, `RulesScreen`, `EventCreateForm`, the two-panel Conflict Queue with trust-tier filters/batch mode/keyboard nav) are unchanged in props/usage — only their outer chrome changed from an inline tab row to the shared `Sidebar` |
| `test/nav-config.test.mjs` (new) | Unit coverage for the new pure nav logic | 25 new tests across 5 suites | N/A (new) |
| `package.json` / `package-lock.json` (modified) | Added `@playwright/test` devDependency (explicitly sanctioned by the task for browser verification) and a `"test"` npm script (`node --test test/*.test.mjs`) | Tooling only | No runtime behavior change |

No changes to: `src/main.jsx` (auth gate untouched — verified no diff after a
temporary local-only bypass used for verification was fully reverted), any
`src/api/**` handler or router, any Supabase migration, `vercel.json`,
`vite.config.js`, or any of `VenueCandidates.jsx` / `VenueCatalog.jsx` /
`VenueDiscrepancies.jsx` / `RulesScreen.jsx` / `EventCreateForm.jsx`.

## 4. Verification

### Commands executed

```
node --test test/*.test.mjs     → 141 pass, 0 fail (39 suites; 116 pre-existing + 25 new)
npm run build                   → vite build succeeds, 88 modules, no errors
```

Lint: **no lint tooling configured** in this repo (no `.eslintrc*` /
`eslint.config.*` found) — confirmed again during this loop; not fabricated.

### Browser verification

Real Supabase operator credentials (`fabiog.inbox@gmail.com`) were **not
available** in this environment (`.env.local` does not exist and is
git-ignored; no test/mock-auth mechanism exists anywhere in `LoginForm.jsx`,
`main.jsx`, or any doc/README). This blocks a fully authenticated,
real-data browser pass. Consistent with the task's instructions for this
case, I did **not** bypass real authentication in the shipped code, and
verified everything reachable without it:

1. Installed `@playwright/test` + Chromium (explicitly permitted) since it
   allowed meaningfully more verification than static reading alone.
2. **Unauthenticated login screen** (real worktree code, both viewports):
   renders correctly, `Safari Workbench` heading + email/password fields +
   Sign in button present, zero console errors, zero page errors, no
   horizontal overflow at 480px width.
3. **Authenticated shell**, verified by temporarily patching `src/main.jsx`
   with a `?__verify=1`-gated bypass that rendered `<App>` with a synthetic
   `{ user: { email: 'verify@example.com' } }` session object (no real
   Supabase call involved) — this is the only way to exercise the shell's
   own logic without real credentials, since it is what's gated behind
   login. The patch was fully reverted (`git diff src/main.jsx` shows no
   changes) before finishing; it never reached the commit.
   - Sidebar renders with all 7 items (`nav-dashboard`, `nav-crear-evento`,
     `nav-venues-catalog`, `nav-venues`, `nav-discrepancies`,
     `nav-conflicts`, `nav-reglas`) and correct grouping under Venues /
     Calidad de datos.
   - Initial hash on first load: `#/dashboard` — **Dashboard confirmed as
     default landing section**.
   - Every sidebar item click updates `activeSection` and the URL hash to
     the corresponding value.
   - Browser **back/forward** correctly step through the section history
     (`goBack`/`goBack`/`goForward` produced the expected hash sequence).
   - **Refresh preserves section**: navigated to `venues-catalog`, reloaded,
     hash and active section matched exactly before/after.
   - **Invalid hash fallback**: manually set `#/not-a-real-section`,
     reloaded → Dashboard rendered (safe fallback confirmed live, not just
     unit-tested).
   - **Narrow viewport (480px)**: sidebar collapses to a 56px icon rail via
     its own toggle button; `document.body.scrollWidth` equaled the viewport
     width (no shell-induced horizontal scroll); sidebar remained clickable/
     accessible in collapsed form.
   - **Sign-out control present** (`data-testid="sign-out"`) in both
     expanded and collapsed states.
   - Zero `pageerror` events (no crashes/exceptions) across the entire
     click-through sequence.
   - 12 `console.error` entries were observed, **all** `401 Unauthorized`
     from `/api/admin/*` calls — expected and correct, since the synthetic
     session carries no real bearer token and no `dev-api-server.mjs` /
     Supabase service-role credentials were available. This is a byproduct
     of the credential gap, not a defect in the navigation code.
4. Screenshots were captured during this pass (login desktop/narrow,
   dashboard shell, Reglas active-state, narrow collapsed sidebar) and
   visually reviewed, then deleted along with the throwaway verify scripts
   (`verify-nav.mjs`, `verify-shell.mjs`, `verify-debug.mjs`) — none were
   committed; they were local-only scratch artifacts for this verification
   pass, consistent with not adding speculative test infrastructure to the
   repo.

**What remains unverified**: real authenticated behavior against live
Supabase data — actual Conflict Queue content, actual Venue Catalog
list/detail with real rows, actual batch-mode eligibility computation,
actual Canonical Rules deep-link content with a real rule id, actual
EventCreateForm publish/cancel against real events. All of these paths were
read in source and their props/usage were confirmed unchanged by this
refactor (same components, same props, same API calls), but **that is
static/code-level confirmation, not a live-data browser confirmation**. This
is the stated auth blocker requested to be surfaced explicitly: **loop is
not fully browser-verified against a real authenticated session** — that
piece remains open pending real operator credentials.

## 5. Regression Review

| Area | Status |
|---|---|
| Conflict workflow (two-panel layout, trust-tier filters, batch mode, keyboard nav, sample events, rule history, all 6 resolution actions) | Code unchanged — `ClusterDetail`, `ConflictResolutionPanel`, `ClusterItem`, filter/batch state and handlers were not touched, only their outer chrome (tab bar → sidebar) changed. Not live-data verified (see auth blocker). |
| Venue Catalog | `<VenueCatalog />` mounted identically (zero props, unchanged); only reachable via sidebar now instead of a tab. Not live-data verified. |
| Candidate queue (global, cross-venue, batch approve+merge) | `<VenueCandidates />` mounted identically; task's explicit requirement that this stays a global queue (not scoped to a selected venue) required no code change since the component was already global and self-contained. Not live-data verified. |
| Discrepancies | `<VenueDiscrepancies />` mounted identically. Not live-data verified. |
| Manual event authoring (list/detail/create/publish/cancel/audit) | `EventCreateForm.jsx` untouched; only the sidebar label changed ("Crear Evento" → "Eventos"). Not live-data verified. |
| Canonical Rules | `RulesScreen` mounted with `apiFetch`/`initialRuleId` as before; added a `key={rulesDeepLinkId ?? 'no-deep-link'}` so a second "Ver regla" click on a different rule properly remounts and reseeds `selectedId` (RulesScreen only reads `initialRuleId` via `useState` at mount — it does not react to prop changes — so without the `key` a second deep link while already on Reglas would silently fail to reselect; this was verified against `RulesScreen.jsx:565-570` and is a **fix**, not a regression, relative to the old code, since the old code always fully unmounted/remounted Reglas anyway on the `setActiveSection` transition). |
| Deep links ("Ver regla") | `onNavigateToRule` now calls `goToSection('reglas', ruleId)`, which updates both React state and the URL hash (`#/reglas?rule=<id>`) — strictly more capable than before (previously not URL-representable at all). Live-clicked in the synthetic-session harness up to the point of hash correctness; full behavior with a real rule id not live-verified. |
| Sign-out | Present and wired identically (`onSignOut` passed straight through to `Sidebar`); confirmed present in both sidebar states during browser verification. |

**One incidental, non-breaking behavior change found and accepted**: the
top-level conflicts-list `useEffect` in `App.jsx` (fetches `conflicts` +
`geo-entities` unconditionally on mount) still gates a global
`loading`/`error` early return exactly as before. Previously, an error here
blocked the **entire app** with no navigation visible at all. Now that early
return renders inside `AppShell`, so the sidebar (and thus navigation to
other sections) stays reachable even if that fetch fails. This is a
byproduct of shell extraction, not a deliberate behavior change, and it
strictly improves robustness rather than removing any capability — flagged
here for transparency rather than silently absorbed.

## 6. Deferred Work

- **Loop 2 — Unified Event Catalog (read-only)**: manual and provider events
  in one list; filters; search; venue; source; date; status. No
  provider-event editing.
- **Loop 3A — Manual Event Lifecycle**: edit published manual events;
  correct venue; hide; archive; restore; soft delete; stronger
  history/validation.
- **Loop 3B — Provider Event Editorialization**: field-level overrides;
  provider-vs-editor authority; re-ingestion durability; revert-to-provider;
  resolved public projection. **Requires a joint audit of Workbench and the
  real pipeline repository before implementation** — explicitly not
  scoped or estimated here.
- **Top-level Audit screen**: deferred pending a genuine cross-entity
  audit-read backend contract (none exists today beyond the
  single-event-scoped `GET /:id/audit`).
- **Dashboard: open-discrepancies count, recent-manual-events count, recent
  editorial-activity feed**: deferred pending either an efficient
  count-capable endpoint or a cross-entity audit read (see Section 2 for
  full reasoning per metric).
- **Full authenticated browser verification against live Supabase data**:
  open, blocked on operator credentials not being available in this
  environment.
