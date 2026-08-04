/**
 * Loop 2 — Unified Event Catalog: backend query-parsing tests.
 *
 * Run:  node --test test/events-catalog.test.mjs
 *
 * Tests the pure, DB-free helpers extracted from
 * src/api/handlers/events.js (parseListQuery, parseDateParam, escapeIlike,
 * isManualId, todayPartsInBuenosAires). These functions never call
 * getAdminClient(), so they're safe to import and exercise directly without
 * env vars or a live Supabase client — following the same pure-logic-test
 * pattern as test/venue-without-geo.test.mjs.
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseListQuery, parseDateParam, escapeIlike, isManualId, todayPartsInBuenosAires,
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
  test('search is trimmed', () => {
    assert.equal(parseListQuery({ search: '  rock  ' }).search, 'rock')
  })

  test('search is capped at 100 chars', () => {
    const long = 'a'.repeat(500)
    assert.equal(parseListQuery({ search: long }).search.length, 100)
  })

  test('provider/city are trimmed and length-capped', () => {
    assert.equal(parseListQuery({ provider: '  ticketmaster  ' }).provider, 'ticketmaster')
    assert.equal(parseListQuery({ city: '  Córdoba  ' }).city, 'Córdoba')
  })

  test('venue_id and status pass through trimmed', () => {
    assert.equal(parseListQuery({ venue_id: ' abc-123 ' }).venueId, 'abc-123')
    assert.equal(parseListQuery({ status: ' draft ' }).status, 'draft')
  })

  test('absent filters default to empty string, not undefined/null', () => {
    const r = parseListQuery({})
    assert.equal(r.search, '')
    assert.equal(r.provider, '')
    assert.equal(r.city, '')
    assert.equal(r.venueId, '')
    assert.equal(r.status, '')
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
// isManualId — provider-event read-only classification
// ---------------------------------------------------------------------------
describe('isManualId: manual-vs-provider classification', () => {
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
