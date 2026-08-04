import { randomUUID } from 'crypto'
import { getAdminClient } from '../supabaseServer.js'
import { badRequest, notFound, conflict, serverError } from '../errors.js'

// Fields the operator may supply on create/update.
// actor/status/provider/id are never accepted from the body.
const ALLOWED_CREATE_FIELDS = [
  'title', 'venue_id', 'year', 'month', 'day',
  'start_time', 'timezone',
  'artist_name', 'artist_profile_url',
  'description', 'image_url',
  'price_min', 'price_max', 'currency',
  'ticket_url', 'category',
  'source_url', 'extraction_meta',
]
const ALLOWED_UPDATE_FIELDS = [
  'title', 'year', 'month', 'day',
  'start_time', 'timezone',
  'artist_name', 'artist_profile_url',
  'description', 'image_url',
  'price_min', 'price_max', 'currency',
  'ticket_url', 'category',
  'source_url', 'extraction_meta',
]

// ─── helpers ────────────────────────────────────────────────────────────────

async function auditEvent(db, eventId, actor, actionType, beforeState, afterState, notes) {
  try {
    await db.from('editorial_actions').insert({
      actor,
      action_type: actionType,
      entity_type: 'event',
      entity_id: String(eventId),
      before_state: beforeState,
      after_state: afterState,
      notes: notes ?? null,
    })
  } catch (_) {
    // Non-fatal — audit failure must not block the primary action.
  }
}

function pickFields(body, allowed) {
  const out = {}
  for (const k of allowed) {
    if (Object.prototype.hasOwnProperty.call(body, k)) out[k] = body[k]
  }
  return out
}

async function fetchEvent(db, id) {
  const { data, error } = await db
    .from('events')
    .select('*')
    .eq('id', id)
    .single()
  if (error) return null
  return data
}

async function resolveVenue(db, venueId) {
  const { data, error } = await db
    .from('venues')
    .select('id, canonical_name, lat, lng, merged_into, city, region, geo_confidence')
    .eq('id', venueId)
    .single()
  if (error || !data) return { venue: null, error: 'venue_not_found' }
  if (data.merged_into)  return { venue: null, error: 'venue_merged' }
  if (!data.lat || !data.lng) return { venue: null, error: 'venue_missing_coordinates' }
  return { venue: data, error: null }
}

function buildDedupeKey(title, venueName, year, month, day) {
  const slug = title.toLowerCase().replace(/[^a-z0-9]/g, '')
  return `manual::${slug}::${venueName}::${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')}`
}

export function isManualId(id) {
  return typeof id === 'string' && id.startsWith('manual-')
}

// ─── unified catalog: list ──────────────────────────────────────────────────
//
// Lightweight list projection — enough for the catalog table + data-quality
// warnings without pulling full rows (extraction_meta, raw geo fields, etc.)
// for every event. Detail projection (get()) selects '*' for one row.

const LIST_COLUMNS = [
  'id', 'title', 'status', 'provider', 'year', 'month', 'day', 'start_time',
  'venue_id', 'venue_name', 'city', 'region',
  'media', 'ticket_url', 'source_url',
  'created_by', 'published_by', 'cancelled_by',
].join(', ')

const MAX_LIST_LIMIT     = 200
const DEFAULT_LIST_LIMIT = 50
const VALID_ORIGIN       = ['all', 'manual', 'provider']
const VALID_TEMPORAL     = ['all', 'upcoming', 'past']
const VALID_SORT         = ['date_asc', 'date_desc']
const MAX_SEARCH_LEN     = 100
const MAX_PROVIDER_LEN   = 50
const MAX_CITY_LEN       = 100

export function todayPartsInBuenosAires() {
  // Argentina is UTC-3, no DST — a fixed-offset computation is fine here and
  // avoids depending on ICU/timezone data being present in the runtime.
  const now = new Date(Date.now() - 3 * 60 * 60 * 1000)
  return { y: now.getUTCFullYear(), m: now.getUTCMonth() + 1, d: now.getUTCDate() }
}

// Parses a "YYYY-MM-DD" query param into { y, m, d } or null. Never throws.
export function parseDateParam(raw) {
  if (typeof raw !== 'string') return null
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return null
  const y = parseInt(m[1], 10), mo = parseInt(m[2], 10), d = parseInt(m[3], 10)
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
  return { y, m: mo, d }
}

// Pure request → normalized-query-params extraction, no DB access. Isolated
// so its validation/fallback/clamping rules (origin/temporal/sort enums,
// search escaping, limit clamping, date parsing, the provider+manual-origin
// conflict) can be unit-tested without a live Supabase client.
//
// Returns { error: 'code' } instead of parsed params when the request itself
// is invalid (currently only the provider+manual-origin combination).
export function parseListQuery(q) {
  q = q ?? {}

  const origin   = VALID_ORIGIN.includes(q.origin) ? q.origin : 'all'
  const temporal = VALID_TEMPORAL.includes(q.temporal) ? q.temporal : 'upcoming'
  const sort     = VALID_SORT.includes(q.sort) ? q.sort : 'date_asc'

  const search   = (q.search ?? '').trim().slice(0, MAX_SEARCH_LEN)
  const provider = (q.provider ?? '').trim().slice(0, MAX_PROVIDER_LEN)
  const city     = (q.city ?? '').trim().slice(0, MAX_CITY_LEN)
  const venueId  = (q.venue_id ?? '').trim()
  const status   = (q.status ?? '').trim()

  if (provider && origin === 'manual') return { error: 'provider_filter_incompatible_with_manual_origin' }

  let limit  = parseInt(q.limit ?? String(DEFAULT_LIST_LIMIT), 10)
  let offset = parseInt(q.offset ?? '0', 10)
  if (!Number.isFinite(limit)  || limit  <= 0) limit  = DEFAULT_LIST_LIMIT
  if (!Number.isFinite(offset) || offset <  0) offset = 0
  limit = Math.min(limit, MAX_LIST_LIMIT)

  const dateFrom = parseDateParam(q.date_from)
  const dateTo   = parseDateParam(q.date_to)

  return { origin, temporal, sort, search, provider, city, venueId, status, limit, offset, dateFrom, dateTo }
}

// Escapes PostgREST ilike wildcards in a user-supplied search term so `%`/`_`
// are matched literally rather than as pattern metacharacters.
export function escapeIlike(term) {
  return term.replace(/[%_]/g, c => `\\${c}`)
}

export async function list(req, res, _user) {
  const parsed = parseListQuery(req.query)
  if (parsed.error) return badRequest(res, parsed.error)

  const { origin, temporal, sort, search, provider, city, venueId, status, limit, offset, dateFrom, dateTo } = parsed

  const db = getAdminClient()
  let query = db.from('events').select(LIST_COLUMNS, { count: 'exact' })

  if (origin === 'manual')   query = query.eq('provider', 'manual')
  if (origin === 'provider') query = query.neq('provider', 'manual')
  if (provider)               query = query.eq('provider', provider)
  if (venueId)                query = query.eq('venue_id', venueId)
  if (city)                   query = query.ilike('city', `%${city}%`)
  if (status)                 query = query.eq('status', status)
  if (search)                 query = query.ilike('title', `%${escapeIlike(search)}%`)

  const { y, m, d } = todayPartsInBuenosAires()
  if (temporal === 'upcoming') {
    query = query.or(`year.gt.${y},and(year.eq.${y},month.gt.${m}),and(year.eq.${y},month.eq.${m},day.gte.${d})`)
  } else if (temporal === 'past') {
    query = query.or(`year.lt.${y},and(year.eq.${y},month.lt.${m}),and(year.eq.${y},month.eq.${m},day.lt.${d})`)
  }

  if (dateFrom) query = query.or(`year.gt.${dateFrom.y},and(year.eq.${dateFrom.y},month.gt.${dateFrom.m}),and(year.eq.${dateFrom.y},month.eq.${dateFrom.m},day.gte.${dateFrom.d})`)
  if (dateTo)   query = query.or(`year.lt.${dateTo.y},and(year.eq.${dateTo.y},month.lt.${dateTo.m}),and(year.eq.${dateTo.y},month.eq.${dateTo.m},day.lte.${dateTo.d})`)

  const ascending = sort === 'date_asc'
  query = query
    .order('year',  { ascending })
    .order('month', { ascending })
    .order('day',   { ascending })
    .order('id',    { ascending: true }) // stable tiebreaker for identical dates
    .range(offset, offset + limit - 1)

  const { data, error, count } = await query
  if (error) return serverError(res, 'events list failed', error)

  res.status(200).json({
    ok: true,
    events: data ?? [],
    total: count ?? 0,
    limit,
    offset,
  })
}

// ─── unified catalog: detail ────────────────────────────────────────────────
//
// Works for both manual (id starts with 'manual-') and provider events (any
// other id). Read-only for provider rows — callers must not expose write
// affordances for them; that policy lives in the client, not here, but this
// handler does add an `is_manual` flag so the client never has to re-derive
// origin from the id prefix.

export async function get(req, res, _user, id) {
  const db = getAdminClient()
  const event = await fetchEvent(db, id)
  if (!event) return notFound(res)
  res.status(200).json({ ok: true, event: { ...event, is_manual: isManualId(event.id) } })
}

export async function create(req, res, user) {
  const body = req.body ?? {}
  const fields = pickFields(body, ALLOWED_CREATE_FIELDS)

  // Required field validation
  const missing = ['title', 'venue_id', 'year', 'month', 'day'].filter(f => !fields[f])
  if (missing.length) return badRequest(res, `missing_fields:${missing.join(',')}`)

  const db = getAdminClient()

  // Venue validation
  const { venue, error: venueErr } = await resolveVenue(db, fields.venue_id)
  if (venueErr) return badRequest(res, venueErr)

  const id = `manual-${randomUUID()}`
  const dedup_key = buildDedupeKey(fields.title, venue.canonical_name, fields.year, fields.month, fields.day)

  const row = {
    id,
    provider: 'manual',
    status: 'draft',
    dedup_key,
    venue_id: venue.id,
    venue_name: venue.canonical_name,
    lat: venue.lat,
    lng: venue.lng,
    city: venue.city ?? null,
    region: venue.region ?? 'unknown',
    geo_confidence: venue.geo_confidence ?? null,
    created_by: user.email,
    description: '',
    category: 'other',
    ...fields,
    // Never accept these from body:
    actor: undefined,
    published_by: undefined,
    cancelled_by: undefined,
  }
  // Remove undefined keys
  for (const k of Object.keys(row)) { if (row[k] === undefined) delete row[k] }

  // Build media array from image_url if provided
  if (fields.image_url) {
    row.media = [{ url: fields.image_url, type: 'image' }]
    delete row.image_url
  }

  const { data, error } = await db.from('events').insert(row).select().single()
  if (error) {
    if (error.code === '23505') return conflict(res, 'duplicate_event')
    return serverError(res, 'event insert failed', error)
  }

  await auditEvent(db, id, user.email, 'event_created', null, { status: 'draft' })

  res.status(201).json({ ok: true, event: data })
}

export async function update(req, res, user, id) {
  if (!id.startsWith('manual-')) return notFound(res)

  const db = getAdminClient()
  const existing = await fetchEvent(db, id)
  if (!existing) return notFound(res)
  if (existing.status !== 'draft') return conflict(res, 'not_a_draft')

  const body = req.body ?? {}
  const fields = pickFields(body, ALLOWED_UPDATE_FIELDS)

  // Reject attempts to change status directly
  if ('status' in body) return badRequest(res, 'status_change_not_allowed')
  if (Object.keys(fields).length === 0) return badRequest(res, 'no_fields')

  const update = { ...fields, updated_by: user.email }
  if (fields.image_url) {
    update.media = [{ url: fields.image_url, type: 'image' }]
    delete update.image_url
  }

  const { data, error } = await db
    .from('events').update(update).eq('id', id).select().single()
  if (error) return serverError(res, 'event update failed', error)

  await auditEvent(db, id, user.email, 'event_updated',
    pickFields(existing, ALLOWED_UPDATE_FIELDS),
    pickFields(fields, ALLOWED_UPDATE_FIELDS))

  res.status(200).json({ ok: true, event: data })
}

export async function publish(req, res, user, id) {
  if (!id.startsWith('manual-')) return notFound(res)

  const db = getAdminClient()
  const existing = await fetchEvent(db, id)
  if (!existing) return notFound(res)
  if (existing.status !== 'draft') return conflict(res, 'invalid_transition')

  // Re-validate venue on publish
  const { error: venueErr } = await resolveVenue(db, existing.venue_id)
  if (venueErr) return badRequest(res, venueErr)

  const { data, error } = await db
    .from('events')
    .update({
      status: 'published',
      published_by: user.email,
      published_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select()
    .single()

  if (error) return serverError(res, 'event publish failed', error)

  await auditEvent(db, id, user.email, 'event_published',
    { status: 'draft' }, { status: 'published', published_by: user.email })

  res.status(200).json({ ok: true, event: data })
}

export async function cancel(req, res, user, id) {
  if (!id.startsWith('manual-')) return notFound(res)

  const body = req.body ?? {}
  const reason = (body.reason ?? '').trim()
  if (!reason) return badRequest(res, 'cancellation_reason_required')

  const db = getAdminClient()
  const existing = await fetchEvent(db, id)
  if (!existing) return notFound(res)
  if (existing.status !== 'published') return conflict(res, 'invalid_transition')

  const { data, error } = await db
    .from('events')
    .update({
      status: 'cancelled',
      cancelled_by: user.email,
      cancelled_at: new Date().toISOString(),
      cancellation_reason: reason,
    })
    .eq('id', id)
    .select()
    .single()

  if (error) return serverError(res, 'event cancel failed', error)

  await auditEvent(db, id, user.email, 'event_cancelled',
    { status: 'published' }, { status: 'cancelled', cancelled_by: user.email, reason })

  res.status(200).json({ ok: true, event: data })
}

export async function audit(req, res, _user, id) {
  if (!id.startsWith('manual-')) return notFound(res)

  const db = getAdminClient()
  const { data, error } = await db
    .from('editorial_actions')
    .select('id, actor, action_type, before_state, after_state, notes, created_at')
    .eq('entity_id', id)
    .order('created_at', { ascending: true })

  if (error) return serverError(res, 'audit fetch failed', error)
  res.status(200).json({ ok: true, entries: data })
}
