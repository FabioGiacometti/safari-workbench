/**
 * UX loop 3 (filter chips) — Venue Catalog backend query-parsing tests.
 *
 * Run:  node --test test/venues-catalog-filters.test.mjs
 *
 * Tests the pure, DB-free helpers extracted from src/api/handlers/venues.js
 * (parseMultiValue, escapeIlike, buildIlikeOrExpr). Mirrors the same
 * pure-logic-test pattern events-catalog.test.mjs already uses — these
 * functions never call getAdminClient(), so no live Supabase client is
 * needed. list()/search() themselves stay untested at the unit level (same
 * as before this loop — they're exercised via live/browser verification).
 */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { parseMultiValue, escapeIlike, buildIlikeOrExpr } from '../src/api/handlers/venues.js'

describe('parseMultiValue (venues.js)', () => {
  test('a single value round-trips as a 1-element array', () => {
    assert.deepEqual(parseMultiValue('Córdoba', 10, 100), ['Córdoba'])
  })

  test('comma-joined values split into a trimmed, deduped array', () => {
    assert.deepEqual(parseMultiValue('Córdoba, Rosario ,Córdoba', 10, 100), ['Córdoba', 'Rosario'])
  })

  test('empty/absent input yields an empty array, never throws', () => {
    assert.deepEqual(parseMultiValue('', 10, 100), [])
    assert.deepEqual(parseMultiValue(null, 10, 100), [])
    assert.deepEqual(parseMultiValue(undefined, 10, 100), [])
  })

  test('respects maxItems and maxLen caps', () => {
    const many = Array.from({ length: 30 }, (_, i) => `city${i}`).join(',')
    assert.equal(parseMultiValue(many, 5, 100).length, 5)
    assert.equal(parseMultiValue('a'.repeat(500), 10, 20)[0].length, 20)
  })
})

describe('buildIlikeOrExpr (venues.js) — safe OR-within-dimension for partial-match search/city', () => {
  test('a single term builds one ilike clause', () => {
    assert.equal(buildIlikeOrExpr('city', ['Córdoba']), 'city.ilike.%Córdoba%')
  })

  test('multiple terms join with commas — OR within the dimension', () => {
    assert.equal(buildIlikeOrExpr('city', ['Córdoba', 'Rosario']), 'city.ilike.%Córdoba%,city.ilike.%Rosario%')
  })

  test('wildcard characters in a term are escaped so they match literally, not as patterns', () => {
    assert.equal(buildIlikeOrExpr('canonical_name', ['100%_off']), 'canonical_name.ilike.%100\\%\\_off%')
  })

  // Injection-safety regression: comma and parenthesis are the two
  // characters with syntactic meaning inside a PostgREST .or() filter
  // expression. A search/city term containing them must never be able to
  // inject an additional filter clause into the expression — see the
  // module's own comment on buildIlikeOrExpr for why .or() is used here at
  // all (needed for OR-within-dimension) despite conflicts.js's existing
  // "avoid .or() with user input" convention elsewhere in this codebase.
  test('comma and parenthesis in a term are stripped, not passed through — cannot inject additional filter clauses', () => {
    const malicious = 'x),status.eq.merged,(y'
    const expr = buildIlikeOrExpr('canonical_name', [malicious])
    assert.equal(expr, 'canonical_name.ilike.%xstatus.eq.mergedy%')
    assert.equal(expr.split(',').length, 1) // exactly one clause — no injected second clause
  })

  test('a malicious term mixed with a legitimate term still yields exactly two clauses, not more', () => {
    const expr = buildIlikeOrExpr('city', ['Córdoba', 'x),eq.merged,(y'])
    assert.equal(expr.split('),').length - 1 + (expr.match(/city\.ilike\./g)?.length ?? 0), expr.match(/city\.ilike\./g).length)
    assert.equal(expr.match(/city\.ilike\./g).length, 2)
  })
})

describe('escapeIlike (venues.js)', () => {
  test('escapes % and _ so they match literally', () => {
    assert.equal(escapeIlike('50% off'), '50\\% off')
    assert.equal(escapeIlike('under_score'), 'under\\_score')
  })

  test('leaves ordinary characters untouched', () => {
    assert.equal(escapeIlike('Teatro Real'), 'Teatro Real')
  })
})
