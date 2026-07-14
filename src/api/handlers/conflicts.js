import { getAdminClient } from '../supabaseServer.js'
import { serverError, badRequest, notFound, conflict as conflictRes } from '../errors.js'

const ACTIVE_STATUSES = ['open', 'in_review', 'resolution_failed']

// GET /api/admin/conflicts
export async function list(req, res, _user) {
  const db = getAdminClient()
  const { data, error } = await db
    .from('resolution_conflicts')
    .select('*')
    .in('status', ACTIVE_STATUSES)
    .order('affected_count', { ascending: false })

  if (error) return serverError(res, 'conflicts list failed', error)
  res.status(200).json({ ok: true, rows: data ?? [], total: (data ?? []).length })
}

// GET /api/admin/conflicts/:id/events
export async function events(req, res, _user, conflictId) {
  const db = getAdminClient()

  const { data: c, error: ce } = await db
    .from('resolution_conflicts')
    .select('sample_event_ids')
    .eq('id', conflictId)
    .maybeSingle()

  if (ce)  return serverError(res, 'conflict events lookup failed', ce)
  if (!c)  return notFound(res, 'conflict_not_found')

  const ids = c.sample_event_ids ?? []
  if (ids.length === 0) return res.status(200).json({ ok: true, events: [] })

  const { data, error } = await db
    .from('events')
    .select('title, venue_name, city, geo_confidence, geo_source')
    .in('id', ids)

  if (error) return serverError(res, 'conflict sample events failed', error)
  res.status(200).json({ ok: true, events: data ?? [] })
}

// GET /api/admin/conflicts/:id/rules
export async function rules(req, res, _user, conflictId) {
  const db = getAdminClient()

  const { data: c, error: ce } = await db
    .from('resolution_conflicts')
    .select('raw_value')
    .eq('id', conflictId)
    .maybeSingle()

  if (ce)  return serverError(res, 'conflict rules lookup failed', ce)
  if (!c)  return notFound(res, 'conflict_not_found')

  if (c.raw_value === null) return res.status(200).json({ ok: true, rules: [] })

  const { data, error } = await db
    .from('canonical_rules')
    .select('id, match_provider, geo_entity_id, type, scope, source, notes, created_at')
    .eq('match_raw_location', c.raw_value)
    .order('created_at', { ascending: false })

  if (error) return serverError(res, 'canonical rules lookup failed', error)
  res.status(200).json({ ok: true, rules: data ?? [] })
}

// GET /api/admin/geo-entities
// Without ?q= : returns full list (legacy — used by non-VENUE_WITHOUT_GEO paths for now)
// With    ?q= : returns ≤20 search results ranked exact/prefix/fuzzy (used by GeoEntityCombobox)
export async function geoEntities(req, res, _user) {
  const q = (req.query?.q ?? '').trim()

  if (q) {
    if (q.length < 2) return badRequest(res, 'query_too_short')
    return _geoEntitySearch(res, q)
  }

  const db = getAdminClient()
  const { data, error } = await db
    .from('geo_entities')
    .select('id, display_name, level, country_code, region')
    .eq('status', 'active')
    .order('display_name')

  if (error) return serverError(res, 'geo entities list failed', error)
  res.status(200).json({ ok: true, entities: data ?? [] })
}

// GET /api/admin/geo-entities/search?q=   (explicit search sub-path)
export async function geoEntitySearch(req, res, _user) {
  const q = (req.query?.q ?? '').trim()
  if (q.length < 2) return badRequest(res, 'query_too_short')
  return _geoEntitySearch(res, q)
}

// GET /api/admin/geo-lookup?q=
// Proxies OpenStreetMap Nominatim so operators pick a validated real-world
// place instead of typing geo data by hand (name/country/region/lat/lng are
// then pre-filled into the create-entity form). Server-side so the required
// identifying User-Agent lives in one place. Only called on explicit operator
// action (button/Enter) — Nominatim's usage policy forbids autocomplete-style
// per-keystroke queries.
const NOMINATIM_URL = 'https://nominatim.openstreetmap.org/search'
const NOMINATIM_UA  = 'SafariWorkbench/1.0 (internal editorial ops)'

// Nominatim addresstype → geo_entities.level. Anything unmapped (roads,
// buildings, POIs, waterways…) is dropped from the results.
const LEVEL_BY_ADDRESSTYPE = {
  city: 'city', town: 'city', village: 'city', hamlet: 'city',
  municipality: 'city', suburb: 'city', neighbourhood: 'city',
  state: 'state', province: 'state', region: 'state', county: 'state',
  country: 'country',
}

export async function geoLookup(req, res, _user) {
  const q = (req.query?.q ?? '').trim()
  if (q.length < 2) return badRequest(res, 'query_too_short')

  const params = new URLSearchParams({
    q,
    format: 'jsonv2',
    addressdetails: '1',
    limit: '8',
    'accept-language': 'es',
  })

  let rows
  try {
    const upstream = await fetch(`${NOMINATIM_URL}?${params}`, {
      headers: { 'User-Agent': NOMINATIM_UA },
    })
    if (!upstream.ok) {
      return res.status(502).json({ ok: false, error: 'geo_lookup_upstream', upstream_status: upstream.status })
    }
    rows = await upstream.json()
  } catch (err) {
    return res.status(502).json({ ok: false, error: 'geo_lookup_unreachable' })
  }

  const results = (Array.isArray(rows) ? rows : [])
    .map(r => {
      const level = LEVEL_BY_ADDRESSTYPE[r.addresstype]
      if (!level || !r.name) return null
      const a = r.address ?? {}
      const lat = parseFloat(r.lat)
      const lng = parseFloat(r.lon)
      return {
        name:         r.name,
        display_name: r.display_name,
        level,
        country_code: a.country_code ?? null,
        region:       a.state ?? a.province ?? a.region ?? null,
        lat: Number.isFinite(lat) ? lat : null,
        lng: Number.isFinite(lng) ? lng : null,
      }
    })
    .filter(Boolean)

  res.status(200).json({ ok: true, results })
}

// Strips common Spanish/Latin accents — same map used by create_manual_venue
// (unaccent extension is not installed; see 20260630_create_manual_venue_fix_slug.sql).
function stripAccents(s) {
  return s.replace(
    /[áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ]/g,
    c => 'aaaaaeeeeiiiiooooouuuuncAAAAAEEEEIIIIOOOOOUUUUNC'['áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ'.indexOf(c)]
  )
}

async function _geoEntitySearch(res, q) {
  const db  = getAdminClient()
  const MAX = 20

  // geo_entities.ascii_name holds a pre-computed accent-free form (populated for
  // every active row) and normalized_forms/aliases hold known alternate spellings
  // and abbreviations. The operator's query is itself accent-folded so "cordoba"
  // matches ascii_name "Cordoba" the same way "córdoba" matches display_name
  // "Córdoba" — previously only display_name was searched, so an unaccented query
  // silently found nothing for entities whose display_name carries an accent.
  const qAscii = stripAccents(q)
  const SELECT = 'id, display_name, ascii_name, level, country_code, region, normalized_forms, aliases'

  // Two separate ilike queries instead of a single .or(...) filter string —
  // .or() takes a raw PostgREST filter expression, and interpolating raw user
  // input into it risks malformed or attacker-influenced filter syntax (commas/
  // parens have special meaning there). Two plain .ilike() calls avoid that.
  const [byDisplayName, byAsciiName] = await Promise.all([
    db.from('geo_entities').select(SELECT).eq('status', 'active').ilike('display_name', `%${q}%`).limit(100),
    db.from('geo_entities').select(SELECT).eq('status', 'active').ilike('ascii_name', `%${qAscii}%`).limit(100),
  ])

  if (byDisplayName.error) return serverError(res, 'geo entity search failed', byDisplayName.error)
  if (byAsciiName.error)   return serverError(res, 'geo entity search failed', byAsciiName.error)

  const seen = new Set()
  const data = []
  for (const e of [...(byDisplayName.data ?? []), ...(byAsciiName.data ?? [])]) {
    if (seen.has(e.id)) continue
    seen.add(e.id)
    data.push(e)
  }

  const lowerQ      = q.toLowerCase()
  const lowerQAscii = qAscii.toLowerCase()
  const ranked = (data ?? [])
    .map(e => {
      const name       = e.display_name.toLowerCase()
      const nameAscii  = (e.ascii_name || '').toLowerCase()
      const forms      = [...(e.normalized_forms ?? []), ...(e.aliases ?? [])].map(f => f.toLowerCase())

      const isExact  = name === lowerQ || nameAscii === lowerQAscii || forms.includes(lowerQ) || forms.includes(lowerQAscii)
      const isPrefix = name.startsWith(lowerQ) || nameAscii.startsWith(lowerQAscii)
      const isSubstr = name.includes(lowerQ) || nameAscii.includes(lowerQAscii) || forms.some(f => f.includes(lowerQ))

      const score = isExact  ? 0
                  : isPrefix ? 1
                  : isSubstr ? 2
                  : 3 // matched only via normalized_forms/aliases substring — still relevant, ranks last
      const { ascii_name, normalized_forms, aliases, ...rest } = e
      return { ...rest, _score: score }
    })
    .sort((a, b) => a._score - b._score || a.display_name.localeCompare(b.display_name))
    .slice(0, MAX)
    .map(({ _score, ...e }) => e)

  res.status(200).json({ ok: true, entities: ranked, query: q })
}

// Maps a create_geo_entity RPC error to an HTTP status + sanitized client
// payload. Error messages use the same 'code:field:detail' format as
// create_manual_venue/edit_venue.
function mapCreateGeoEntityError(err) {
  const msg   = err?.message ?? ''
  const parts = msg.split(':')
  const code  = (parts[0] ?? '').trim()
  const field = (parts[1] ?? '').trim() || undefined

  switch (code) {
    case 'required':              return { status: 422, body: { ok: false, error: 'required', field } }
    case 'invalid_type':          return { status: 400, body: { ok: false, error: 'invalid_type', field } }
    case 'invalid_value':         return { status: 400, body: { ok: false, error: 'invalid_value', field } }
    case 'invalid_coordinates':   return { status: 400, body: { ok: false, error: 'invalid_coordinates' } }
    case 'invalid actor':         return { status: 400, body: { ok: false, error: 'invalid_actor' } }
    case 'unknown field':         return { status: 400, body: { ok: false, error: 'unknown_field', field } }
    case 'empty fields':          return { status: 400, body: { ok: false, error: 'missing_fields' } }
    case 'duplicate_geo_entity':  return { status: 409, body: { ok: false, error: 'duplicate_geo_entity' } }
    default:                      return null
  }
}

// POST /api/admin/geo-entities
// Body: { fields: { display_name, level, country_code?, region?, lat?, lng? }, override_reason? }
export async function createGeoEntity(req, res, user) {
  const body = req.body ?? {}

  // Never accept created_by/actor from the browser — actor comes exclusively
  // from the authenticated session, same convention as venues.create().
  const fields = body.fields
  const override_reason = typeof body.override_reason === 'string'
    ? body.override_reason.trim() || null
    : null

  if (fields == null || typeof fields !== 'object' || Array.isArray(fields)) {
    return badRequest(res, 'missing_fields')
  }
  if (Object.keys(fields).length === 0) return badRequest(res, 'missing_fields')

  const actor = user.email
  const db = getAdminClient()

  const { data, error } = await db.rpc('create_geo_entity', {
    p_fields:          fields,
    p_actor:           actor,
    p_override_reason: override_reason,
  })

  if (error) {
    const mapped = mapCreateGeoEntityError(error)
    if (mapped) return res.status(mapped.status).json(mapped.body)
    return serverError(res, 'create_geo_entity rpc failed', error)
  }

  if (!data || data.ok !== true) {
    return serverError(res, 'create_geo_entity returned non-ok', data)
  }

  // Re-fetch the full row so the client can immediately select it.
  const { data: entity, error: fetchErr } = await db
    .from('geo_entities')
    .select('id, display_name, level, country_code, region, lat, lng')
    .eq('id', data.geo_entity_id)
    .single()

  if (fetchErr) return serverError(res, 'geo entity fetch after create failed', fetchErr)

  return res.status(201).json({ ok: true, geo_entity_id: data.geo_entity_id, entity })
}

// POST /api/admin/conflicts/:id/in-review
export async function inReview(req, res, user, conflictId) {
  return _transition(res, conflictId, 'in_review', user.email)
}

// POST /api/admin/conflicts/:id/dismiss
export async function dismiss(req, res, user, conflictId) {
  return _transition(res, conflictId, 'dismiss', user.email)
}

// POST /api/admin/conflicts/:id/provider-bug
export async function providerBug(req, res, user, conflictId) {
  return _transition(res, conflictId, 'provider_bug', user.email)
}

// POST /api/admin/conflicts/:id/resolve-rule
// Body: { geo_entity_id: string, provider_scope: string }
export async function resolveRule(req, res, user, conflictId) {
  const geo_entity_id  = (req.body?.geo_entity_id  ?? '').trim()
  const provider_scope = req.body?.provider_scope ?? null  // null = not supplied

  if (!geo_entity_id) return badRequest(res, 'missing_geo_entity_id')
  // provider_scope may be '' (global) or a provider string — null means not supplied
  if (provider_scope === null) return badRequest(res, 'missing_provider_scope')

  const db = getAdminClient()
  const { data, error } = await db.rpc('resolve_conflict_with_rule', {
    p_conflict_id:    conflictId,
    p_geo_entity_id:  geo_entity_id,
    p_provider_scope: provider_scope,
    p_actor:          user.email,
  })

  if (error) return mapConflictError(res, error, 'resolve_conflict_with_rule')
  res.status(200).json({ ok: true, conflict_id: conflictId, result: data })
}

// POST /api/admin/conflicts/:id/resolve-venue-geo
// Body: { geo_entity_id: string }
export async function resolveVenueGeo(req, res, user, conflictId) {
  const geo_entity_id = (req.body?.geo_entity_id ?? '').trim()
  if (!geo_entity_id) return badRequest(res, 'missing_geo_entity_id')

  const db = getAdminClient()
  const { data, error } = await db.rpc('resolve_conflict_venue_geo', {
    p_conflict_id:   conflictId,
    p_geo_entity_id: geo_entity_id,
    p_actor:         user.email,
  })

  if (error) return mapConflictError(res, error, 'resolve_conflict_venue_geo')
  res.status(200).json({ ok: true, conflict_id: conflictId, result: data })
}

// POST /api/admin/conflicts/:id/reconcile
// Closes a VENUE_WITHOUT_GEO conflict whose referenced venue already has valid geo_entity_id.
// No new geo selection required — the venue was already correctly tagged by a prior resolution.
export async function reconcileVenueGeo(req, res, user, conflictId) {
  const db = getAdminClient()
  const { data, error } = await db.rpc('reconcile_venue_without_geo', {
    p_conflict_id: conflictId,
    p_actor:       user.email,
  })

  if (error) return mapConflictError(res, error, 'reconcile_venue_without_geo')
  res.status(200).json({ ok: true, conflict_id: conflictId, result: data })
}

// POST /api/admin/conflicts/:id/resolve-discovery
// Body: { action: 'approve' | 'reject' }
export async function resolveDiscovery(req, res, user, conflictId) {
  const action = (req.body?.action ?? '').trim()
  if (!['approve', 'reject'].includes(action)) return badRequest(res, 'invalid_action')

  const db = getAdminClient()
  const { data, error } = await db.rpc('resolve_conflict_discovery', {
    p_conflict_id: conflictId,
    p_action:      action,
    p_actor:       user.email,
  })

  if (error) return mapConflictError(res, error, 'resolve_conflict_discovery')
  res.status(200).json({ ok: true, conflict_id: conflictId, result: data })
}

// ── Internal helpers ──────────────────────────────────────────────────────────

async function _transition(res, conflictId, action, actor) {
  const db = getAdminClient()
  const { data, error } = await db.rpc('transition_conflict', {
    p_conflict_id: conflictId,
    p_action:      action,
    p_actor:       actor,
  })

  if (error) return mapConflictError(res, error, 'transition_conflict')
  res.status(200).json({ ok: true, conflict_id: conflictId, result: data })
}

function mapConflictError(res, err, rpcName) {
  const msg  = err?.message ?? ''
  const code = msg.split('::')[0]?.trim()
  switch (code) {
    case 'not_found':            return notFound(res, 'conflict_not_found')
    case 'invalid_action':       return badRequest(res, 'invalid_action')
    case 'invalid_transition':   return conflictRes(res, 'invalid_transition')
    case 'wrong_conflict_type':  return badRequest(res, 'wrong_conflict_type')
    case 'no_rule_possible':     return badRequest(res, 'no_rule_possible')
    case 'venue_not_found':      return notFound(res, 'venue_not_found')
    case 'no_discovery_candidate': return notFound(res, 'no_discovery_candidate')
    case 'not_satisfied':          return badRequest(res, 'venue_geo_not_yet_set')
    default:                       return serverError(res, `${rpcName} failed`, err)
  }
}
