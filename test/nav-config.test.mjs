import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_SECTION, SECTIONS, GROUPS,
  isValidSection, resolveSection, sectionMeta, groupMeta,
  parseHash, buildHash,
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
// Event-catalog query params.
const DEFAULT_EVENT_CATALOG = {
  venue: null, event: null, search: '', origin: 'all',
  temporal: 'upcoming', date_from: '', date_to: '',
}

describe('nav-config: parseHash', () => {
  test('empty/missing hash resolves to default section', () => {
    assert.deepEqual(parseHash(''), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash(undefined), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash(null), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash('#'), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash('#/'), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('parses a plain section hash', () => {
    assert.deepEqual(parseHash('#/conflicts'), { section: 'conflicts', ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash('#/venues-catalog'), { section: 'venues-catalog', ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('parses hash without leading slash defensively', () => {
    assert.deepEqual(parseHash('#conflicts'), { section: 'conflicts', ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('invalid section in hash falls back to dashboard', () => {
    assert.deepEqual(parseHash('#/not-a-real-section'), { section: DEFAULT_SECTION, ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('parses rule deep link query param', () => {
    assert.deepEqual(parseHash('#/reglas?rule=42'), { section: 'reglas', ruleId: '42', eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('rule param ignored on sections other than reglas (still parsed, harmless)', () => {
    // parseHash itself is permissive; it's buildHash / the consumer's job to
    // only honor ruleId when section === 'reglas'.
    assert.deepEqual(parseHash('#/conflicts?rule=42'), { section: 'conflicts', ruleId: '42', eventCatalog: DEFAULT_EVENT_CATALOG })
  })

  test('missing rule value yields null ruleId', () => {
    assert.deepEqual(parseHash('#/reglas?rule='), { section: 'reglas', ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
    assert.deepEqual(parseHash('#/reglas'), { section: 'reglas', ruleId: null, eventCatalog: DEFAULT_EVENT_CATALOG })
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
      venue: 'v1', event: null, search: 'jazz', origin: 'provider',
      temporal: 'all', date_from: '', date_to: '',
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
    assert.deepEqual(parseHash(hash), { section: 'reglas', ruleId: '99', eventCatalog: DEFAULT_EVENT_CATALOG })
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
})
