/**
 * Loop 1 — Operator-controlled Hide/Unhide for Events.
 *
 * Run (pure logic only, no DB):        node --test test/event-hide-unhide.test.mjs
 * Run (with live DB integration too):  RUN_EVENT_HIDE_INTEGRATION=1 node --test test/event-hide-unhide.test.mjs
 *
 * hide()/unhide() (src/api/handlers/events.js) are not pure functions — both
 * call getAdminClient() and read/write the live events table — so unlike
 * events-catalog.test.mjs's pure-helper tests, the behavioral assertions
 * here require a real Supabase client. Following the opt-in-live-test
 * pattern this repo does not yet have but the sibling safari repo already
 * established (backend/test/*.integration.test.js): skipped by default,
 * runs only when RUN_EVENT_HIDE_INTEGRATION=1 AND real credentials are
 * present, so `npm test`/CI never depends on production Supabase.
 *
 * Every fixture row is prefixed __test_fixture_hide_unhide__ and deleted
 * in an `after` hook.
 */

import { test, describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { requireOperator } from '../src/api/auth.js'
import { parseListQuery } from '../src/api/handlers/events.js'

// ---------------------------------------------------------------------------
// Pure logic — runs unconditionally, no DB, no network.
// ---------------------------------------------------------------------------

describe('parseListQuery: visibility filter', () => {
  test('defaults to "all" when absent', () => {
    assert.equal(parseListQuery({}).visibility, 'all')
  })

  test('accepts all/visible/hidden', () => {
    assert.equal(parseListQuery({ visibility: 'all' }).visibility, 'all')
    assert.equal(parseListQuery({ visibility: 'visible' }).visibility, 'visible')
    assert.equal(parseListQuery({ visibility: 'hidden' }).visibility, 'hidden')
  })

  test('invalid visibility value falls back to "all", never throws', () => {
    assert.equal(parseListQuery({ visibility: 'bogus' }).visibility, 'all')
    assert.equal(parseListQuery({ visibility: '' }).visibility, 'all')
    assert.equal(parseListQuery({ visibility: null }).visibility, 'all')
  })
})

describe('requireOperator: the same gate that protects hide/unhide protects every /api/admin/* route', () => {
  test('a request with no Authorization header is rejected before any handler runs', async () => {
    let statusCode = null
    let body = null
    const req = { headers: {} }
    const res = {
      status(code) { statusCode = code; return this },
      json(payload) { body = payload; return this },
    }
    const user = await requireOperator(req, res)
    assert.equal(user, null)
    assert.equal(statusCode, 401)
    assert.equal(body.error, 'missing_token')
    // hide()/unhide() are only reachable via router.js's route(), which is
    // only reached from api/admin.js AFTER requireOperator() returns a
    // truthy user (api/admin.js: `if (!user) return`) — there is no route
    // that bypasses this gate, so proving the gate rejects an unauthorized
    // request here is equivalent to proving hide/unhide reject it too.
  })
})

// ---------------------------------------------------------------------------
// Live DB integration — opt-in only.
// ---------------------------------------------------------------------------

const hasCredentials = !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY)
const shouldRun = process.env.RUN_EVENT_HIDE_INTEGRATION === '1' && hasCredentials

describe('hide/unhide — LIVE integration (opt-in only)', { skip: !shouldRun }, () => {
  let db
  let hide, unhide
  let hiddenAtColumnExists = false
  const MANUAL_FIXTURE_ID = `manual-__test_fixture_hide_unhide__${Date.now()}`
  const PROVIDER_FIXTURE_ID = `__test_fixture_hide_unhide__provider__${Date.now()}`
  const actor = 'test:integration@example.com'

  function makeRes() {
    const res = { statusCode: null, body: null }
    res.status = (code) => { res.statusCode = code; return res }
    res.json = (payload) => { res.body = payload; return res }
    return res
  }

  before(async () => {
    const { getAdminClient } = await import('../src/api/supabaseServer.js')
    const handlers = await import('../src/api/handlers/events.js')
    hide = handlers.hide
    unhide = handlers.unhide
    db = getAdminClient()

    const probe = await db.from('events').select('hidden_at').limit(1)
    hiddenAtColumnExists = !probe.error
    if (!hiddenAtColumnExists) {
      console.warn(
        'SKIPPING hide/unhide live integration: events.hidden_at does not exist yet. ' +
        'Apply the migration in the safari repo\'s backend/schema.sql via the Supabase SQL Editor, then re-run.',
      )
      return
    }

    // Manual-event fixture (draft, never published — hide/unhide must work
    // regardless of lifecycle status).
    await db.from('events').insert({
      id: MANUAL_FIXTURE_ID,
      provider: 'manual',
      status: 'draft',
      title: 'Fixture — Loop 1 hide/unhide (manual)',
      description: 'Test fixture — safe to delete.',
      year: 2099, month: 1, day: 1,
      lat: -31.4, lng: -64.2, region: 'test', venue_name: 'Fixture Venue', category: 'other',
      created_by: actor,
    })

    // Provider-event fixture — proves hide/unhide work on non-manual rows too.
    await db.from('events').insert({
      id: PROVIDER_FIXTURE_ID,
      provider: 'quality',
      title: 'Fixture — Loop 1 hide/unhide (provider)',
      description: 'Test fixture — safe to delete.',
      year: 2099, month: 1, day: 1,
      lat: -31.4, lng: -64.2, region: 'test', venue_name: 'Fixture Venue', category: 'other',
    })
  })

  after(async () => {
    if (!db) return
    await db.from('events').delete().in('id', [MANUAL_FIXTURE_ID, PROVIDER_FIXTURE_ID])
    // editorial_actions rows intentionally left in place — append-only audit
    // trail, matching production semantics (same convention as the sibling
    // safari repo's geo-remediation integration tests).
  })

  test('authorized operator can hide a manual event', async (t) => {
    // hiddenAtColumnExists is only known after before()'s async DB probe
    // resolves — an object-literal { skip } option is evaluated when this
    // test() call registers (synchronously, before before() has run), so it
    // would always see the pre-probe initial value. t.skip() at the top of
    // the test body is evaluated at RUN time instead, after before() has
    // already completed — the correct place for a runtime-determined skip.
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const res = makeRes()
    await hide({}, res, { email: actor }, MANUAL_FIXTURE_ID)
    assert.equal(res.statusCode, 200)
    assert.ok(res.body.ok)
    assert.ok(res.body.event.hidden_at, 'hidden_at should be set')
  })

  test('authorized operator can hide a provider-sourced event', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const res = makeRes()
    await hide({}, res, { email: actor }, PROVIDER_FIXTURE_ID)
    assert.equal(res.statusCode, 200)
    assert.ok(res.body.event.hidden_at, 'hidden_at should be set')
    assert.equal(res.body.event.provider, 'quality')
  })

  test('hiding an already-hidden event is idempotent — no error, hidden_at unchanged', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const first = makeRes()
    await hide({}, first, { email: actor }, PROVIDER_FIXTURE_ID)
    const firstHiddenAt = first.body.event.hidden_at

    const second = makeRes()
    await hide({}, second, { email: actor }, PROVIDER_FIXTURE_ID)
    assert.equal(second.statusCode, 200)
    assert.equal(second.body.event.hidden_at, firstHiddenAt, 'hidden_at must not change on a redundant hide')
  })

  test('unhide restores visibility on a manual event', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const res = makeRes()
    await unhide({}, res, { email: actor }, MANUAL_FIXTURE_ID)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.event.hidden_at, null)
  })

  test('unhiding an already-visible event is idempotent — no error', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const res = makeRes()
    await unhide({}, res, { email: actor }, MANUAL_FIXTURE_ID)
    assert.equal(res.statusCode, 200)
    assert.equal(res.body.event.hidden_at, null)
  })

  test('hide/unhide on a nonexistent event fails clearly with 404', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const res = makeRes()
    await hide({}, res, { email: actor }, 'manual-does-not-exist-at-all')
    assert.equal(res.statusCode, 404)
  })

  test('hide/unhide is recorded through the existing editorial_actions audit mechanism', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const { data } = await db
      .from('editorial_actions')
      .select('action_type, actor, entity_id')
      .eq('entity_id', PROVIDER_FIXTURE_ID)
      .order('created_at', { ascending: true })

    const actionTypes = data.map(r => r.action_type)
    assert.ok(actionTypes.includes('event_hidden'), 'expected an event_hidden audit row')
    assert.ok(data.every(r => r.actor === actor), 'every audit row must record the real actor')
  })

  test('provider event remains otherwise non-editable — hide/unhide never touch title or other fields', async (t) => {
    if (!hiddenAtColumnExists) return t.skip('events.hidden_at not present')
    const { data: before } = await db.from('events').select('title, provider, description').eq('id', PROVIDER_FIXTURE_ID).single()
    const res = makeRes()
    await unhide({}, res, { email: actor }, PROVIDER_FIXTURE_ID)
    assert.equal(res.body.event.title, before.title)
    assert.equal(res.body.event.provider, before.provider)
    assert.equal(res.body.event.description, before.description)
  })
})
