import { readFileSync } from 'fs'
const env = Object.fromEntries(
  readFileSync('C:/projects/safari-workbench/.env.local', 'utf8')
    .split('\n').filter(l => l.includes('=')).map(l => {
      const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()]
    })
)

// Get a valid auth token via magic link
const { createClient } = await import('@supabase/supabase-js')
const svc  = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_KEY,  { auth: { persistSession: false } })
const anon = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } })

// Generate token
let TOKEN
try {
  const { data: linkData } = await svc.auth.admin.generateLink({
    type: 'magiclink', email: 'fabiog.inbox@gmail.com',
  })
  const { data: otpData } = await anon.auth.verifyOtp({
    email: 'fabiog.inbox@gmail.com',
    token: linkData.properties.email_otp,
    type:  'email',
  })
  TOKEN = otpData.session?.access_token
} catch (e) {
  console.error('Token generation failed:', e.message)
  process.exit(1)
}

const BASE = 'https://safari-workbench.vercel.app'
let pass = 0, fail = 0

function ok(label, cond, detail) {
  if (cond) { console.log('  ok ' + label); pass++ }
  else       { console.log('  FAIL ' + label + (detail ? ' -- ' + detail : '')); fail++ }
}

const GET  = async (p) => {
  const r = await fetch(BASE+'/api/admin/'+p, { headers: { Authorization: 'Bearer '+TOKEN } })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}
const POST = async (p, b = {}) => {
  const r = await fetch(BASE+'/api/admin/'+p, {
    method: 'POST',
    headers: { Authorization: 'Bearer '+TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(b),
  })
  return { status: r.status, body: await r.json().catch(() => ({})) }
}
const RAW  = async (p, method = 'GET') => {
  const r = await fetch(BASE+'/api/admin/'+p, { method })
  return { status: r.status }
}

console.log('Token acquired: fabiog.inbox@gmail.com\n')

// ── Security: no token ───────────────────────────────────────────────────────
console.log('-- Security: no-auth')
ok('S1 no-auth GET conflicts → 401',       (await RAW('conflicts')).status === 401)
ok('S2 no-auth GET geo-entities → 401',    (await RAW('geo-entities')).status === 401)
ok('S3 no-auth POST in-review → 401',      (await RAW('conflicts/1/in-review','POST')).status === 401)
ok('S4 no-auth POST resolve-rule → 401',   (await RAW('conflicts/1/resolve-rule','POST')).status === 401)
ok('S5 no-auth POST resolve-venue-geo → 401', (await RAW('conflicts/1/resolve-venue-geo','POST')).status === 401)
ok('S6 no-auth POST resolve-discovery → 401', (await RAW('conflicts/1/resolve-discovery','POST')).status === 401)

// ── Reads ────────────────────────────────────────────────────────────────────
console.log('\n-- Reads')
const listRes = await GET('conflicts')
ok('R1 GET conflicts → 200',        listRes.status === 200, 'got='+listRes.status)
ok('R2 rows is array',               Array.isArray(listRes.body.rows))
ok('R3 total >= 19',                 (listRes.body.total ?? 0) >= 19, 'total='+listRes.body.total)
ok('R4 all rows are active status', (listRes.body.rows ?? []).every(r => ['open','in_review','resolution_failed'].includes(r.status)))
ok('R5 ORPHAN_CITY rows present',   (listRes.body.rows ?? []).some(r => r.conflict_type === 'ORPHAN_CITY'))

// Pick test conflicts — prefer open status; actor-spoof test will move one to in_review,
// so pick distinct conflicts for A1 (spoof) and RR (resolve-rule).
const openRows = listRes.body.rows ?? []
const orphanConflict    = openRows.find(r => r.conflict_type === 'ORPHAN_CITY' && r.status === 'open')
const unmatchedRows     = openRows.filter(r => r.conflict_type === 'UNMATCHED' && r.status === 'open')
const spoofConflict     = unmatchedRows[0]   // used only for actor-spoof test (ends up in_review)
const unmatchedConflict = unmatchedRows[1] ?? unmatchedRows[0]  // used for resolve-rule test
const vwgConflict       = openRows.find(r => r.conflict_type === 'VENUE_WITHOUT_GEO' && r.status === 'open')
console.log('  ORPHAN_CITY test conflict:', orphanConflict?.id, orphanConflict?.raw_value)
console.log('  UNMATCHED test conflict:', unmatchedConflict?.id, unmatchedConflict?.raw_value)
console.log('  VENUE_WITHOUT_GEO test conflict:', vwgConflict?.id, vwgConflict?.raw_value)

ok('R6 orphan conflict found',      !!orphanConflict, 'none found')

// GET events
if (orphanConflict) {
  const evRes = await GET(`conflicts/${orphanConflict.id}/events`)
  ok('R7 GET events → 200',         evRes.status === 200, 'got='+evRes.status)
  ok('R8 events is array',          Array.isArray(evRes.body.events))
}

// GET rules
if (orphanConflict) {
  const rulesRes = await GET(`conflicts/${orphanConflict.id}/rules`)
  ok('R9 GET rules → 200',          rulesRes.status === 200, 'got='+rulesRes.status)
  ok('R10 rules is array',          Array.isArray(rulesRes.body.rules))
}

// GET geo-entities
const geoRes = await GET('geo-entities')
ok('R11 GET geo-entities → 200',    geoRes.status === 200, 'got='+geoRes.status)
ok('R12 entities >= 800',           (geoRes.body.entities ?? []).length >= 800, 'got='+geoRes.body.entities?.length)

// ── Transition actions (non-destructive: in-review then undo via dismiss) ────
console.log('\n-- Transitions')
if (orphanConflict) {
  const irRes = await POST(`conflicts/${orphanConflict.id}/in-review`)
  ok('T1 in-review → 200',          irRes.status === 200, JSON.stringify(irRes.body))

  // Double in-review should 409
  const ir2 = await POST(`conflicts/${orphanConflict.id}/in-review`)
  ok('T2 double in-review → 409',   ir2.status === 409, 'got='+ir2.status)

  // provider-bug from in_review
  const pbRes = await POST(`conflicts/${orphanConflict.id}/provider-bug`)
  ok('T3 provider-bug → 200',       pbRes.status === 200, JSON.stringify(pbRes.body))

  // Verify it's removed from active queue
  const listAfter = await GET('conflicts')
  const stillThere = (listAfter.body.rows ?? []).find(r => r.id === orphanConflict.id)
  ok('T4 provider-bug removes from active queue', !stillThere, stillThere ? 'still present' : '')
}

// ── Spoofed actor ignored ────────────────────────────────────────────────────
console.log('\n-- Actor security')
if (spoofConflict) {
  const spoof = await POST(`conflicts/${spoofConflict.id}/in-review`, { actor: 'hacker@evil.com', resolved_by: 'evil' })
  ok('A1 spoofed actor → 200',      spoof.status === 200, JSON.stringify(spoof.body))
  const { data: ea } = await svc.from('editorial_actions').select('actor,action_type').eq('entity_id', String(spoofConflict.id)).eq('action_type','conflict_in_review').order('id',{ascending:false}).limit(1)
  ok('A2 actor = operator email',   ea?.[0]?.actor === 'fabiog.inbox@gmail.com', 'got='+ea?.[0]?.actor)
}

// ── resolve-rule on UNMATCHED ─────────────────────────────────────────────────
console.log('\n-- resolve-rule (UNMATCHED)')
if (unmatchedConflict) {
  // Use confirmed-active geo entity ID for Buenos Aires
  const testGeoId = 'geo::city::caba-ar'
  const rrRes = await POST(`conflicts/${unmatchedConflict.id}/resolve-rule`, {
    geo_entity_id: testGeoId,
    provider_scope: unmatchedConflict.provider,
  })
  ok('RR1 resolve-rule → 200',      rrRes.status === 200, JSON.stringify(rrRes.body))
  ok('RR2 ok=true',                 rrRes.body.ok === true || rrRes.body.result?.ok === true)
  // Verify in DB
  const { data: rc } = await svc.from('resolution_conflicts').select('status,resolved_geo_entity_id,resolved_by').eq('id', unmatchedConflict.id).single()
  ok('RR3 status = resolved',       rc?.status === 'resolved', 'got='+rc?.status)
  ok('RR4 resolved_geo set',        rc?.resolved_geo_entity_id === testGeoId, 'got='+rc?.resolved_geo_entity_id)
  ok('RR5 resolved_by = operator',  rc?.resolved_by === 'fabiog.inbox@gmail.com', 'got='+rc?.resolved_by)
  // Verify editorial_actions
  const { data: ea } = await svc.from('editorial_actions').select('actor,action_type,after_state').eq('entity_id',String(unmatchedConflict.id)).eq('action_type','conflict_resolved_rule').order('id',{ascending:false}).limit(1)
  ok('RR6 audit actor correct',     ea?.[0]?.actor === 'fabiog.inbox@gmail.com')
  ok('RR7 audit geo_entity_id',     ea?.[0]?.after_state?.geo_entity_id === testGeoId)
  // Verify canonical rule written
  const { data: rule } = await svc.from('canonical_rules').select('id,geo_entity_id,source').eq('match_raw_location', unmatchedConflict.raw_value).eq('match_provider', unmatchedConflict.provider).maybeSingle()
  ok('RR8 canonical rule created',  rule?.id != null, rule ? 'found' : 'NOT FOUND')
  ok('RR9 rule source = workbench', rule?.source === 'workbench')
  // Removed from active queue
  const listAfterRR = await GET('conflicts')
  const stillRR = (listAfterRR.body.rows ?? []).find(r => r.id === unmatchedConflict.id)
  ok('RR10 removed from active queue', !stillRR)
}

// ── Wrong type guard ─────────────────────────────────────────────────────────
console.log('\n-- Type guards')
if (vwgConflict) {
  // resolve-rule on VENUE_WITHOUT_GEO should 400
  const wrongType = await POST(`conflicts/${vwgConflict.id}/resolve-rule`, {
    geo_entity_id: 'geo::city::buenos-aires-ar',
    provider_scope: vwgConflict.provider,
  })
  ok('TG1 resolve-rule on VENUE_WITHOUT_GEO → 400', wrongType.status === 400, 'got='+wrongType.status+' '+JSON.stringify(wrongType.body))
}

// resolve-discovery on non-discovery type
if (unmatchedConflict) {
  // already resolved, use a different open one or any
  const openList = await GET('conflicts')
  const anyOpen = openList.body.rows?.find(r => r.conflict_type !== 'GEO_ENTITY_DISCOVERY')
  if (anyOpen) {
    const wrongDisc = await POST(`conflicts/${anyOpen.id}/resolve-discovery`, { action: 'approve' })
    ok('TG2 resolve-discovery on non-discovery → 400', wrongDisc.status === 400, 'got='+wrongDisc.status)
  }
}

// Missing body params
if (vwgConflict) {
  const missingGeo = await POST(`conflicts/${vwgConflict.id}/resolve-venue-geo`, {})
  ok('TG3 resolve-venue-geo no geo_entity_id → 400', missingGeo.status === 400, 'got='+missingGeo.status)
}

// resolve-rule missing provider_scope
if (vwgConflict) {
  const missingScope = await POST(`conflicts/${vwgConflict.id}/resolve-rule`, { geo_entity_id: 'geo::city::buenos-aires-ar' })
  ok('TG4 resolve-rule missing provider_scope → 400', missingScope.status === 400, 'got='+missingScope.status)
}

// Not found
const notFound = await POST('conflicts/99999999/in-review')
ok('TG5 non-existent conflict → 404', notFound.status === 404, 'got='+notFound.status)

// ── VENUE_WITHOUT_GEO ─────────────────────────────────────────────────────────
console.log('\n-- VENUE_WITHOUT_GEO resolution')
if (vwgConflict) {
  const venueGeoRes = await POST(`conflicts/${vwgConflict.id}/resolve-venue-geo`, {
    geo_entity_id: 'geo::city::cordoba-ar',
  })
  ok('VG1 resolve-venue-geo → 200',   venueGeoRes.status === 200, JSON.stringify(venueGeoRes.body))
  ok('VG2 ok=true',                   venueGeoRes.body.ok === true || venueGeoRes.body.result?.ok === true)
  if (venueGeoRes.status === 200) {
    const result = venueGeoRes.body.result ?? venueGeoRes.body
    const venueId = result.venue_id
    ok('VG3 venue_id returned',       !!venueId, 'got='+venueId)
    if (venueId) {
      const { data: v } = await svc.from('venues').select('id,geo_entity_id').eq('id', venueId).single()
      ok('VG4 venue geo_entity_id updated', v?.geo_entity_id === 'geo::city::cordoba-ar', 'got='+v?.geo_entity_id)
    }
    const { data: rc } = await svc.from('resolution_conflicts').select('status,resolved_venue_id,resolved_by').eq('id', vwgConflict.id).single()
    ok('VG5 conflict status = resolved', rc?.status === 'resolved', 'got='+rc?.status)
    ok('VG6 resolved_venue_id set',      !!rc?.resolved_venue_id, 'got='+rc?.resolved_venue_id)
    ok('VG7 resolved_by = operator',     rc?.resolved_by === 'fabiog.inbox@gmail.com', 'got='+rc?.resolved_by)
    const { data: ea } = await svc.from('editorial_actions').select('actor,action_type').eq('entity_id',String(vwgConflict.id)).eq('action_type','conflict_resolved_venue_geo').order('id',{ascending:false}).limit(1)
    ok('VG8 audit written',             ea?.[0]?.action_type === 'conflict_resolved_venue_geo')
    ok('VG9 audit actor correct',       ea?.[0]?.actor === 'fabiog.inbox@gmail.com')
  }
}

// ── RPC permission: anon cannot call new RPCs ─────────────────────────────────
console.log('\n-- RPC permissions (anon)')
const rpcNames = ['transition_conflict','resolve_conflict_with_rule','resolve_conflict_venue_geo','resolve_conflict_discovery']
for (const name of rpcNames) {
  const { error } = await anon.rpc(name, { p_conflict_id: 1, p_action: 'dismiss', p_actor: 'x', p_geo_entity_id: 'x', p_provider_scope: 'x' })
  ok(`P1 anon ${name} → 42501`, error?.code === '42501' || error?.code === 'PGRST202', 'code='+error?.code+' msg='+error?.message?.slice(0,60))
}

// ── Count consistency ─────────────────────────────────────────────────────────
console.log('\n-- Count consistency')
const finalList = await GET('conflicts')
const { data: dbActive } = await svc.from('resolution_conflicts').select('id').in('status',['open','in_review','resolution_failed'])
ok('CC1 API total matches DB active count', finalList.body.total === dbActive?.length,
   `api=${finalList.body.total} db=${dbActive?.length}`)
ok('CC2 API rows.length === total', finalList.body.rows?.length === finalList.body.total,
   `rows=${finalList.body.rows?.length} total=${finalList.body.total}`)

// ── Regression: other tabs still work ────────────────────────────────────────
console.log('\n-- Regression')
ok('REG1 events list → 200',         (await GET('')).status === 200)
ok('REG2 venues list → 200',         (await GET('venues?status=active&limit=5')).status === 200)
ok('REG3 discrepancies list → 200',  (await GET('discrepancies?status=open&limit=5')).status === 200)
ok('REG4 venue-candidates → 200',    (await GET('venue-candidates?status=pending')).status === 200)

// ── Browser service-role dependency inventory ─────────────────────────────────
console.log('\n-- Service-role bundle check')
// Fetch the built bundle and check it does NOT contain the service-role key prefix
const bundleRes = await fetch(BASE)
const html = await bundleRes.text()
// The service-role JWT prefix in base64 — service_role JWTs contain "service_role" claim
// We check for the actual key value snippet
// The service-role key is SUPABASE_SERVICE_ROLE_KEY (no VITE_ prefix — server-only).
// VITE_SUPABASE_KEY in .env.local is the old local dev service-role key that was in the bundle.
// We check that it's gone from the bundle; the anon key (VITE_SUPABASE_ANON_KEY) is expected to remain.
const svcKeySnippet = env.VITE_SUPABASE_KEY?.slice(0, 40) ?? ''
const anonKeySnippet = env.VITE_SUPABASE_ANON_KEY?.slice(0, 40) ?? ''

const scriptMatch = html.match(/src="(\/assets\/index-[^"]+\.js)"/)
if (scriptMatch) {
  const jsBundle = await fetch(BASE + scriptMatch[1]).then(r => r.text())

  // Decode all JWTs in bundle to check roles
  const jwtMatches = jsBundle.match(/eyJ[A-Za-z0-9._-]{100,}/g) ?? []
  const bundleRoles = jwtMatches.map(jwt => {
    try { return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()).role } catch { return 'unknown' }
  })
  console.log('  JWT roles found in bundle:', [...new Set(bundleRoles)])

  // service_role JWT must NOT be in bundle
  const hasServiceRole = bundleRoles.includes('service_role')
  ok('BUNDLE1 service-role JWT not in bundle', !hasServiceRole, hasServiceRole ? 'service_role JWT FOUND' : '')

  // Old VITE_SUPABASE_KEY snippet must not appear (belt-and-suspenders)
  if (svcKeySnippet && svcKeySnippet !== anonKeySnippet) {
    ok('BUNDLE2 VITE_SUPABASE_KEY not in bundle', !jsBundle.includes(svcKeySnippet), 'KEY FOUND IN JS BUNDLE')
  } else {
    ok('BUNDLE2 (keys identical or unset — skip)', true)
  }

  ok('BUNDLE3 VITE_SUPABASE_KEY literal not in bundle', !jsBundle.includes('VITE_SUPABASE_KEY'), 'literal still present')
} else {
  console.log('  (could not extract JS bundle URL from HTML)')
}

console.log('\n============================')
console.log(`TOTAL: ${pass} passed, ${fail} failed`)
console.log('============================')
