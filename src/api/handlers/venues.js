import { getAdminClient } from '../supabaseServer.js'
import { serverError, badRequest, notFound } from '../errors.js'

// UUID pattern (accepts any RFC 4122 variant — venues.id is a plain uuid)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MAX_FILTER_LEN    = 100
const VALID_LIST_STATUS = ['active', 'merged', 'all']
const VALID_ORDER       = ['events', 'name', 'city']
const DEFAULT_LIMIT     = 100
const MAX_LIMIT         = 200

// Escapes PostgREST ilike wildcards (mirrors events.js's escapeIlike — kept
// as a separate small copy rather than a shared import, same reasoning as
// events.js's own parseMultiValue: this module doesn't otherwise import
// from events.js, and the two handlers are intentionally decoupled).
export function escapeIlike(term) {
  return term.replace(/[%_]/g, c => `\\${c}`)
}

// Comma-joined multi-value query param → deduped, trimmed array (UX loop 3
// — filter chips; mirrors nav-config.js's decodeMultiValue on the frontend).
export function parseMultiValue(raw, maxItems, maxLen) {
  if (!raw) return []
  const seen = new Set()
  const out = []
  for (const part of String(raw).split(',')) {
    const v = part.trim().slice(0, maxLen)
    if (!v || seen.has(v)) continue
    seen.add(v)
    out.push(v)
    if (out.length >= maxItems) break
  }
  return out
}

// Builds a safe .or() filter string ORing multiple ilike conditions on one
// column. Only escapeIlike'd wildcards reach the pattern itself; comma and
// parenthesis — the two characters with syntactic meaning in a PostgREST
// .or() expression — are stripped from each term before it's placed in the
// expression, so a search/city term can never inject additional filter
// clauses (the same risk conflicts.js's geo-entity search avoids by using
// two separate .ilike() calls instead of .or() — .or() is used here only
// because these terms need to OR-combine, and the injection-relevant
// characters are neutralized directly rather than avoiding .or() entirely).
export function buildIlikeOrExpr(column, terms) {
  return terms
    .map(t => `${column}.ilike.%${escapeIlike(t).replace(/[,()]/g, '')}%`)
    .join(',')
}

export async function search(req, res, _user) {
  const q = (req.query.q ?? '').trim()
  const limit = Math.min(parseInt(req.query.limit ?? '20', 10) || 20, 50)

  if (!q) return badRequest(res, 'missing_q')

  const db = getAdminClient()

  const { data, error } = await db
    .from('venues')
    .select('id, canonical_name, city, lat, lng, merged_into')
    .is('merged_into', null)
    .not('lat', 'is', null)
    .ilike('canonical_name', `%${q}%`)
    .limit(limit)

  if (error) return serverError(res, 'venue search failed', error)

  res.status(200).json({ ok: true, venues: data })
}

// GET /api/admin/venues/duplicates
// Read-only scan of active venues for likely-duplicate groups. Groups by an
// accent/punctuation-normalized canonical_name, then classifies each multi-row
// group into a bucket the operator can act on:
//   null_city    — one member has city=NULL, coords <200m (the generator's class)
//   city_variant — same coords <1km, different non-null city strings (the case
//                  no generator can judge — needs a human to pick keep)
//   distinct     — same name but >1km apart (usually legitimately different venues)
// Each group returns its members + bucket + max pairwise distance, so the UI can
// pre-fill a manual merge proposal. On-demand only (not per-keystroke).
function normalizeName(s) {
  return (s ?? '')
    .toLowerCase()
    .normalize('NFD').replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

function haversineKm(lat1, lng1, lat2, lng2) {
  if (lat1 == null || lat2 == null || lng1 == null || lng2 == null) return null
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

export async function duplicates(req, res, _user) {
  const db = getAdminClient()

  // Page through all active venues (≈2k rows).
  const all = []
  const PAGE = 1000
  for (let page = 0; page < 20; page++) {
    const { data, error } = await db
      .from('venues')
      .select('id, canonical_name, city, lat, lng, event_count')
      .is('merged_into', null)
      .range(page * PAGE, page * PAGE + PAGE - 1)
    if (error) return serverError(res, 'duplicates scan failed', error)
    if (!data || data.length === 0) break
    all.push(...data)
    if (data.length < PAGE) break
  }

  // Group by normalized name.
  const byName = new Map()
  for (const v of all) {
    const k = normalizeName(v.canonical_name)
    if (!k) continue
    if (!byName.has(k)) byName.set(k, [])
    byName.get(k).push(v)
  }

  const groups = []
  for (const [key, members] of byName) {
    if (members.length < 2) continue

    // Max pairwise distance across the group (null if any member lacks coords).
    let maxDist = 0
    let anyNullDist = false
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const d = haversineKm(members[i].lat, members[i].lng, members[j].lat, members[j].lng)
        if (d == null) anyNullDist = true
        else if (d > maxDist) maxDist = d
      }
    }

    const cities = new Set(members.map(m => m.city).filter(Boolean))
    const hasNullCity = members.some(m => !m.city)

    let bucket
    if (hasNullCity && cities.size <= 1 && (anyNullDist || maxDist < 0.2)) {
      bucket = 'null_city'
    } else if (cities.size > 1 && !anyNullDist && maxDist < 1) {
      bucket = 'city_variant'
    } else {
      bucket = 'distinct'
    }

    groups.push({
      key,
      bucket,
      distance_km: anyNullDist ? null : Number(maxDist.toFixed(3)),
      members: members.map(m => ({
        id: m.id,
        canonical_name: m.canonical_name,
        city: m.city,
        event_count: m.event_count,
        lat: m.lat,
        lng: m.lng,
      })),
    })
  }

  // Priority order: city_variant (highest operator value) → null_city → distinct;
  // within a bucket, larger groups / more events first.
  const bucketRank = { city_variant: 0, null_city: 1, distinct: 2 }
  groups.sort((a, b) => {
    if (bucketRank[a.bucket] !== bucketRank[b.bucket]) return bucketRank[a.bucket] - bucketRank[b.bucket]
    const evA = a.members.reduce((n, m) => n + (m.event_count ?? 0), 0)
    const evB = b.members.reduce((n, m) => n + (m.event_count ?? 0), 0)
    return evB - evA
  })

  const counts = groups.reduce((acc, g) => { acc[g.bucket] = (acc[g.bucket] ?? 0) + 1; return acc }, {})
  res.status(200).json({ ok: true, groups, counts, scanned: all.length })
}

// GET /api/admin/venues
export async function list(req, res, _user) {
  // search/city: multiple comma-joined values combine with OR within the
  // dimension (UX loop 3 — same product rule as Events' provider/status,
  // "different dimensions AND, same dimension values OR"). A single value
  // round-trips exactly as before (one ilike condition either way).
  const search = parseMultiValue(req.query.search, 10, MAX_FILTER_LEN)
  const city   = parseMultiValue(req.query.city, 10, MAX_FILTER_LEN)
  const noCity = req.query.no_city === 'true' || req.query.no_city === '1'
  const status = req.query.status ?? 'active'
  const order  = req.query.order ?? 'events'

  if (!VALID_LIST_STATUS.includes(status)) return badRequest(res, 'invalid_status')
  if (!VALID_ORDER.includes(order))        return badRequest(res, 'invalid_order')

  let limit  = parseInt(req.query.limit ?? String(DEFAULT_LIMIT), 10)
  let offset = parseInt(req.query.offset ?? '0', 10)
  if (!Number.isFinite(limit)  || limit  <= 0) limit  = DEFAULT_LIMIT
  if (!Number.isFinite(offset) || offset <  0) offset = 0
  limit = Math.min(limit, MAX_LIMIT)

  const db = getAdminClient()
  let q = db
    .from('venues_catalog')
    .select('*', { count: 'exact' })
    .range(offset, offset + limit - 1)

  if (search.length === 1) q = q.ilike('canonical_name', `%${escapeIlike(search[0])}%`)
  else if (search.length > 1) q = q.or(buildIlikeOrExpr('canonical_name', search))
  if (city.length === 1) q = q.ilike('city', `%${escapeIlike(city[0])}%`)
  else if (city.length > 1) q = q.or(buildIlikeOrExpr('city', city))
  if (noCity)              q = q.is('city', null)
  if (status === 'active') q = q.is('merged_into', null)
  if (status === 'merged') q = q.not('merged_into', 'is', null)

  if (order === 'name')   q = q.order('canonical_name', { ascending: true })
  if (order === 'events') q = q.order('real_event_count', { ascending: false })
  if (order === 'city')   q = q.order('city', { ascending: true, nullsFirst: false })

  const { data, error, count } = await q
  if (error) return serverError(res, 'venue list failed', error)

  // Drift filter stays client-side (no stored column on the view to filter against).
  res.status(200).json({ ok: true, venues: data ?? [], total: count ?? 0 })
}

// GET /api/admin/venues/:id
export async function detail(req, res, _user, venueId) {
  if (!UUID_RE.test(venueId)) return badRequest(res, 'invalid_venue_id')

  const db = getAdminClient()

  // The venue row itself is mandatory — fetch it first.
  const { data: venue, error: venueErr } = await db
    .from('venues_catalog')
    .select('*')
    .eq('id', venueId)
    .single()

  if (venueErr) {
    if (venueErr.code === 'PGRST116') return notFound(res, 'venue_not_found')
    return serverError(res, 'venue detail fetch failed', venueErr)
  }
  if (!venue) return notFound(res, 'venue_not_found')

  // Sub-resource queries fan out in parallel. Each may fail independently —
  // failures are reported via section_errors + partial flag, never fatal.
  const section_errors = {}
  let partial = false

  const settle = async (key, promise) => {
    try {
      const { data, error } = await promise
      if (error) {
        section_errors[key] = error.message ?? 'query_failed'
        partial = true
        return null
      }
      return data ?? []
    } catch (e) {
      section_errors[key] = e?.message ?? 'query_failed'
      partial = true
      return null
    }
  }

  const [events, merge_history, mutations, rules, venueGenreIds] = await Promise.all([
    settle('events',
      db.from('events')
        .select('id, title, venue_name, city, year, month, day, provider, venue_fingerprint')
        .eq('venue_id', venueId)
        .order('year',  { ascending: false })
        .order('month', { ascending: false })
        .order('day',   { ascending: false })
        .limit(20)),
    settle('merge_history',
      db.from('venue_merge_event_log')
        .select('id, candidate_id, event_id, old_venue_id, new_venue_id, old_fingerprint, new_fingerprint, merged_at')
        .or(`old_venue_id.eq.${venueId},new_venue_id.eq.${venueId}`)
        .order('merged_at', { ascending: false })
        .limit(20)),
    settle('mutations',
      db.from('venue_mutations')
        .select('id, mutation_type, provider, occurred_at, old_value, new_value')
        .eq('venue_id', venueId)
        .order('occurred_at', { ascending: false })
        .limit(10)),
    settle('rules',
      db.from('canonical_rules')
        .select('id, match_raw_location, match_provider, type, scope, source, confidence, notes, created_by, created_at, venue_id')
        .or(`venue_id.eq.${venueId},match_raw_location.eq.${venue.canonical_name}`)
        .order('created_at', { ascending: false })
        .limit(10)),
    settle('venue_genre_ids',
      db.from('venue_genres')
        .select('genre_id')
        .eq('venue_id', venueId)),
  ])

  // Resolve genre IDs to full GenreSummary objects, ordered by display_order.
  // Two flat queries — consistent with the repository pattern (no nested selects).
  let genres = []
  if (venueGenreIds && venueGenreIds.length > 0) {
    const genreIds = venueGenreIds.map(r => r.genre_id)
    const { data: genreRows, error: genreErr } = await db
      .from('genres')
      .select('id, slug, name')
      .in('id', genreIds)
      .eq('is_active', true)
      .order('display_order')
      .order('name')
    if (genreErr) {
      section_errors['genres'] = genreErr.message ?? 'query_failed'
      partial = true
    } else {
      genres = genreRows ?? []
    }
  }

  // If merged, fetch the winning venue (minimal projection).
  let merged_into_venue = null
  if (venue.merged_into) {
    merged_into_venue = await settle('merged_into_venue',
      db.from('venues')
        .select('id, canonical_name, city, fingerprint')
        .eq('id', venue.merged_into)
        .single())
  }

  res.status(200).json({
    ok: true,
    partial,
    section_errors,
    venue,
    genres,
    events,
    merge_history,
    mutations,
    rules,
    merged_into_venue,
  })
}

// Maps an edit_venue RPC error to an HTTP status + sanitized client payload.
// RPC messages use a stable 'code:field:detail' prefix split on ':'.
function mapEditError(err) {
  const msg   = err?.message ?? ''
  const parts = msg.split(':')
  const code  = (parts[0] ?? '').trim()
  const field = (parts[1] ?? '').trim() || undefined

  switch (code) {
    case 'venue not found':     return { status: 404, body: { ok: false, error: 'venue_not_found' } }
    case 'venue is merged':     return { status: 409, body: { ok: false, error: 'venue_is_merged' } }
    case 'no changes':          return { status: 409, body: { ok: false, error: 'no_changes' } }
    case 'empty fields':        return { status: 400, body: { ok: false, error: 'missing_fields' } }
    case 'unknown field':       return { status: 400, body: { ok: false, error: 'unknown_field', field } }
    case 'invalid_type':        return { status: 400, body: { ok: false, error: 'invalid_type', field } }
    case 'invalid_value':       return { status: 400, body: { ok: false, error: 'invalid_value', field } }
    case 'invalid_coordinates': return { status: 400, body: { ok: false, error: 'invalid_coordinates' } }
    case 'invalid actor':       return { status: 400, body: { ok: false, error: 'invalid_actor' } }
    default:                    return null
  }
}

// Maps a create_manual_venue RPC error to an HTTP status + sanitized client payload.
// Error messages use the same 'code:field:detail' format as edit_venue.
function mapCreateError(err) {
  const msg   = err?.message ?? ''
  const parts = msg.split(':')
  const code  = (parts[0] ?? '').trim()
  const field = (parts[1] ?? '').trim() || undefined

  switch (code) {
    case 'required':           return { status: 422, body: { ok: false, error: 'required', field } }
    case 'invalid_type':       return { status: 400, body: { ok: false, error: 'invalid_type', field } }
    case 'invalid_value':      return { status: 400, body: { ok: false, error: 'invalid_value', field } }
    case 'invalid_coordinates':return { status: 400, body: { ok: false, error: 'invalid_coordinates' } }
    case 'invalid actor':      return { status: 400, body: { ok: false, error: 'invalid_actor' } }
    case 'unknown field':      return { status: 400, body: { ok: false, error: 'unknown_field', field } }
    case 'empty fields':       return { status: 400, body: { ok: false, error: 'missing_fields' } }
    case 'duplicate_venue':    return { status: 409, body: { ok: false, error: 'duplicate_venue' } }
    default:                   return null
  }
}

// POST /api/admin/venues
export async function create(req, res, user) {
  const body = req.body ?? {}

  // Never accept created_by, origin, or actor from the browser.
  // Actor comes exclusively from the authenticated session.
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

  const { data, error } = await db.rpc('create_manual_venue', {
    p_fields:          fields,
    p_actor:           actor,
    p_override_reason: override_reason,
  })

  if (error) {
    const mapped = mapCreateError(error)
    if (mapped) return res.status(mapped.status).json(mapped.body)
    return serverError(res, 'create_manual_venue rpc failed', error)
  }

  if (!data || data.ok !== true) {
    return serverError(res, 'create_manual_venue returned non-ok', data)
  }

  // Fetch the full venue record so the client can navigate to the detail panel.
  const { data: venue, error: fetchErr } = await db
    .from('venues_catalog')
    .select('*')
    .eq('id', data.venue_id)
    .single()

  if (fetchErr) return serverError(res, 'venue fetch after create failed', fetchErr)

  return res.status(201).json({ ok: true, venue_id: data.venue_id, venue })
}

// PATCH /api/admin/venues/:id
export async function update(req, res, user, venueId) {
  if (!UUID_RE.test(venueId)) return badRequest(res, 'invalid_venue_id')

  const body   = req.body ?? {}
  const fields = body.fields

  if (fields == null || typeof fields !== 'object' || Array.isArray(fields)) {
    return badRequest(res, 'missing_fields')
  }
  if (Object.keys(fields).length === 0) return badRequest(res, 'missing_fields')

  // Actor identity is taken exclusively from the authenticated operator session.
  const actor = user.email

  const db = getAdminClient()

  const { data, error } = await db.rpc('edit_venue', {
    p_venue_id: venueId,
    p_fields:   fields,
    p_actor:    actor,
  })

  if (error) {
    const mapped = mapEditError(error)
    if (mapped) return res.status(mapped.status).json(mapped.body)
    return serverError(res, 'edit_venue rpc failed', error)
  }

  if (!data || data.ok !== true) {
    return serverError(res, 'edit_venue returned non-ok', data)
  }

  // Re-fetch authoritative state from the catalog view so the client can
  // update its detail panel without a second round-trip. A re-fetch failure
  // is a 500 (never venue:null) — the edit committed, but state is unknown.
  const { data: venue, error: refetchErr } = await db
    .from('venues_catalog')
    .select('*')
    .eq('id', venueId)
    .single()

  if (refetchErr) return serverError(res, 'venue re-fetch after edit failed', refetchErr)

  res.status(200).json({
    ok:           true,
    changes:      data.changes,
    diff:         data.diff,
    city_warning: data.city_warning ?? null,
    venue,
  })
}
