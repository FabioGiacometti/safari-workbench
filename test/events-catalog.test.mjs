/**
 * Loop 2 / 2.1 — Unified Event Catalog: backend query-parsing tests.
 *
 * Run:  node --test test/events-catalog.test.mjs
 *
 * Tests the pure, DB-free helpers extracted from
 * src/api/handlers/events.js (parseListQuery, parseDateParam, escapeIlike,
 * isManualId, isManualEvent, todayPartsInBuenosAires). These functions never
 * call getAdminClient(), so they're safe to import and exercise directly
 * without env vars or a live Supabase client — following the same
 * pure-logic-test pattern as test/venue-without-geo.test.mjs.
 *
 * Loop 2.1 additions: status-filter enum validation in parseListQuery, and
 * isManualEvent() — the explicit origin/authority classification that
 * replaced id-prefix-based classification in the UI and in get()/list().
 * Facet DISCOVERY (discoverProviderFacets/computeStatusFacets) is not
 * covered here — it requires a live Supabase client (skip-scan + count
 * queries) and is verified instead via the live authenticated browser run
 * documented in the Loop 2.1 report, consistent with how list()/get()'s own
 * live DB queries were never unit-tested in Loop 2 either.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseListQuery, parseDateParam, escapeIlike, isManualId, isManualEvent, todayPartsInBuenosAires,
  applySort, applySharedFilters,
} from '../src/api/handlers/events.js'

// ---------------------------------------------------------------------------
// parseListQuery — origin / manual-vs-provider filter
// ---------------------------------------------------------------------------
describe('parseListQuery: origin filter', () => {
  test('defaults to "all" when absent', () => {
    assert.equal(parseListQuery({}).origin, 'all')
  })

  test('accepts manual/provider/all', () => {
    assert.equal(parseListQuery({ origin: 'manual' }).origin, 'manual')
    assert.equal(parseListQuery({ origin: 'provider' }).origin, 'provider')
    assert.equal(parseListQuery({ origin: 'all' }).origin, 'all')
  })

  test('invalid origin value falls back to "all", never throws', () => {
    assert.equal(parseListQuery({ origin: 'bogus' }).origin, 'all')
    assert.equal(parseListQuery({ origin: '' }).origin, 'all')
    assert.equal(parseListQuery({ origin: null }).origin, 'all')
  })

  test('provider filter combined with origin=manual is rejected as invalid', () => {
    const r = parseListQuery({ origin: 'manual', provider: 'ticketmaster' })
    assert.equal(r.error, 'provider_filter_incompatible_with_manual_origin')
  })

  test('provider filter combined with origin=provider or origin=all is accepted', () => {
    assert.equal(parseListQuery({ origin: 'provider', provider: 'ticketmaster' }).error, undefined)
    assert.equal(parseListQuery({ origin: 'all', provider: 'ticketmaster' }).error, undefined)
  })
})

// ---------------------------------------------------------------------------
// parseListQuery — temporal / sort enums
// ---------------------------------------------------------------------------
describe('parseListQuery: temporal filter', () => {
  test('defaults to "upcoming"', () => {
    assert.equal(parseListQuery({}).temporal, 'upcoming')
  })

  test('accepts past/all/upcoming', () => {
    assert.equal(parseListQuery({ temporal: 'past' }).temporal, 'past')
    assert.equal(parseListQuery({ temporal: 'all' }).temporal, 'all')
    assert.equal(parseListQuery({ temporal: 'upcoming' }).temporal, 'upcoming')
  })

  test('invalid temporal value falls back to default', () => {
    assert.equal(parseListQuery({ temporal: 'yesterday' }).temporal, 'upcoming')
  })
})

describe('parseListQuery: sort', () => {
  test('defaults to date_asc', () => {
    assert.equal(parseListQuery({}).sort, 'date_asc')
  })

  test('accepts date_desc', () => {
    assert.equal(parseListQuery({ sort: 'date_desc' }).sort, 'date_desc')
  })

  test('invalid sort value falls back to date_asc', () => {
    assert.equal(parseListQuery({ sort: 'title_asc' }).sort, 'date_asc')
  })

  // Loop 1A — one asc/desc pair per sortable table column (§4).
  test('accepts every Loop 1A sort key', () => {
    for (const key of ['venue', 'city', 'provider', 'price', 'status']) {
      assert.equal(parseListQuery({ sort: `${key}_asc` }).sort, `${key}_asc`)
      assert.equal(parseListQuery({ sort: `${key}_desc` }).sort, `${key}_desc`)
    }
  })
})

// ---------------------------------------------------------------------------
// applySort — Loop 1A server-side sorting. Uses a fake query builder that
// records every .order() call (column + options) rather than a real
// Supabase client, mirroring the style of PostgREST query-shape assertions
// already used for filters elsewhere in this repo (see
// backend/test/queries.test.js's makeQueryBuilder in the sibling safari
// repo for the same pattern).
// ---------------------------------------------------------------------------
function fakeQuery() {
  const calls = []
  const q = { order: (col, opts) => { calls.push({ col, opts }); return q } }
  return { q, calls }
}

describe('applySort', () => {
  test('date_asc orders only by year/month/day/id ascending', () => {
    const { q, calls } = fakeQuery()
    applySort(q, 'date_asc')
    assert.deepEqual(calls.map(c => c.col), ['year', 'month', 'day', 'id'])
    assert.ok(calls.every(c => c.opts.ascending === true))
  })

  test('date_desc reverses the date columns but id stays a stable ascending tiebreaker', () => {
    const { q, calls } = fakeQuery()
    applySort(q, 'date_desc')
    const byCol = Object.fromEntries(calls.map(c => [c.col, c.opts.ascending]))
    assert.equal(byCol.year, false)
    assert.equal(byCol.month, false)
    assert.equal(byCol.day, false)
    assert.equal(byCol.id, true) // tiebreaker is never reversed
  })

  test('venue_asc orders by venue_name first, then falls through to date ascending as secondary key', () => {
    const { q, calls } = fakeQuery()
    applySort(q, 'venue_asc')
    assert.equal(calls[0].col, 'venue_name')
    assert.equal(calls[0].opts.ascending, true)
    assert.deepEqual(calls.slice(1).map(c => c.col), ['year', 'month', 'day', 'id'])
    assert.ok(calls.slice(1).every(c => c.opts.ascending === true)) // secondary date key unaffected by primary direction
  })

  test('price_desc puts null price_min last, not first', () => {
    const { q, calls } = fakeQuery()
    applySort(q, 'price_desc')
    assert.equal(calls[0].col, 'price_min')
    assert.equal(calls[0].opts.ascending, false)
    assert.equal(calls[0].opts.nullsFirst, false)
  })

  test('status_asc leaves nullsFirst unspecified (PostgREST default) since ascending nulls-last is already the desired order', () => {
    const { q, calls } = fakeQuery()
    applySort(q, 'status_asc')
    assert.equal(calls[0].col, 'status')
    assert.equal(calls[0].opts.nullsFirst, undefined)
  })

  test('every sort key ends with id ascending as the final tiebreaker', () => {
    for (const sort of ['date_asc', 'date_desc', 'venue_asc', 'city_desc', 'provider_asc', 'price_desc', 'status_asc']) {
      const { q, calls } = fakeQuery()
      applySort(q, sort)
      const last = calls[calls.length - 1]
      assert.equal(last.col, 'id')
      assert.equal(last.opts.ascending, true)
    }
  })
})

// ---------------------------------------------------------------------------
// applySharedFilters — UX loop 3 boolean semantics: different DIMENSIONS
// combine with AND (each is its own filter call on the same query builder,
// which Postgrest/Supabase AND-combines); multiple VALUES within one
// dimension combine with OR (.in() for provider/status, chained .ilike()
// via .or() is NOT used for search — see the module's own comment: multiple
// search terms use N separate .ilike() calls, which AND-combine, by design —
// "Título contains X AND Título contains Y", not OR).
// ---------------------------------------------------------------------------
function fakeFilterQuery() {
  const calls = []
  const q = {}
  for (const method of ['eq', 'neq', 'in', 'ilike', 'is', 'not', 'or', 'gt']) {
    q[method] = (...args) => { calls.push({ method, args }); return q }
  }
  return { q, calls }
}

describe('applySharedFilters: search — multiple terms combine with AND', () => {
  test('a single search term issues exactly one ilike(title) call', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: ['camilo'], provider: [], status: [] })
    const titleCalls = calls.filter(c => c.method === 'ilike' && c.args[0] === 'title')
    assert.equal(titleCalls.length, 1)
    assert.equal(titleCalls[0].args[1], '%camilo%')
  })

  test('two search terms issue two separate ilike(title) calls on the same query — AND semantics, not OR', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: ['camilo', 'nicolas'], provider: [], status: [] })
    const titleCalls = calls.filter(c => c.method === 'ilike' && c.args[0] === 'title')
    assert.equal(titleCalls.length, 2)
    assert.deepEqual(titleCalls.map(c => c.args[1]), ['%camilo%', '%nicolas%'])
  })

  test('an empty search array issues no ilike(title) call at all', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: [], status: [] })
    assert.equal(calls.filter(c => c.method === 'ilike' && c.args[0] === 'title').length, 0)
  })

  test('skip.search suppresses every search term, even with multiple terms present', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: ['camilo', 'nicolas'], provider: [], status: [] }, { search: true })
    assert.equal(calls.filter(c => c.method === 'ilike' && c.args[0] === 'title').length, 0)
  })
})

describe('applySharedFilters: provider/status — multiple values combine with OR', () => {
  test('a single provider value uses .eq (identical SQL to the pre-loop-3 single-value contract)', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: ['alpogo'], status: [] })
    assert.deepEqual(calls.find(c => c.method === 'eq' && c.args[0] === 'provider')?.args, ['provider', 'alpogo'])
    assert.equal(calls.some(c => c.method === 'in' && c.args[0] === 'provider'), false)
  })

  test('two provider values use one .in() call — OR within the dimension', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: ['alpogo', 'autoentrada'], status: [] })
    const inCall = calls.find(c => c.method === 'in' && c.args[0] === 'provider')
    assert.deepEqual(inCall?.args, ['provider', ['alpogo', 'autoentrada']])
    assert.equal(calls.some(c => c.method === 'eq' && c.args[0] === 'provider'), false)
  })

  test('a single status value "none" still uses .is(status, null), not .eq', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: [], status: ['none'] })
    assert.deepEqual(calls.find(c => c.method === 'is')?.args, ['status', null])
  })

  test('two status values use .in(), excluding the "none" sentinel (not expressible inside .in())', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: [], status: ['draft', 'published'] })
    const inCall = calls.find(c => c.method === 'in' && c.args[0] === 'status')
    assert.deepEqual(inCall?.args, ['status', ['draft', 'published']])
  })

  test('empty provider/status arrays issue no eq/in call for that dimension', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, { search: [], provider: [], status: [] })
    assert.equal(calls.some(c => c.args[0] === 'provider'), false)
    assert.equal(calls.some(c => c.args[0] === 'status'), false)
  })
})

describe('applySharedFilters: different dimensions combine with AND', () => {
  test('city (AND) + provider OR-set (2 values) + search AND-terms (2 terms) all apply simultaneously on one query', () => {
    const { q, calls } = fakeFilterQuery()
    applySharedFilters(q, {
      search: ['camilo', 'nicolas'],
      provider: ['alpogo', 'autoentrada'],
      status: [],
      city: 'Córdoba',
    })
    // Each dimension's own filter call(s) are present together — Postgrest/
    // Supabase AND-combines separate calls on the same query builder, so
    // their co-presence here IS the AND-across-dimensions contract.
    assert.equal(calls.filter(c => c.method === 'ilike' && c.args[0] === 'title').length, 2)
    assert.ok(calls.some(c => c.method === 'in' && c.args[0] === 'provider'))
    assert.ok(calls.some(c => c.method === 'ilike' && c.args[0] === 'city'))
  })
})

// ---------------------------------------------------------------------------
// parseListQuery — pagination boundaries
// ---------------------------------------------------------------------------
describe('parseListQuery: pagination boundaries', () => {
  test('default limit is 50, default offset is 0', () => {
    const r = parseListQuery({})
    assert.equal(r.limit, 50)
    assert.equal(r.offset, 0)
  })

  test('limit is clamped to the 200 maximum', () => {
    assert.equal(parseListQuery({ limit: '10000' }).limit, 200)
    assert.equal(parseListQuery({ limit: '201' }).limit, 200)
    assert.equal(parseListQuery({ limit: '200' }).limit, 200)
  })

  test('non-numeric or non-positive limit falls back to default', () => {
    assert.equal(parseListQuery({ limit: 'abc' }).limit, 50)
    assert.equal(parseListQuery({ limit: '0' }).limit, 50)
    assert.equal(parseListQuery({ limit: '-5' }).limit, 50)
  })

  test('negative offset falls back to 0', () => {
    assert.equal(parseListQuery({ offset: '-10' }).offset, 0)
  })

  test('non-numeric offset falls back to 0', () => {
    assert.equal(parseListQuery({ offset: 'abc' }).offset, 0)
  })

  test('valid limit/offset pass through unchanged', () => {
    const r = parseListQuery({ limit: '25', offset: '50' })
    assert.equal(r.limit, 25)
    assert.equal(r.offset, 50)
  })
})

// ---------------------------------------------------------------------------
// parseListQuery — search escaping / string filters
// ---------------------------------------------------------------------------
describe('parseListQuery: search and string filters', () => {
  // search/provider are now arrays (UX loop 3 — multiple values combine
  // within a dimension; see parseMultiValue). A single value round-trips as
  // a 1-element array — every pre-existing single-value caller/URL still
  // works, only the return shape changed from scalar to array.
  test('search is trimmed', () => {
    assert.deepEqual(parseListQuery({ search: '  rock  ' }).search, ['rock'])
  })

  test('search is capped at 100 chars per term', () => {
    const long = 'a'.repeat(500)
    assert.equal(parseListQuery({ search: long }).search[0].length, 100)
  })

  test('multiple comma-joined search terms are parsed as separate AND terms', () => {
    assert.deepEqual(parseListQuery({ search: 'camilo,nicolas' }).search, ['camilo', 'nicolas'])
  })

  test('provider is trimmed and length-capped; city is trimmed and length-capped', () => {
    assert.deepEqual(parseListQuery({ provider: '  ticketmaster  ' }).provider, ['ticketmaster'])
    assert.equal(parseListQuery({ city: '  Córdoba  ' }).city, 'Córdoba')
  })

  test('multiple comma-joined provider values are parsed as separate OR values', () => {
    assert.deepEqual(parseListQuery({ provider: 'alpogo,autoentrada' }).provider, ['alpogo', 'autoentrada'])
  })

  test('venue_id passes through trimmed', () => {
    assert.equal(parseListQuery({ venue_id: ' 616c57d9-c590-4f36-a562-312ecd539f74 ' }).venueId, '616c57d9-c590-4f36-a562-312ecd539f74')
  })

  // Regression test — integration-closure verification found that a
  // malformed venue_id reached Postgres as a raw filter value and failed
  // with a generic 500 ("invalid input syntax for type uuid") instead of a
  // clear client error. parseListQuery now validates the shape up front,
  // mirroring the UUID_RE check venues.js already applies to its own
  // venue-id-bearing routes.
  test('malformed venue_id is rejected before any DB round trip', () => {
    assert.deepEqual(parseListQuery({ venue_id: 'not-a-real-uuid' }), { error: 'invalid_venue_id' })
  })

  test('empty venue_id is not treated as malformed (filter simply not applied)', () => {
    assert.equal(parseListQuery({ venue_id: '' }).venueId, '')
    assert.equal(parseListQuery({}).venueId, '')
  })

  test('status is validated against the enum, not merely trimmed', () => {
    assert.deepEqual(parseListQuery({ status: ' draft ' }).status, ['draft'])
  })

  test('absent filters default to an empty array (search/provider/status) or empty string (city/venueId)', () => {
    const r = parseListQuery({})
    assert.deepEqual(r.search, [])
    assert.deepEqual(r.provider, [])
    assert.equal(r.city, '')
    assert.equal(r.venueId, '')
    assert.deepEqual(r.status, [])
  })
})

// ---------------------------------------------------------------------------
// parseListQuery — status filter (Loop 2.1 Correction 4)
// ---------------------------------------------------------------------------
describe('parseListQuery: status filter', () => {
  test('accepts every documented manual-lifecycle value', () => {
    assert.deepEqual(parseListQuery({ status: 'draft' }).status, ['draft'])
    assert.deepEqual(parseListQuery({ status: 'published' }).status, ['published'])
    assert.deepEqual(parseListQuery({ status: 'cancelled' }).status, ['cancelled'])
  })

  test('accepts "none" as the documented sentinel for NULL/unmanaged status', () => {
    assert.deepEqual(parseListQuery({ status: 'none' }).status, ['none'])
  })

  test('empty string means "no status filter", same as omitting the param', () => {
    assert.deepEqual(parseListQuery({ status: '' }).status, [])
    assert.deepEqual(parseListQuery({}).status, [])
  })

  test('an unrecognized status value is dropped (no filter), not passed through raw', () => {
    // Unlike origin/temporal/sort, an invalid status must not silently
    // coerce to some default that could narrow results unexpectedly — it is
    // simply not applied, exactly as if the param were absent.
    assert.deepEqual(parseListQuery({ status: 'archived' }).status, [])
    assert.deepEqual(parseListQuery({ status: 'bogus' }).status, [])
    assert.deepEqual(parseListQuery({ status: 'NULL' }).status, []) // case-sensitive, not the SQL keyword
  })

  test('a mix of valid and invalid comma-joined status values keeps only the valid ones', () => {
    assert.deepEqual(parseListQuery({ status: 'draft,bogus,published' }).status, ['draft', 'published'])
  })

  test('status combines with origin without cross-interference', () => {
    const manual = parseListQuery({ origin: 'manual', status: 'published' })
    assert.equal(manual.origin, 'manual')
    assert.deepEqual(manual.status, ['published'])

    const provider = parseListQuery({ origin: 'provider', status: 'none' })
    assert.equal(provider.origin, 'provider')
    assert.deepEqual(provider.status, ['none'])
  })

  test('status combines with provider filter (no incompatibility rule, unlike manual-origin+provider)', () => {
    const r = parseListQuery({ provider: 'ticketmaster', status: 'none' })
    assert.equal(r.error, undefined)
    assert.deepEqual(r.provider, ['ticketmaster'])
    assert.deepEqual(r.status, ['none'])
  })
})

describe('escapeIlike', () => {
  test('escapes % and _ so they are matched literally', () => {
    assert.equal(escapeIlike('50% off'), '50\\% off')
    assert.equal(escapeIlike('under_score'), 'under\\_score')
  })

  test('leaves ordinary characters untouched', () => {
    assert.equal(escapeIlike('Coldplay en Buenos Aires'), 'Coldplay en Buenos Aires')
  })

  test('a search containing both wildcards is fully escaped', () => {
    assert.equal(escapeIlike('100%_guaranteed'), '100\\%\\_guaranteed')
  })
})

// ---------------------------------------------------------------------------
// parseDateParam
// ---------------------------------------------------------------------------
describe('parseDateParam', () => {
  test('parses a valid YYYY-MM-DD date', () => {
    assert.deepEqual(parseDateParam('2026-08-15'), { y: 2026, m: 8, d: 15 })
  })

  test('rejects malformed strings without throwing', () => {
    assert.equal(parseDateParam('not-a-date'), null)
    assert.equal(parseDateParam('08/15/2026'), null)
    assert.equal(parseDateParam('2026-8-15'), null) // must be zero-padded
    assert.equal(parseDateParam(''), null)
  })

  test('rejects out-of-range month/day', () => {
    assert.equal(parseDateParam('2026-13-01'), null)
    assert.equal(parseDateParam('2026-01-32'), null)
    assert.equal(parseDateParam('2026-00-15'), null)
  })

  test('rejects non-string input', () => {
    assert.equal(parseDateParam(undefined), null)
    assert.equal(parseDateParam(null), null)
    assert.equal(parseDateParam(12345), null)
  })
})

describe('parseListQuery: date range', () => {
  test('valid date_from/date_to are parsed into {y,m,d}', () => {
    const r = parseListQuery({ date_from: '2026-08-01', date_to: '2026-08-31' })
    assert.deepEqual(r.dateFrom, { y: 2026, m: 8, d: 1 })
    assert.deepEqual(r.dateTo,   { y: 2026, m: 8, d: 31 })
  })

  test('invalid date_from/date_to fall back to null (filter simply not applied)', () => {
    const r = parseListQuery({ date_from: 'garbage', date_to: '2026/08/31' })
    assert.equal(r.dateFrom, null)
    assert.equal(r.dateTo, null)
  })
})

// ---------------------------------------------------------------------------
// isManualId — LEGACY route-level id-prefix check. Retained ONLY for the
// mutation routes (update/publish/cancel/audit), which reject any id not
// shaped like `manual-<uuid>` before even reading the row — a narrow "this
// route only speaks manual ids" guard, not an authority decision. Loop 2.1
// removed every OTHER use of this function (list/get/UI classification) in
// favor of isManualEvent() below, which is the actual authority contract.
// ---------------------------------------------------------------------------
describe('isManualId: legacy id-prefix check (route-level only, not authority)', () => {
  test('manual- prefixed ids are classified as manual', () => {
    assert.equal(isManualId('manual-abc123'), true)
  })

  test('opaque provider ids are classified as non-manual', () => {
    assert.equal(isManualId('tm-G5dIZ_6K9FSKe'), false)
    assert.equal(isManualId('alpogo-12345'), false)
  })

  test('non-string / empty input is classified as non-manual, never throws', () => {
    assert.equal(isManualId(undefined), false)
    assert.equal(isManualId(null), false)
    assert.equal(isManualId(''), false)
    assert.equal(isManualId(12345), false)
  })

  test('id merely containing "manual" but not prefixed is not classified as manual', () => {
    assert.equal(isManualId('not-manual-really'), false)
  })
})

// ---------------------------------------------------------------------------
// isManualEvent — Loop 2.1 Correction 3: the explicit, centralized origin/
// authority classification. list() and get() both attach `is_manual` to
// every event they return, derived from `provider === 'manual'` — NEVER from
// the id. This is the single source of truth the UI must consult; the
// mirror function in src/EventCatalog.jsx implements the identical priority
// order and must never diverge from this one.
// ---------------------------------------------------------------------------
describe('isManualEvent: explicit origin/authority classification', () => {
  test('is_manual=true classifies as manual, regardless of id shape', () => {
    assert.equal(isManualEvent({ id: 'manual-abc', is_manual: true, provider: 'manual' }), true)
    assert.equal(isManualEvent({ id: 'tm-xyz', is_manual: true, provider: 'manual' }), true) // nonstandard id, still manual
  })

  test('is_manual=false classifies as provider-managed, regardless of id shape', () => {
    assert.equal(isManualEvent({ id: 'tm-xyz', is_manual: false, provider: 'ticketmaster' }), false)
    assert.equal(isManualEvent({ id: 'manual-looking-id', is_manual: false, provider: 'ticketmaster' }), false) // manual-looking id, still provider
  })

  test('provider === "manual" classifies as manual when is_manual is absent', () => {
    assert.equal(isManualEvent({ id: 'whatever-id-123', provider: 'manual' }), true)
  })

  test('provider !== "manual" classifies as provider-managed when is_manual is absent', () => {
    assert.equal(isManualEvent({ id: 'manual-shaped-but-not', provider: 'ticketmaster' }), false)
    assert.equal(isManualEvent({ id: 'alpogo-123', provider: 'alpogo' }), false)
  })

  test('a provider event with a manual-looking id remains provider-managed (never editable)', () => {
    // The exact scenario the review flagged: id prefix must never override
    // the explicit provider field.
    assert.equal(isManualEvent({ id: 'manual-should-not-matter', provider: 'quality', is_manual: false }), false)
  })

  test('a manual event with a nonstandard id remains manual', () => {
    assert.equal(isManualEvent({ id: 'legacy-row-9', provider: 'manual', is_manual: true }), true)
  })

  test('missing origin (no is_manual, no provider) fails CLOSED to read-only', () => {
    assert.equal(isManualEvent({ id: 'manual-abc' }), false) // id alone is never sufficient
    assert.equal(isManualEvent({}), false)
  })

  test('null/undefined event fails closed, never throws', () => {
    assert.equal(isManualEvent(null), false)
    assert.equal(isManualEvent(undefined), false)
  })

  test('is_manual takes priority over provider when both are present and would disagree', () => {
    // Should never happen from a well-formed backend response, but the
    // priority order must be deterministic if it ever does.
    assert.equal(isManualEvent({ provider: 'manual', is_manual: false }), false)
    assert.equal(isManualEvent({ provider: 'ticketmaster', is_manual: true }), true)
  })
})

// ---------------------------------------------------------------------------
// todayPartsInBuenosAires — sanity check only (real-clock function)
// ---------------------------------------------------------------------------
describe('todayPartsInBuenosAires', () => {
  test('returns a plausible {y,m,d} shape', () => {
    const { y, m, d } = todayPartsInBuenosAires()
    assert.ok(y > 2020 && y < 2100)
    assert.ok(m >= 1 && m <= 12)
    assert.ok(d >= 1 && d <= 31)
  })
})
