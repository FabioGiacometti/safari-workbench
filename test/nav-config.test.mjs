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

describe('nav-config: parseHash', () => {
  test('empty/missing hash resolves to default section', () => {
    assert.deepEqual(parseHash(''), { section: DEFAULT_SECTION, ruleId: null })
    assert.deepEqual(parseHash(undefined), { section: DEFAULT_SECTION, ruleId: null })
    assert.deepEqual(parseHash(null), { section: DEFAULT_SECTION, ruleId: null })
    assert.deepEqual(parseHash('#'), { section: DEFAULT_SECTION, ruleId: null })
    assert.deepEqual(parseHash('#/'), { section: DEFAULT_SECTION, ruleId: null })
  })

  test('parses a plain section hash', () => {
    assert.deepEqual(parseHash('#/conflicts'), { section: 'conflicts', ruleId: null })
    assert.deepEqual(parseHash('#/venues-catalog'), { section: 'venues-catalog', ruleId: null })
  })

  test('parses hash without leading slash defensively', () => {
    assert.deepEqual(parseHash('#conflicts'), { section: 'conflicts', ruleId: null })
  })

  test('invalid section in hash falls back to dashboard', () => {
    assert.deepEqual(parseHash('#/not-a-real-section'), { section: DEFAULT_SECTION, ruleId: null })
  })

  test('parses rule deep link query param', () => {
    assert.deepEqual(parseHash('#/reglas?rule=42'), { section: 'reglas', ruleId: '42' })
  })

  test('rule param ignored on sections other than reglas (still parsed, harmless)', () => {
    // parseHash itself is permissive; it's buildHash / the consumer's job to
    // only honor ruleId when section === 'reglas'.
    assert.deepEqual(parseHash('#/conflicts?rule=42'), { section: 'conflicts', ruleId: '42' })
  })

  test('missing rule value yields null ruleId', () => {
    assert.deepEqual(parseHash('#/reglas?rule='), { section: 'reglas', ruleId: null })
    assert.deepEqual(parseHash('#/reglas'), { section: 'reglas', ruleId: null })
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
    assert.deepEqual(parseHash(hash), { section: 'reglas', ruleId: '99' })
  })
})
