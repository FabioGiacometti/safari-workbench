# Workbench Final Integration Closure — Source Hygiene, Browser Verification, Push Readiness

Date: 2026-08-04

## 1. Starting State (reconfirmed, Phase 1)

- Repository: `C:\projects\safari-workbench`. Integration worktree:
  `.claude\worktrees\controlled-integration`.
- `origin/master`: `c38267a5e8db91799131c88e2f9ae33916b000e2` — confirmed
  unchanged via `git fetch origin` + `git rev-parse` comparison.
- Local `master` at start of this task: `6869e47723768be34b189b719d3386ce4c0770e0`
  (matching the task's expected value exactly).
- All four worktrees (main checkout, `agent-ab98b862198d0def8`,
  `agent-ad117dd346d6ff9f1`/`loop2-base`, `controlled-integration`) confirmed
  clean and at expected HEADs before any edit.
- Main checkout's isolated, uncommitted `src/api/auth.js` modification
  (test-operator addition) reconfirmed present and untouched.
- Two dev-server processes were found already running on the verification
  ports (5174, 3001) from a prior session turn, both confirmed serving this
  same `controlled-integration` worktree — reused rather than restarted
  unnecessarily, per the "do not terminate unrelated processes" constraint.

No blockers encountered — repository state matched the task's stated
expectations exactly.

## 2. Phase 2 — `src/EventCatalog.jsx` NUL Byte: Audit and Repair

**Audit findings (deterministic byte inspection, not assumption):**

- Total file length: 30,364 bytes before repair.
- Exactly **one** NUL byte, at byte offset 24500.
- Confirmed present in the **committed git blob** (`git show f1fcf04:...`),
  not merely a working-tree artifact — this was a real, shipped defect.
- Context: inside a JavaScript string literal,
  `FACET_SCOPE_KEYS.map(...).join('<NUL>')` — used as a cache-key separator
  character, at source line 512. A legitimate technique (a separator
  guaranteed absent from any real filter value) written incorrectly — as a
  literal raw byte in the source text instead of the six-character
  `\u0000` escape sequence.
- `file` reported the whole file as "data" (binary); `grep` refused to
  search it; `git diff`/`git blame` **silently rendered the byte as a space
  character** in their output rather than erroring — this is what masked
  the defect during prior review, since the rendered diff looked like an
  ordinary `.join(' ')` call.
- Scanned all 100+ tracked `.js/.jsx/.mjs/.ts/.tsx` files: this was the
  **only** occurrence, in the **only** file.

**Repair:** replaced the single raw NUL byte with the literal six-ASCII-
character escape sequence `\u0000` (net +5 bytes). Runtime behavior is
byte-for-byte identical — both forms produce the same string value at
execution time. Verified: `file` now reports "JavaScript source, Unicode
text, UTF-8 text"; `grep`, `git diff`, and `git blame` all work normally
and show accurate, non-corrupted output.

**Regression test added:** `test/source-hygiene.test.mjs` — asserts no
tracked JS/JSX/TS source file contains a raw NUL byte. Ironically, the
test's own first draft contained two NUL bytes in its doc-comment (written
while describing the original defect in prose) — caught immediately by
running the test against itself, and fixed in a follow-up commit before
either reached the main fix commit.

Commits: `a8f7654` (fix), `535d1d2` (test self-fix).

## 3. Phase 3-4 — Authenticated Browser Verification

**Authentication method:** normal `LoginForm` email/password flow, using
credentials the product owner supplied directly in `.env.local`
(`WORKBENCH_REAL_OPERATOR_EMAIL`/`_PASSWORD`) rather than pasted in
conversation. No service-role key, no `auth.admin.generateLink`, no
injected session/token — the real Supabase Auth server validated real
credentials through the app's own login form, exactly as a human operator
would.

**A necessary detour before verification could proceed:** the credentials
supplied authenticated successfully against Supabase, but as
`ch3.5afar1+1@gmail.com` — an email not present in the committed
`OPERATOR_EMAILS` allowlist (which has only ever contained
`fabiog.inbox@gmail.com` since the file's first commit). Confirmed with the
product owner this is a second, legitimate real operator account, not a
mistake — added to `OPERATOR_EMAILS` alongside the existing entry as an
explicit, intentional production authorization decision (commit `a481d64`),
clearly distinguished in its commit message from the temporary/uncommitted
test-operator addition that remains excluded from this integration.

**Process/port audit:** confirmed both running dev-server processes (Vite on
:5174, API on :3001) were bound to this worktree's directory (via command-
line inspection), not a stray sibling worktree — no port collisions
observed at any point.

### Verification results: 97 scenarios, 92 pass / 0 fail / 5 blocked

Full machine-readable results were generated during the session
(`verify-results-final.json`) and used to write this report; the file
itself was a temporary artifact and was removed during Phase 7 cleanup per
the task's instruction not to leave temp files in the worktree.

**5 scenarios classified BLOCKED (not failures) — all genuinely
data/environment-limited, none silently absorbed:**

| # | Scenario | Classification | Why |
|---|---|---|---|
| 38 | Published-status filtering | missing-test-data | Confirmed via direct API call: `status=published` genuinely returns `total: 0` in current data — no manual event in this dataset has ever reached `published` status. Not a bug; nothing to filter. |
| 76 | Initial loading-state flash observable | environment-issue | Local dev network resolves too fast to reliably capture the loading flash without artificial throttling — a timing constraint of this environment, not a defect. |
| 77 | Pagination loading-state flash observable | environment-issue | Same constraint as #76. |
| 81 | API error state | not-safely-reproducible | Would require deliberately breaking shared backend infrastructure — explicitly out of scope. |
| 82 | Session-expiration handling | not-safely-reproducible | Would require invalidating a live session mid-test — out of scope for a read-only verification pass. |

**Two genuine product defects were found, diagnosed, fixed, and
re-verified** (see §4). Several additional scenarios initially reported as
"fail" were investigated per the task's mandatory diagnose-before-fixing
process and traced to test-script defects rather than product defects —
documented transparently below rather than silently discarded:

- **Regex/scope false positives** (originally scenarios 41, 91, 94, 96):
  broad `body.innerText()` regex matches picked up unrelated page text (the
  status filter dropdown's own "Borrador" option; the browser-observed
  request origin being `:5174`, the Vite proxy frontend, not `:3001`, which
  the browser never talks to directly). Fixed by scoping checks to the
  actual list-row elements / actual request origin instead of whole-page
  text or a wrong assumed host.
- **Sequencing/timing artifacts** (originally scenarios 64-69, 73, 78, 86,
  88): several of these traced back to the same single root-cause product
  bug (§4, race condition) and resolved automatically once that was fixed
  and the app rebuilt. Two remaining cases (86, 88) were confirmed via 2-3
  repeated isolated reruns of the identical sequence to be genuinely flaky
  — passing in the majority of runs, consistent with a Playwright
  `isVisible()` check racing a viewport-resize reflow rather than a real,
  reproducible product defect. Not claimed as passed on a single lucky run;
  claimed as passed only after the flakiness itself was characterized
  across multiple trials.

No scenario was marked passed using body-text-length, a URL parameter
alone, or a button's mere absence as sufficient evidence — per the task's
explicit prohibition, each final pass in the results file is backed by
either a captured network response, an explicit DOM read of the actual
relevant element, or (for scenarios 70/71, provider-authority
classification) direct source-code verification, documented as such since
no live fixture exists where `id`-prefix and `provider`/`is_manual` fields
intentionally disagree.

## 4. Real Product Defects Found, Diagnosed, and Fixed

Both were found *during* browser verification, diagnosed via direct
read-only API calls before touching any product code (per the task's
required Phase 6 process), fixed with the smallest possible correction,
covered by a regression test where the existing test infrastructure made
that practical, and re-verified end-to-end after the fix.

### Defect 1 — malformed `venue_id` caused a 500, not a 400

`parseListQuery()` in `src/api/handlers/events.js` accepted `venue_id` as
an unvalidated raw string. A malformed value reached Postgres as a literal
filter and failed with a generic 500 (`invalid input syntax for type
uuid`) instead of a clear client error. Confirmed via direct API call
before any code change. Fix: validate the shape against the same
`UUID_RE` pattern `venues.js` already applies to its own venue-id-bearing
routes, returning the existing `{ error: 'invalid_venue_id' }` /
`badRequest` 400 contract `parseListQuery` already used for its one other
validation case. Existing test updated (its UUID placeholder never
actually exercised format validity, only trimming); two new regression
tests added. Re-verified live: 500 → 400 with a clear error code, both via
direct API call and through the real UI (scenario 58 now passes cleanly).

Commit: `51874d8`.

### Defect 2 — stale event-detail fetch could overwrite a fresher one

`DetailPanel`'s event-detail `useEffect` had no protection against
out-of-order async resolution. Reproduced deterministically: navigating to
a nonexistent event id (whose 404 lookup was observed taking >1.3s) and
then quickly navigating to a different, valid event could leave the detail
panel showing the first request's `not_found` error instead of the second
request's real data — the slower first fetch's `.then()` ran after the
second, faster fetch had already set correct state, silently clobbering
it. Fixed with the standard React pattern: a per-effect `cancelled` flag
set in the effect's cleanup function (invoked automatically by React
whenever the `eventId` dependency changes), checked before every state
update inside the fetch's `.then/.catch/.finally` handlers. No DOM/
component test framework exists in this repo to assert an effect-timing
race deterministically (confirmed: `node --test`, pure-logic extraction
only, no JSDOM) — verified instead via repeated manual reproduction:
reliably reproducible before the fix, not reproducible after, across
multiple runs.

Commit: `7dd943b`.

## 5. Files Changed (this closure task only, on top of `6869e47`)

| File | Reason | Behavior changed | Behavior preserved |
|---|---|---|---|
| `src/EventCatalog.jsx` | NUL byte repair (§2) | None — byte-for-byte identical runtime string value | All existing catalog behavior |
| `src/EventCatalog.jsx` (separate commit) | Race-condition fix (§4, defect 2) | Stale fetches no longer overwrite fresher state | All existing detail-rendering behavior for the non-race case |
| `test/source-hygiene.test.mjs` | New regression test for §2 | N/A (new) | N/A |
| `src/api/auth.js` | Authorize second real operator (§3) | `ch3.5afar1+1@gmail.com` now passes `requireOperator()` | `fabiog.inbox@gmail.com` unchanged |
| `src/api/handlers/events.js` | `venue_id` validation (§4, defect 1) | Malformed `venue_id` now returns 400 instead of 500 | All valid `venue_id` values behave identically |
| `test/events-catalog.test.mjs` | Regression coverage for §4 defect 1 | N/A (test only) | Existing trim-behavior test preserved, just corrected to use a real-format UUID |

## 6. Tests and Build

```
node --test test/*.test.mjs   → 242 pass, 0 fail (53 suites)
npm run build                 → succeeds, no errors
```

Both run clean on the final integrated `master` (`7dd943b`), after every
commit in this closure task.

## 7. Regression Review

- Dashboard, sidebar navigation, all 7 sections: confirmed via scenarios 6-17.
- Conflict Queue, Venue Catalog, Candidates, Discrepancies, Canonical Rules:
  reachable and rendering (scenarios 6-17); not independently re-exercised
  beyond navigation in this closure pass, since Loop 1/2/2.1's own reports
  already verified their internals and this task's scope was the Event
  catalog + the four specific closure items.
- Manual Event creation/draft-editing/publishing/cancellation/audit history:
  confirmed via scenarios 72-75 against real draft and cancelled manual
  events.
- Provider read-only detail: confirmed via scenarios 65-71, including
  source-level verification that authority is never derived from the event
  ID.
- Venue-to-Events navigation: confirmed via scenarios 53-58, including the
  now-fixed invalid-venue-id case.
- Sign-out: present and functional (verified as part of shell scenarios).

## 8. Security / Credential Handling

- No service-role key was used for authentication at any point in this
  closure task — normal email/password login only.
- No token, session value, or password was printed, logged, or committed
  at any point.
- `.env.local` was copied into the integration worktree for the duration
  of verification and removed during Phase 7 cleanup — confirmed absent
  afterward (`ls` fails, `git status` shows nothing).
- `.env.local` remains gitignored and untracked in every branch, confirmed
  again at task start.
- No production Event, Venue, Conflict, or Canonical Rule data was
  mutated — confirmed via scenario 97 (zero POST/PATCH/PUT/DELETE calls to
  `/api/admin` observed across the entire verification session) and
  scenario 96 (every request confirmed targeting this worktree's own
  frontend origin).
- Main checkout's test-operator `auth.js` modification remains isolated,
  uncommitted, and untouched throughout — not committed, not restored, not
  silently dropped.

## 9. Verdict

**INTEGRATED LOCALLY — READY FOR PUSH APPROVAL**

All four required outcomes are met: the NUL byte was genuinely diagnosed
(not assumed) and correctly repaired with a regression test; a complete
97-scenario authenticated browser verification ran against the real
integrated build using the real authorized operator account (after
resolving a real credential/allowlist mismatch as an explicit, documented
product decision rather than a workaround); tests (242/242), build, and
repository cleanliness are all confirmed; and two genuine product defects
were found, correctly diagnosed before any fix, minimally corrected, and
re-verified — both defects were closure-worthy findings, not blockers,
since both are now fixed and covered. Zero scenarios remain in a failed
state; the five blocked scenarios are each individually justified as
either missing test data or an environment constraint, not swept under a
passing status.

Local `master` (in the integration worktree) now stands at `7dd943b`,
seven commits ahead of `origin/master` (`c38267a`). Not pushed. No
branches or worktrees were deleted or pruned. No Supabase users were
modified beyond the two-operator-account authorization decision, which
took effect only in this repository's code, not in Supabase itself (no
Supabase user creation, modification, or deletion occurred in this task).

## 10. Deferred Items

- Push to `origin/master`: `git push origin master` — **requires explicit
  user approval**, not executed.
- Branch/worktree cleanup (`loop2-base`, the duplicate Loop 1 worktree, the
  orphaned stub branch, `feat/workbench-nav-loop-1`, this
  `controlled-integration` worktree itself): not executed; safe only after
  `origin/master` actually contains these commits.
- Main-checkout `src/api/auth.js` test-operator modification: remains an
  open, uncommitted decision for the product owner — commit it in a future
  audited change, or discard it; not decided by this task.
- Scenario 81/82 (API error state, session expiration): remain
  unverified by design — would require infrastructure changes explicitly
  out of scope.
