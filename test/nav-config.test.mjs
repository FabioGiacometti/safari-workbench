import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SECTION, SECTIONS, GROUPS,
  isValidSection, resolveSection, sectionMeta, groupMeta,
  parseHash, buildHash, buildEntityHash,
  rememberSectionQuery, recallSectionQuery, resolveHashForSection,
  encodeMultiValue, decodeMultiValue,
} from '../src/nav-config.js'

// Minimal in-memory sessionStorage stand-in — this test file runs under
// plain `node --test`, no jsdom/browser globals available. Module-scoped
// (not nested in one describe block) since multiple describe blocks need it.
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

  // Loop 2 (entity navigation) introduced one deliberate exception: 'provider'
  // is a destination, not a browsable collection — topLevel:false AND
  // group:null, on purpose, so Sidebar.jsx's `topLevelSections.filter` /
  // `GROUPS.items` iteration never renders it (see Sidebar.jsx and
  // nav-config.js's own comment on the SECTIONS entry). Every OTHER
  // non-top-level section must still belong to a real group.
  const HIDDEN_SECTIONS = new Set(['provider'])

  test('every non-top-level, non-hidden section belongs to a real group', () => {
    const groupIds = new Set(GROUPS.map(g => g.id))
    for (const s of SECTIONS) {
      if (s.topLevel || HIDDEN_SECTIONS.has(s.id)) continue
      assert.ok(groupIds.has(s.group), `section ${s.id} has unknown group ${s.group}`)
    }
  })

  test('hidden sections are deliberately absent from every group AND every topLevel list', () => {
    const groupItemIds = new Set(GROUPS.flatMap(g => g.items))
    for (const id of HIDDEN_SECTIONS) {
      const s = sectionMeta(id)
      assert.ok(s, `hidden section ${id} must still exist in SECTIONS`)
      assert.equal(s.topLevel, false, `hidden section ${id} must not be topLevel (would render in Sidebar)`)
      assert.equal(groupItemIds.has(id), false, `hidden section ${id} must not appear in any group's items (would render in Sidebar)`)
    }
  })

  test('all existing section identifiers preserved (no renames)', () => {
    // Task requirement: don't rename internal identifiers merely for
    // aesthetic consistency — this pins the exact ids that existed pre-refactor,
    // plus 'provider' added in Loop 2 (entity navigation).
    const ids = SECTIONS.map(s => s.id).sort()
    assert.deepEqual(ids, [
      'conflicts', 'crear-evento', 'dashboard', 'discrepancies',
      'reglas', 'venues', 'venues-catalog', 'provider',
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

// Loop 2 (entity navigation) — the minimal Provider destination's whole state.
const DEFAULT_PROVIDER_ROUTE = { key: null }

// Every parseHash() result now carries eventCatalog/venueCatalog/rulesScreen/
// providerRoute together, always fully populated regardless of which section
// is active.
function withDefaults(section, ruleId) {
  return {
    section, ruleId,
    eventCatalog: DEFAULT_EVENT_CATALOG,
    venueCatalog: DEFAULT_VENUE_CATALOG,
    rulesScreen: { ...DEFAULT_RULES_SCREEN, rule: ruleId },
    providerRoute: DEFAULT_PROVIDER_ROUTE,
  }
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

  // Loop 2 regression (found live via Playwright): opening Venue A directly
  // (?venue=<id>), then clicking the sidebar's "Catálogo" link, silently
  // reopened Venue A's detail instead of showing the list — because the
  // remembered query string for venues-catalog is written on EVERY hash
  // change now (including opening one specific entity directly, not just
  // in-app filter edits — see App.jsx's hashchange listener), and that
  // remembered string included `venue=<id>`. Restoration must still bring
  // back FILTERS, but never a stale entity selection — "selected/open
  // entity" is explicitly not list state per the nav-state contract.
  test('resolveHashForSection strips a stale entity-selection key but keeps every other remembered filter', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('venues-catalog', 'city=C%C3%B3rdoba&status=merged&venue=abc-123')
      const hash = resolveHashForSection('venues-catalog', '')
      assert.equal(hash, '#/venues-catalog?city=C%C3%B3rdoba&status=merged')
      assert.ok(!hash.includes('venue='), 'the stale venue selection must not be restored')
    } finally { cleanup() }
  })

  test('resolveHashForSection: a remembered query that is ONLY an entity selection (no other filters) restores to the bare section', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'event=tm-xyz')
      assert.equal(resolveHashForSection('crear-evento', ''), '#/crear-evento')
    } finally { cleanup() }
  })

  test('resolveHashForSection: the same stripping applies to crear-evento\'s `event` key', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo&provider=alpogo&event=tm-xyz')
      const hash = resolveHashForSection('crear-evento', '')
      assert.equal(hash, '#/crear-evento?search=camilo&provider=alpogo')
    } finally { cleanup() }
  })

  test('when sessionStorage is unavailable, everything degrades to safe no-ops', () => {
    // No installFakeSessionStorage() call — window.sessionStorage genuinely absent.
    assert.equal(recallSectionQuery('crear-evento'), null)
    rememberSectionQuery('crear-evento', 'search=x') // must not throw
    assert.equal(resolveHashForSection('crear-evento', ''), '#/crear-evento')
  })
})

// ---------------------------------------------------------------------------
// Loop 2 (entity navigation) — the Provider destination's query-param
// contract, and buildEntityHash. Mirrors the venues-catalog/reglas test
// shape from Loop 1A above.
// ---------------------------------------------------------------------------
describe('nav-config: parseHash — Provider destination (provider)', () => {
  test('no query params yields all defaults', () => {
    assert.deepEqual(parseHash('#/provider').providerRoute, DEFAULT_PROVIDER_ROUTE)
  })

  test('parses a provider key', () => {
    assert.equal(parseHash('#/provider?key=ticketmaster').providerRoute.key, 'ticketmaster')
  })

  test('provider key is not validated against a fixed enum — backend/pipeline-owned vocabulary (same stance as crear-evento\'s provider filter)', () => {
    assert.equal(parseHash('#/provider?key=some_future_provider').providerRoute.key, 'some_future_provider')
  })

  test('empty/missing key yields null, not empty string', () => {
    assert.equal(parseHash('#/provider?key=').providerRoute.key, null)
    assert.equal(parseHash('#/provider').providerRoute.key, null)
  })

  test('provider key is length-capped at 50 chars, same as the Event Catalog provider filter', () => {
    const long = 'a'.repeat(500)
    assert.equal(parseHash(`#/provider?key=${long}`).providerRoute.key.length, 50)
  })
})

describe('nav-config: buildHash — Provider destination (provider)', () => {
  test('all-default providerRoute produces a bare section hash', () => {
    assert.equal(buildHash('provider', null, DEFAULT_PROVIDER_ROUTE), '#/provider')
  })

  test('a provider key serializes', () => {
    assert.equal(buildHash('provider', null, { key: 'ticketmaster' }), '#/provider?key=ticketmaster')
  })

  test('round-trips through parseHash', () => {
    const hash = buildHash('provider', null, { key: 'alpogo' })
    assert.equal(parseHash(hash).providerRoute.key, 'alpogo')
  })

  test('providerRoute state ignored on non-provider sections', () => {
    assert.equal(buildHash('conflicts', null, { key: 'ticketmaster' }), '#/conflicts')
  })
})

// ---------------------------------------------------------------------------
// buildEntityHash — the one small shared helper Loop 2 introduces (§N).
// ---------------------------------------------------------------------------
describe('nav-config: buildEntityHash', () => {
  test('1. Event entity ID round-trips', () => {
    const hash = buildEntityHash('crear-evento', 'tm-G5dIZ_6K9FSKe')
    assert.equal(hash, '#/crear-evento?event=tm-G5dIZ_6K9FSKe')
    assert.equal(parseHash(hash).eventCatalog.event, 'tm-G5dIZ_6K9FSKe')
  })

  test('2. Venue entity ID round-trips', () => {
    const hash = buildEntityHash('venues-catalog', '616c57d9-c590-4f36-a562-312ecd539f74')
    assert.equal(hash, '#/venues-catalog?venue=616c57d9-c590-4f36-a562-312ecd539f74')
    assert.equal(parseHash(hash).venueCatalog.venue, '616c57d9-c590-4f36-a562-312ecd539f74')
  })

  test('3. Provider key round-trips', () => {
    const hash = buildEntityHash('provider', 'ticketmaster')
    assert.equal(hash, '#/provider?key=ticketmaster')
    assert.equal(parseHash(hash).providerRoute.key, 'ticketmaster')
  })

  test('6. invalid/missing IDs fail safely — null/empty/undefined entityId yields a bare section hash, never throws', () => {
    assert.equal(buildEntityHash('crear-evento', null), '#/crear-evento')
    assert.equal(buildEntityHash('crear-evento', undefined), '#/crear-evento')
    assert.equal(buildEntityHash('crear-evento', ''), '#/crear-evento')
    assert.equal(buildEntityHash('venues-catalog', null), '#/venues-catalog')
    assert.equal(buildEntityHash('provider', null), '#/provider')
  })

  test('6b. an unknown/invalid section falls back to the dashboard, never throws', () => {
    assert.equal(buildEntityHash('not-a-real-section', 'abc'), '#/dashboard')
  })

  test('6c. a section with genuinely no entity-selection concept (conflicts) yields a bare section hash', () => {
    assert.equal(buildEntityHash('conflicts', 'abc'), '#/conflicts')
  })

  test('6d. reglas resolves through ENTITY_SELECTION_KEY\'s rule mapping (shared with resolveHashForSection\'s stale-selection stripping), even though no current caller uses it this way', () => {
    assert.equal(buildEntityHash('reglas', 'abc'), '#/reglas?rule=abc')
  })

  test('7. Provider keys are URL-encoded safely — a key containing special characters round-trips exactly', () => {
    // Real provider keys are lowercase-alnum today (verified live — 7
    // distinct values, no spaces/symbols), but the encoding mechanism itself
    // (URLSearchParams) must not corrupt an unusual value if one ever
    // appears, same defensive posture as the existing search-param handling.
    const weird = 'some provider & co/2026'
    const hash = buildEntityHash('provider', weird)
    assert.equal(parseHash(hash).providerRoute.key, weird)
  })

  test('7b. Event/Venue ids with URL-meaningful characters round-trip exactly', () => {
    const weirdEventId = 'tm-G5dIZ_6K9FSKe&x=1'
    const hash = buildEntityHash('crear-evento', weirdEventId)
    assert.equal(parseHash(hash).eventCatalog.event, weirdEventId)
  })
})

// ---------------------------------------------------------------------------
// Collection-state preservation across entity selection (§4/§5 of the Loop 2
// automated-test requirements). App.jsx's navigateToEntity itself is not
// directly unit-testable here (it lives in a React component with live
// closures over eventCatalogState etc.) — but the CONTRACT it depends on is:
// merging an entity-selection patch onto an EXISTING section state (via
// buildHash's serializeParams merge-onto-defaults-then-overlay behavior)
// must preserve every other already-set filter key. These tests pin that
// contract at the nav-config layer, which is what navigateToEntity's
// `updateEventCatalog({ event: entityId })` call ultimately relies on.
// ---------------------------------------------------------------------------
describe('nav-config: collection filters survive entity selection (buildHash merge contract)', () => {
  test('4. selecting an Event preserves existing search/provider/page-adjacent filters', () => {
    const before = { search: 'camilo', provider: 'alpogo', origin: 'provider', sort: 'date_desc' }
    // Simulates updateEventCatalog's `{ ...prev, ...patch }` merge, prev
    // being the state BEFORE selection.
    const afterSelection = { ...before, event: 'tm-xyz' }
    const hash = buildHash('crear-evento', null, afterSelection)
    const parsed = parseHash(hash).eventCatalog
    assert.equal(parsed.search, 'camilo')
    assert.equal(parsed.provider, 'alpogo')
    assert.equal(parsed.origin, 'provider')
    assert.equal(parsed.sort, 'date_desc')
    assert.equal(parsed.event, 'tm-xyz')
  })

  test('4b. selecting a Venue preserves existing city/status/order filters', () => {
    const before = { city: 'Córdoba', status: 'merged', order: 'name', page: 2 }
    const afterSelection = { ...before, venue: 'v1' }
    const hash = buildHash('venues-catalog', null, afterSelection)
    const parsed = parseHash(hash).venueCatalog
    assert.equal(parsed.city, 'Córdoba')
    assert.equal(parsed.status, 'merged')
    assert.equal(parsed.order, 'name')
    assert.equal(parsed.page, 2)
    assert.equal(parsed.venue, 'v1')
  })

  test('5. an explicit deep link (buildHash\'s crear-evento/sectionState path) always wins over anything remembered — resolveHashForSection is bypassed entirely when sectionState is explicit', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('crear-evento', 'search=camilo')
      // navigateToEntity-equivalent: explicit sectionState passed directly
      // to buildHash, never routed through resolveHashForSection.
      const hash = buildHash('crear-evento', null, { search: 'camilo', event: 'tm-xyz' })
      assert.equal(hash, '#/crear-evento?search=camilo&event=tm-xyz')
    } finally { cleanup() }
  })
})

// ---------------------------------------------------------------------------
// UX loop 3 (filter chips) — multi-value dimension encoding
// ---------------------------------------------------------------------------
describe('nav-config: encodeMultiValue / decodeMultiValue', () => {
  test('encodes a list of values as a comma-joined string', () => {
    assert.equal(encodeMultiValue(['camilo', 'nicolas']), 'camilo,nicolas')
  })

  test('encodes a single value with no trailing comma', () => {
    assert.equal(encodeMultiValue(['camilo']), 'camilo')
  })

  test('encodes an empty/absent list as an empty string', () => {
    assert.equal(encodeMultiValue([]), '')
    assert.equal(encodeMultiValue(undefined), '')
    assert.equal(encodeMultiValue(null), '')
  })

  test('encode trims whitespace and drops empty entries', () => {
    assert.equal(encodeMultiValue([' camilo ', '', '  ', 'nicolas']), 'camilo,nicolas')
  })

  test('decodes a comma-joined string back into a trimmed array', () => {
    assert.deepEqual(decodeMultiValue('camilo,nicolas'), ['camilo', 'nicolas'])
    assert.deepEqual(decodeMultiValue(' camilo , nicolas '), ['camilo', 'nicolas'])
  })

  test('decode of a single value (no comma) round-trips as a 1-element array — backward compatible with every pre-loop-3 single-value URL', () => {
    assert.deepEqual(decodeMultiValue('camilo'), ['camilo'])
  })

  test('decode of empty/absent input yields an empty array, never throws', () => {
    assert.deepEqual(decodeMultiValue(''), [])
    assert.deepEqual(decodeMultiValue(null), [])
    assert.deepEqual(decodeMultiValue(undefined), [])
  })

  test('decode drops duplicate values', () => {
    assert.deepEqual(decodeMultiValue('alpogo,alpogo,autoentrada'), ['alpogo', 'autoentrada'])
  })

  test('decode respects maxItems and maxLen caps, never throws on abuse input', () => {
    const many = Array.from({ length: 50 }, (_, i) => `v${i}`).join(',')
    assert.equal(decodeMultiValue(many, 5).length, 5)
    assert.equal(decodeMultiValue('a'.repeat(500), 10, 20)[0].length, 20)
  })

  test('encode → decode round-trips exactly for ordinary values', () => {
    const values = ['alpogo', 'autoentrada', 'ticketmaster']
    assert.deepEqual(decodeMultiValue(encodeMultiValue(values)), values)
  })
})

describe('nav-config: EventCatalog multi-value filter params (search/provider/status)', () => {
  test('a single search term round-trips through parseHash/buildHash unchanged from the pre-loop-3 contract', () => {
    const hash = buildHash('crear-evento', null, { search: 'camilo' })
    assert.equal(hash, '#/crear-evento?search=camilo')
    assert.equal(parseHash(hash).eventCatalog.search, 'camilo')
  })

  test('multiple search terms combine into one comma-joined URL param and parse back out as the same string', () => {
    const hash = buildHash('crear-evento', null, { search: 'camilo,nicolas' })
    assert.equal(hash, '#/crear-evento?search=camilo%2Cnicolas')
    assert.equal(parseHash(hash).eventCatalog.search, 'camilo,nicolas')
  })

  test('multiple provider values round-trip the same way', () => {
    const hash = buildHash('crear-evento', null, { provider: 'alpogo,autoentrada' })
    assert.equal(parseHash(hash).eventCatalog.provider, 'alpogo,autoentrada')
  })

  test('multiple status values round-trip, dropping any value outside the known enum', () => {
    const hash = buildHash('crear-evento', null, { status: 'draft,bogus,published' })
    assert.equal(parseHash(hash).eventCatalog.status, 'draft,published')
  })

  test('a deep link with multi-value filters survives a full parseHash → buildHash → parseHash cycle', () => {
    const first = parseHash('#/crear-evento?search=camilo%2Cnicolas&provider=alpogo%2Cautoentrada')
    const rebuilt = buildHash('crear-evento', null, first.eventCatalog)
    const second = parseHash(rebuilt)
    assert.equal(second.eventCatalog.search, first.eventCatalog.search)
    assert.equal(second.eventCatalog.provider, first.eventCatalog.provider)
  })
})

describe('nav-config: VenueCatalog multi-value filter params (search/city)', () => {
  test('multiple city values round-trip through parseHash/buildHash', () => {
    const hash = buildHash('venues-catalog', null, { city: 'Córdoba,Rosario' })
    const parsed = parseHash(hash).venueCatalog
    assert.equal(parsed.city, 'Córdoba,Rosario')
  })

  test('multiple search (venue name) values round-trip', () => {
    const hash = buildHash('venues-catalog', null, { search: 'teatro,estadio' })
    assert.equal(parseHash(hash).venueCatalog.search, 'teatro,estadio')
  })

  test('sidebar restoration (resolveHashForSection) preserves multi-value filters, same as any other filter', () => {
    const cleanup = installFakeSessionStorage()
    try {
      rememberSectionQuery('venues-catalog', 'city=C%C3%B3rdoba%2CRosario&status=active')
      const hash = resolveHashForSection('venues-catalog', '')
      assert.equal(hash, '#/venues-catalog?city=C%C3%B3rdoba%2CRosario&status=active')
    } finally { cleanup() }
  })
})
