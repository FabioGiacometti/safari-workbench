import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SECTION, SECTIONS, GROUPS,
  isValidSection, resolveSection, sectionMeta, groupMeta,
  parseHash, buildHash,
  rememberSectionQuery, recallSectionQuery, resolveHashForSection,
} from '../src/nav-config.js'

describe('nav-config: static structure', () => {
  test('DEFAULT_SECTION is dashboard', () => {
    assert.equal(DEFAULT_SECTION, 'dashboard')
  })

  test('every group item references a real section id', () => {
    const ids = new Set(SECTIONS.map(s => s.id))
    for (const g of GROUPS) {
      for (const itemId of g.items) {
        assert.ok(ids.has(itemId), `group ${g.id} references unknown section ${itemId}`)
      }
    }
  })

  test('every non-top-level section belongs to a real group', () => {
    const groupIds = new Set(GROUPS.map(g => g.id))
    for (const s of SECTIONS) {
      if (s.topLevel) continue
      assert.ok(groupIds.has(s.group), `section ${s.id} has unknown group ${s.group}`)
    }
  })

  test('all existing section identifiers preserved (no renames)', () => {
    // Task requirement: don't rename internal identifiers merely for
    // aesthetic consistency — this pins the exact ids that existed pre-refactor.
    const ids = SECTIONS.map(s => s.id).sort()
    assert.deepEqual(ids, [
      'conflicts', 'crear-evento', 'dashboard', 'discrepancies',
      'reglas', 'venues', 'venues-catalog',
    ].sort())
  })
})

describe('nav-config: isValidSection / resolveSection', () => {
  test('valid ids pass', () => {
    for (const s of SECTIONS) assert.equal(isValidSection(s.id), true)
  })

  test('unknown ids fail', () => {
    assert.equal(isValidSection('nonexistent'), false)
    assert.equal(isValidSection(''), false)
    assert.equal(isValidSection(undefined), false)
    assert.equal(isValidSection(null), false)
    assert.equal(isValidSection(123), false)
  })

  test('resolveSection falls back to dashboard for invalid input', () => {
    assert.equal(resolveSection('bogus'), DEFAULT_SECTION)
    assert.equal(resolveSection(''), DEFAULT_SECTION)
    assert.equal(resolveSection(undefined), DEFAULT_SECTION)
    assert.equal(resolveSection(null), DEFAULT_SECTION)
  })

  test('resolveSection passes through valid ids unchanged', () => {
    assert.equal(resolveSection('conflicts'), 'conflicts')
    assert.equal(resolveSection('venues'), 'venues')
  })
})

describe('nav-config: sectionMeta / groupMeta', () => {
  test('sectionMeta returns metadata for a known id', () => {
    const m = sectionMeta('venues')
    assert.equal(m.label, 'Candidatos y duplicados')
    assert.equal(m.group, 'venues')
  })

  test('sectionMeta returns null for unknown id', () => {
    assert.equal(sectionMeta('bogus'), null)
  })

  test('groupMeta returns metadata for a known group', () => {
    const g = groupMeta('data-quality')
    assert.equal(g.label, 'Calidad de datos')
    assert.deepEqual(g.items, ['conflicts', 'reglas'])
  })

  test('groupMeta returns null for unknown group', () => {
    assert.equal(groupMeta('bogus'), null)
  })
})

// parseHash now always returns a fully-populated `eventCatalog` object
// (defaults applied) alongside { section, ruleId } — see nav-config.js for
// the contract. This is the default shape for any hash that doesn't set
// Event-catalog query params. provider/status/sort added in Loop 2.1;
// visibility added in Loop 1 (Event Administration).
const DEFAULT_EVENT_CATALOG = {
  venue: null, event: null, search: '', origin: 'all', provider: null, status: null, visibility: 'all',
  temporal: 'upcoming', date_from: '', date_to: '', sort: 'date_asc',
}

// Loop 1A (nav-state loop) — venues-catalog and reglas gained the same
// fully-populated-object contract eventCatalog already had.
const DEFAULT_VENUE_CATALOG = {
  search: '', city: '', status: 'active', noCity: false, drift: false, order: 'events', venue: null, page: 0,
}
const DEFAULT_RULES_SCREEN = {
  q: '', provider: '', scope: '', status: 'active', page: 0, rule: null,
}

// Every parseHash() result now carries eventCatalog/venueCatalog/rulesScreen
// together, always fully populated regardless of which section is active.
function withDefaults(section, ruleId) {
  return { section, ruleId, eventCatalog: DEFAULT_EVENT_CATALOG, venueCatalog: DEFAULT_VENUE_CATALOG, rulesScreen: { ...DEFAULT_RULES_SCREEN, rule: ruleId } }
}

describe('nav-config: parseHash', () => {
  test('empty/missing hash resolves to default section', () => {
    assert.deepEqual(parseHash(''), withDefaults(DEFAULT_SECTION, null))
    assert.deepEqual(parseHash(undefined), withDefaults(DEFAULT_SECTION, null))
    assert.deepEqual(parseHash(null), withDefaults(DEFAULT_SECTION, null))
    assert.deepEqual(parseHash('#'), withDefaults(DEFAULT_SECTION, null))
    assert.deepEqual(parseHash('#/'), withDefaults(DEFAULT_SECTION, null))
  })

  test('parses a plain section hash', () => {
    assert.deepEqual(parseHash('#/conflicts'), withDefaults('conflicts', null))
    assert.deepEqual(parseHash('#/venues-catalog'), withDefaults('venues-catalog', null))
  })

  test('parses hash without leading slash defensively', () => {
    assert.deepEqual(parseHash('#conflicts'), withDefaults('conflicts', null))
  })

  test('invalid section in hash falls back to dashboard', () => {
    assert.deepEqual(parseHash('#/not-a-real-section'), withDefaults(DEFAULT_SECTION, null))
  })

  test('parses rule deep link query param', () => {
    assert.deepEqual(parseHash('#/reglas?rule=42'), withDefaults('reglas', '42'))
  })

  test('rule param ignored on sections other than reglas (still parsed, harmless)', () => {
    // parseHash itself is permissive; it's buildHash / the consumer's job to
    // only honor ruleId when section === 'reglas'.
    assert.deepEqual(parseHash('#/conflicts?rule=42'), withDefaults('conflicts', '42'))
  })

  test('missing rule value yields null ruleId', () => {
    assert.deepEqual(parseHash('#/reglas?rule='), withDefaults('reglas', null))
    assert.deepEqual(parseHash('#/reglas'), withDefaults('reglas', null))
  })
})

describe('nav-config: parseHash — Event catalog state (crear-evento)', () => {
  test('no query params yields all defaults', () => {
    assert.deepEqual(parseHash('#/crear-evento').eventCatalog, DEFAULT_EVENT_CATALOG)
  })

  test('parses venue filter deep link', () => {
    const { eventCatalog } = parseHash('#/crear-evento?venue=abc-123')
    assert.equal(eventCatalog.venue, 'abc-123')
  })

  test('parses origin filter, validating against allowed values', () => {
    assert.equal(parseHash('#/crear-evento?origin=manual').eventCatalog.origin, 'manual')
    assert.equal(parseHash('#/crear-evento?origin=provider').eventCatalog.origin, 'provider')
    assert.equal(parseHash('#/crear-evento?origin=all').eventCatalog.origin, 'all')
  })

  test('invalid origin value falls back to default (all)', () => {
    assert.equal(parseHash('#/crear-evento?origin=bogus').eventCatalog.origin, 'all')
  })

  test('parses temporal filter, validating against allowed values', () => {
    assert.equal(parseHash('#/crear-evento?temporal=past').eventCatalog.temporal, 'past')
    assert.equal(parseHash('#/crear-evento?temporal=all').eventCatalog.temporal, 'all')
  })

  test('invalid temporal value falls back to default (upcoming)', () => {
    assert.equal(parseHash('#/crear-evento?temporal=bogus').eventCatalog.temporal, 'upcoming')
  })

  test('parses search query, preserving encoded characters', () => {
    const { eventCatalog } = parseHash('#/crear-evento?search=rock%20en%20vivo')
    assert.equal(eventCatalog.search, 'rock en vivo')
  })

  test('parses selected event id', () => {
    assert.equal(parseHash('#/crear-evento?event=manual-abc').eventCatalog.event, 'manual-abc')
    assert.equal(parseHash('#/crear-evento?event=tm-G5dIZ_6K9FSKe').eventCatalog.event, 'tm-G5dIZ_6K9FSKe')
  })

  test('parses valid date_from/date_to', () => {
    const { eventCatalog } = parseHash('#/crear-evento?date_from=2026-08-01&date_to=2026-08-31')
    assert.equal(eventCatalog.date_from, '2026-08-01')
    assert.equal(eventCatalog.date_to, '2026-08-31')
  })

  test('malformed date params are dropped, not passed through', () => {
    const { eventCatalog } = parseHash('#/crear-evento?date_from=not-a-date&date_to=08/01/2026')
    assert.equal(eventCatalog.date_from, '')
    assert.equal(eventCatalog.date_to, '')
  })

  test('parses multiple params together', () => {
    const { eventCatalog } = parseHash('#/crear-evento?venue=v1&origin=provider&search=jazz&temporal=all')
    assert.deepEqual(eventCatalog, {
      venue: 'v1', event: null, search: 'jazz', origin: 'provider', provider: null, status: null, visibility: 'all',
      temporal: 'all', date_from: '', date_to: '', sort: 'date_asc',
    })
  })

  test('eventCatalog is populated with defaults even on non-crear-evento sections (harmless)', () => {
    assert.deepEqual(parseHash('#/dashboard').eventCatalog, DEFAULT_EVENT_CATALOG)
  })

  test('rule param on crear-evento hash does not affect eventCatalog parsing', () => {
    const { eventCatalog, ruleId } = parseHash('#/crear-evento?venue=v1&rule=99')
    assert.equal(eventCatalog.venue, 'v1')
    assert.equal(ruleId, '99') // parsed but meaningless outside 'reglas' — consumer's job to ignore
  })

  // ── Loop 2.1: provider / status / sort persistence ──────────────────────

  test('parses provider filter', () => {
    assert.equal(parseHash('#/crear-evento?provider=ticketmaster').eventCatalog.provider, 'ticketmaster')
  })

  test('provider is not validated against a fixed enum (backend/pipeline-owned vocabulary)', () => {
    // nav-config.js must not hardcode the provider list — any non-empty
    // string is syntactically accepted; the backend decides if it matches.
    assert.equal(parseHash('#/crear-evento?provider=some_future_provider').eventCatalog.provider, 'some_future_provider')
  })

  test('empty provider param yields null, not empty string', () => {
    assert.equal(parseHash('#/crear-evento?provider=').eventCatalog.provider, null)
  })

  test('missing provider param yields null', () => {
    assert.equal(parseHash('#/crear-evento').eventCatalog.provider, null)
  })

  test('parses status filter, validating against the known enum', () => {
    assert.equal(parseHash('#/crear-evento?status=draft').eventCatalog.status, 'draft')
    assert.equal(parseHash('#/crear-evento?status=published').eventCatalog.status, 'published')
    assert.equal(parseHash('#/crear-evento?status=cancelled').eventCatalog.status, 'cancelled')
    assert.equal(parseHash('#/crear-evento?status=none').eventCatalog.status, 'none')
  })

  test('invalid status value falls back to null (no filter), never throws', () => {
    assert.equal(parseHash('#/crear-evento?status=bogus').eventCatalog.status, null)
    assert.equal(parseHash('#/crear-evento?status=').eventCatalog.status, null)
  })

  test('parses sort, validating against the known enum', () => {
    assert.equal(parseHash('#/crear-evento?sort=date_desc').eventCatalog.sort, 'date_desc')
    assert.equal(parseHash('#/crear-evento?sort=date_asc').eventCatalog.sort, 'date_asc')
  })

  test('invalid sort value falls back to date_asc', () => {
    assert.equal(parseHash('#/crear-evento?sort=title_asc').eventCatalog.sort, 'date_asc')
    assert.equal(parseHash('#/crear-evento?sort=').eventCatalog.sort, 'date_asc')
  })

  // Loop 1A — table column sorting adds one asc/desc pair per sortable column.
  test('accepts every Loop 1A column sort key', () => {
    for (const key of ['venue', 'city', 'provider', 'price', 'status']) {
      assert.equal(parseHash(`#/crear-evento?sort=${key}_asc`).eventCatalog.sort, `${key}_asc`)
      assert.equal(parseHash(`#/crear-evento?sort=${key}_desc`).eventCatalog.sort, `${key}_desc`)
    }
  })

  test('combined provider+status+sort parse together correctly', () => {
    const { eventCatalog } = parseHash('#/crear-evento?origin=provider&provider=ticketmaster&status=none&sort=date_desc')
    assert.equal(eventCatalog.origin, 'provider')
    assert.equal(eventCatalog.provider, 'ticketmaster')
    assert.equal(eventCatalog.status, 'none')
    assert.equal(eventCatalog.sort, 'date_desc')
  })

  test('older Event URLs without provider/status/sort remain backward compatible', () => {
    // A URL built before Loop 2.1 (or bookmarked/shared before this change)
    // has no provider/status/sort params at all — must parse to the same
    // defaults as an explicit omission, never throw or misparse.
    const { eventCatalog } = parseHash('#/crear-evento?venue=v1&origin=manual&search=rock')
    assert.equal(eventCatalog.provider, null)
    assert.equal(eventCatalog.status, null)
    assert.equal(eventCatalog.sort, 'date_asc')
    assert.equal(eventCatalog.venue, 'v1')
    assert.equal(eventCatalog.origin, 'manual')
    assert.equal(eventCatalog.search, 'rock')
  })
})

describe('nav-config: buildHash', () => {
  test('builds a plain section hash', () => {
    assert.equal(buildHash('conflicts'), '#/conflicts')
    assert.equal(buildHash('dashboard'), '#/dashboard')
  })

  test('builds a reglas hash with rule id', () => {
    assert.equal(buildHash('reglas', '42'), '#/reglas?rule=42')
  })

  test('reglas without ruleId omits query', () => {
    assert.equal(buildHash('reglas', null), '#/reglas')
    assert.equal(buildHash('reglas'), '#/reglas')
  })

  test('ruleId ignored on non-reglas sections', () => {
    assert.equal(buildHash('conflicts', '42'), '#/conflicts')
  })

  test('invalid section falls back to dashboard', () => {
    assert.equal(buildHash('bogus'), '#/dashboard')
  })

  test('round-trips through parseHash', () => {
    const hash = buildHash('reglas', '99')
    assert.deepEqual(parseHash(hash), withDefaults('reglas', '99'))
  })
})

describe('nav-config: buildHash — Event catalog state (crear-evento)', () => {
  test('all-default eventCatalog produces a bare section hash', () => {
    assert.equal(buildHash('crear-evento', null, DEFAULT_EVENT_CATALOG), '#/crear-evento')
  })

  test('omitting eventCatalog entirely produces a bare section hash', () => {
    assert.equal(buildHash('crear-evento'), '#/crear-evento')
  })

  test('venue filter is serialized', () => {
    assert.equal(buildHash('crear-evento', null, { venue: 'v1' }), '#/crear-evento?venue=v1')
  })

  test('origin filter is serialized only when non-default', () => {
    assert.equal(buildHash('crear-evento', null, { origin: 'manual' }), '#/crear-evento?origin=manual')
    assert.equal(buildHash('crear-evento', null, { origin: 'all' }), '#/crear-evento')
  })

  test('search is URL-encoded', () => {
    const hash = buildHash('crear-evento', null, { search: 'rock en vivo' })
    assert.equal(hash, '#/crear-evento?search=rock+en+vivo')
  })

  test('selected event id is serialized', () => {
    assert.equal(buildHash('crear-evento', null, { event: 'manual-abc' }), '#/crear-evento?event=manual-abc')
  })

  test('multiple non-default params combine deterministically', () => {
    const hash = buildHash('crear-evento', null, { venue: 'v1', origin: 'provider', temporal: 'past' })
    // URLSearchParams preserves insertion order == EVENT_CATALOG_PARAM_DEFAULTS key order.
    assert.equal(hash, '#/crear-evento?venue=v1&origin=provider&temporal=past')
  })

  test('eventCatalog param ignored on non-crear-evento sections', () => {
    assert.equal(buildHash('conflicts', null, { venue: 'v1' }), '#/conflicts')
    assert.equal(buildHash('dashboard', null, { origin: 'manual' }), '#/dashboard')
  })

  test('round-trips venue+origin+search through parseHash', () => {
    const hash = buildHash('crear-evento', null, { venue: 'v1', origin: 'manual', search: 'jazz' })
    const parsed = parseHash(hash)
    assert.equal(parsed.section, 'crear-evento')
    assert.equal(parsed.eventCatalog.venue, 'v1')
    assert.equal(parsed.eventCatalog.origin, 'manual')
    assert.equal(parsed.eventCatalog.search, 'jazz')
  })

  test('round-trips selected event id through parseHash', () => {
    const hash = buildHash('crear-evento', null, { event: 'tm-abc123' })
    assert.equal(parseHash(hash).eventCatalog.event, 'tm-abc123')
  })

  test('invalid section still falls back to dashboard even with eventCatalog params', () => {
    assert.equal(buildHash('bogus', null, { venue: 'v1' }), '#/dashboard')
  })

  test('date range is serialized when valid-shaped', () => {
    const hash = buildHash('crear-evento', null, { date_from: '2026-08-01', date_to: '2026-08-31' })
    assert.equal(hash, '#/crear-evento?date_from=2026-08-01&date_to=2026-08-31')
  })

  // ── Loop 2.1: provider / status / sort persistence ──────────────────────

  test('provider filter is serialized', () => {
    assert.equal(buildHash('crear-evento', null, { provider: 'ticketmaster' }), '#/crear-evento?provider=ticketmaster')
  })

  test('sort is serialized only when non-default', () => {
    assert.equal(buildHash('crear-evento', null, { sort: 'date_desc' }), '#/crear-evento?sort=date_desc')
    assert.equal(buildHash('crear-evento', null, { sort: 'date_asc' }), '#/crear-evento')
  })

  test('status filter is serialized', () => {
    assert.equal(buildHash('crear-evento', null, { status: 'draft' }), '#/crear-evento?status=draft')
    assert.equal(buildHash('crear-evento', null, { status: 'none' }), '#/crear-evento?status=none')
  })

  test('example URL from spec: origin=provider&provider=ticketmaster&sort=date_desc', () => {
    const hash = buildHash('crear-evento', null, { origin: 'provider', provider: 'ticketmaster', sort: 'date_desc' })
    assert.equal(hash, '#/crear-evento?origin=provider&provider=ticketmaster&sort=date_desc')
  })

  test('example URL from spec: venue+provider+sort combination', () => {
    const hash = buildHash('crear-evento', null, { venue: 'venue-id-1', provider: 'alpogo', sort: 'date_asc' })
    assert.equal(hash, '#/crear-evento?venue=venue-id-1&provider=alpogo')
  })

  test('provider+sort round-trip through parseHash', () => {
    const hash = buildHash('crear-evento', null, { origin: 'provider', provider: 'quality', sort: 'date_desc' })
    const parsed = parseHash(hash)
    assert.equal(parsed.eventCatalog.provider, 'quality')
    assert.equal(parsed.eventCatalog.sort, 'date_desc')
  })

  test('refresh-equivalent round trip preserves provider and sort exactly', () => {
    // Simulates: operator sets provider+sort, URL updates, page hard-refreshes
    // (parseHash re-run from scratch), state must be identical.
    const before = { venue: null, event: null, search: '', origin: 'provider', provider: 'edenentradas', status: null, visibility: 'all', temporal: 'upcoming', date_from: '', date_to: '', sort: 'date_desc' }
    const hash = buildHash('crear-evento', null, before)
    const after = parseHash(hash).eventCatalog
    assert.deepEqual(after, before)
  })

  test('Venue + provider + status deep link combination', () => {
    const hash = buildHash('crear-evento', null, { venue: 'v42', provider: 'quality', status: 'none' })
    assert.equal(hash, '#/crear-evento?venue=v42&provider=quality&status=none')
    const parsed = parseHash(hash)
    assert.equal(parsed.eventCatalog.venue, 'v42')
    assert.equal(parsed.eventCatalog.provider, 'quality')
    assert.equal(parsed.eventCatalog.status, 'none')
  })

  test('selected Event id is preserved alongside provider/status/sort', () => {
    const hash = buildHash('crear-evento', null, { event: 'tm-xyz', provider: 'ticketmaster', status: 'none', sort: 'date_desc' })
    const parsed = parseHash(hash).eventCatalog
    assert.equal(parsed.event, 'tm-xyz')
    assert.equal(parsed.provider, 'ticketmaster')
    assert.equal(parsed.status, 'none')
    assert.equal(parsed.sort, 'date_desc')
  })

  test('canonical-rule deep link is unaffected by provider/status/sort additions', () => {
    assert.equal(buildHash('reglas', '42'), '#/reglas?rule=42')
    assert.deepEqual(parseHash('#/reglas?rule=42'), withDefaults('reglas', '42'))
  })

  test('provider/status/sort params ignored on non-crear-evento sections', () => {
    assert.equal(buildHash('conflicts', null, { provider: 'ticketmaster', status: 'draft', sort: 'date_desc' }), '#/conflicts')
  })
})

// ---------------------------------------------------------------------------
// Loop 1A (nav-state loop) — venues-catalog query-param contract
// ---------------------------------------------------------------------------
describe('nav-config: parseHash — Venue catalog state (venues-catalog)', () => {
  test('no query params yields all defaults', () => {
    assert.deepEqual(parseHash('#/venues-catalog').venueCatalog, DEFAULT_VENUE_CATALOG)
  })

  test('parses search/city/status/order', () => {
    const { venueCatalog } = parseHash('#/venues-catalog?search=teatro&city=C%C3%B3rdoba&status=merged&order=name')
    assert.equal(venueCatalog.search, 'teatro')
    assert.equal(venueCatalog.city, 'Córdoba')
    assert.equal(venueCatalog.status, 'merged')
    assert.equal(venueCatalog.order, 'name')
  })

  test('invalid status/order fall back to defaults, never throw', () => {
    assert.equal(parseHash('#/venues-catalog?status=bogus').venueCatalog.status, 'active')
    assert.equal(parseHash('#/venues-catalog?order=bogus').venueCatalog.order, 'events')
  })

  test('noCity/drift booleans parse from "1", default false', () => {
    assert.equal(parseHash('#/venues-catalog?noCity=1').venueCatalog.noCity, true)
    assert.equal(parseHash('#/venues-catalog?drift=1').venueCatalog.drift, true)
    assert.equal(parseHash('#/venues-catalog').venueCatalog.noCity, false)
    assert.equal(parseHash('#/venues-catalog').venueCatalog.drift, false)
  })

  test('parses selected venue id and page', () => {
    const { venueCatalog } = parseHash('#/venues-catalog?venue=abc-123&page=3')
    assert.equal(venueCatalog.venue, 'abc-123')
    assert.equal(venueCatalog.page, 3)
  })

  test('negative or non-numeric page falls back to 0', () => {
    assert.equal(parseHash('#/venues-catalog?page=-5').venueCatalog.page, 0)
    assert.equal(parseHash('#/venues-catalog?page=abc').venueCatalog.page, 0)
  })
})

describe('nav-config: buildHash — Venue catalog state (venues-catalog)', () => {
  test('all-default venueCatalog produces a bare section hash', () => {
    assert.equal(buildHash('venues-catalog', null, DEFAULT_VENUE_CATALOG), '#/venues-catalog')
  })

  test('search + status serialize together', () => {
    const hash = buildHash('venues-catalog', null, { search: 'teatro', status: 'merged' })
    assert.equal(hash, '#/venues-catalog?search=teatro&status=merged')
  })

  test('boolean toggles serialize as 1', () => {
    assert.equal(buildHash('venues-catalog', null, { noCity: true }), '#/venues-catalog?noCity=1')
    assert.equal(buildHash('venues-catalog', null, { drift: true }), '#/venues-catalog?drift=1')
  })

  test('round-trips through parseHash', () => {
    const hash = buildHash('venues-catalog', null, { search: 'foo', city: 'Rosario', order: 'city', page: 2 })
    const { venueCatalog } = parseHash(hash)
    assert.equal(venueCatalog.search, 'foo')
    assert.equal(venueCatalog.city, 'Rosario')
    assert.equal(venueCatalog.order, 'city')
    assert.equal(venueCatalog.page, 2)
  })

  test('venueCatalog state ignored on non-venues-catalog sections', () => {
    assert.equal(buildHash('conflicts', null, { search: 'foo' }), '#/conflicts')
  })
})

// ---------------------------------------------------------------------------
// Loop 1A (nav-state loop) — reglas full query-param contract (superset of
// the pre-existing single ?rule= deep link)
// ---------------------------------------------------------------------------
describe('nav-config: parseHash — Rules screen state (reglas)', () => {
  test('no query params yields all defaults', () => {
    assert.deepEqual(parseHash('#/reglas').rulesScreen, DEFAULT_RULES_SCREEN)
  })

  test('parses q/provider/scope/status/page together', () => {
    const { rulesScreen } = parseHash('#/reglas?q=Palermo&provider=ticketmaster&scope=global&status=disabled&page=2')
    assert.equal(rulesScreen.q, 'Palermo')
    assert.equal(rulesScreen.provider, 'ticketmaster')
    assert.equal(rulesScreen.scope, 'global')
    assert.equal(rulesScreen.status, 'disabled')
    assert.equal(rulesScreen.page, 2)
  })

  test('invalid scope/status fall back to defaults', () => {
    assert.equal(parseHash('#/reglas?scope=bogus').rulesScreen.scope, '')
    assert.equal(parseHash('#/reglas?status=bogus').rulesScreen.status, 'active')
  })

  test('status="" (explicit "todos") is honored, not coerced to the active default', () => {
    assert.equal(parseHash('#/reglas?status=').rulesScreen.status, '')
  })

  test('the legacy single ?rule= deep link still populates rulesScreen.rule', () => {
    assert.equal(parseHash('#/reglas?rule=42').rulesScreen.rule, '42')
  })
})

describe('nav-config: buildHash — Rules screen state (reglas)', () => {
  test('legacy 2-arg call (section, ruleId) still works exactly as before', () => {
    assert.equal(buildHash('reglas', '42'), '#/reglas?rule=42')
    assert.equal(buildHash('reglas', null), '#/reglas')
  })

  test('fuller rulesScreen state object serializes all non-default keys', () => {
    const hash = buildHash('reglas', null, { q: 'Palermo', provider: 'ticketmaster', page: 1 })
    assert.equal(hash, '#/reglas?q=Palermo&provider=ticketmaster&page=1')
  })

  test('round-trips through parseHash', () => {
    const hash = buildHash('reglas', null, { q: 'foo', scope: 'provider', status: '', page: 3, rule: '7' })
    const { rulesScreen } = parseHash(hash)
    assert.equal(rulesScreen.q, 'foo')
    assert.equal(rulesScreen.scope, 'provider')
    assert.equal(rulesScreen.status, '')
    assert.equal(rulesScreen.page, 3)
    assert.equal(rulesScreen.rule, '7')
  })
})

// ---------------------------------------------------------------------------
// Loop 1A (nav-state loop) — sessionStorage remember/recall + the
// resolveHashForSection restoration decision (URL-explicit always wins).
// ---------------------------------------------------------------------------
describe('nav-config: rememberSectionQuery / recallSectionQuery / resolveHashForSection', () => {
  // Minimal in-memory sessionStorage stand-in — this test file runs under
  // plain `node --test`, no jsdom/browser globals available.
  function installFakeSessionStorage() {
    const store = new Map()
    globalThis.window = globalThis.window ?? {}
    globalThis.window.sessionStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)) },
      removeItem: (k) => { store.delete(k) },
    }
    return () => { delete globalThis.window.sessionStorage }
  }

  test('recallSectionQuery returns null when nothing was ever remembered', () => {
    const cleanup = installFakeSessionStorage()
    try {
      assert.equal(recallSectionQuery('venues-catalog'), null)
    } finally { cleanup() }
  })

  test('remember then recall round-trips the exact query string', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo&visibility=hidden')
      assert.equal(recallSectionQuery('crear-evento'), 'search=camilo&visibility=hidden')
    } finally { cleanup() }
  })

  test('sections are remembered independently — no cross-contamination', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo')
      rememberSectionQuery('venues-catalog', 'search=teatro')
      assert.equal(recallSectionQuery('crear-evento'), 'search=camilo')
      assert.equal(recallSectionQuery('venues-catalog'), 'search=teatro')
    } finally { cleanup() }
  })

  test('resolveHashForSection: no remembered state and no explicit query yields bare section hash', () => {
    const cleanup = installFakeSessionStorage()
    try {
      assert.equal(resolveHashForSection('venues-catalog', ''), '#/venues-catalog')
    } finally { cleanup() }
  })

  test('resolveHashForSection: restores remembered state when no explicit query is given', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo&visibility=hidden')
      assert.equal(resolveHashForSection('crear-evento', ''), '#/crear-evento?search=camilo&visibility=hidden')
    } finally { cleanup() }
  })

  test('resolveHashForSection: explicit query ALWAYS wins over remembered state (deep-link precedence)', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo')
      assert.equal(resolveHashForSection('crear-evento', 'search=quality'), '#/crear-evento?search=quality')
    } finally { cleanup() }
  })

  test('resolveHashForSection: non-restorable sections (e.g. conflicts) never consult memory', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('conflicts', 'trustFilter=high') // even if something wrote here directly
      assert.equal(resolveHashForSection('conflicts', ''), '#/conflicts')
    } finally { cleanup() }
  })

  test('when sessionStorage is unavailable, everything degrades to safe no-ops', () => {
    // No installFakeSessionStorage() call — window.sessionStorage genuinely absent.
    assert.equal(recallSectionQuery('crear-evento'), null)
    rememberSectionQuery('crear-evento', 'search=x') // must not throw
    assert.equal(resolveHashForSection('crear-evento', ''), '#/crear-evento')
  })
})
