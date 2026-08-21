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

// Legacy/route-level check ONLY — retained for the mutation routes below
// (update/publish/cancel/audit), which historically address manual rows by
// their `manual-<uuid>` id prefix and reject anything else with 404 before
// even reading the row. That is a deliberate, narrow "this route only
// speaks manual-event ids" guard, not an authority/classification decision —
// it never determines whether an *already-fetched* event is editable in the
// unified catalog. See isManualEvent() below for the classification the UI
// and the read endpoints (list/get) must use instead.
export function isManualId(id) {
  return typeof id === 'string' && id.startsWith('manual-')
}

// ─── explicit origin/authority classification (Loop 2.1 correction) ────────
//
// The single source of truth for "is this event operator-editable in the
// unified catalog". Priority, per the Loop 2.1 spec:
//   1. event.is_manual, when the backend has already computed it (both list()
//      and get() always set this now — see below).
//   2. event.provider === 'manual', when only a raw row (no is_manual field)
//      is available — e.g. a caller that fetched a row before this field
//      existed, or a test fixture.
//   3. Fails CLOSED to false (read-only/provider) when neither is present —
//      missing/unknown origin must never be treated as editable.
// Never consults the event id. A provider event whose id happens to start
// with "manual-" (never true in production — ids are provider-assigned and
// provider != 'manual' — but not structurally impossible) must still be
// classified as provider-owned; a manual event with a non-standard id must
// still be classified as manual. Both are covered by rule 2 since provider
// is what's actually authoritative.
export function isManualEvent(event) {
  if (!event) return false
  if (typeof event.is_manual === 'boolean') return event.is_manual
  if (typeof event.provider === 'string') return event.provider === 'manual'
  return false // missing origin — fail closed to read-only
}

// ─── unified catalog: list ──────────────────────────────────────────────────
//
// Lightweight list projection — enough for the catalog table + data-quality
// warnings without pulling full rows (extraction_meta, raw geo fields, etc.)
// for every event. Detail projection (get()) selects '*' for one row.

const LIST_COLUMNS = [
  'id', 'title', 'status', 'provider', 'year', 'month', 'day', 'start_time',
  'venue_id', 'venue_name', 'city', 'region',
  'media', 'ticket_url', 'source_url', 'hidden_at',
  'price_min', 'price_max', 'currency',
  'created_by', 'published_by', 'cancelled_by',
].join(', ')

const MAX_LIST_LIMIT     = 200
const DEFAULT_LIST_LIMIT = 50
// Same pattern as venues.js's UUID_RE — kept local rather than shared since
// the two handlers don't otherwise import from each other.
const UUID_RE            = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VALID_ORIGIN       = ['all', 'manual', 'provider']
const VALID_TEMPORAL     = ['all', 'upcoming', 'past']
// date_* was the only sort in Loop 2.1. Loop 1A (Event Catalog table) adds
// one column-scoped asc/desc pair per column the UI can sort by — see list()
// below for how each key maps to actual .order() calls. Every added key
// sorts a single plain column already present on `events` (no join, no
// computed expression) — kept deliberately narrow, not a generic sort DSL.
const VALID_SORT = [
  'date_asc', 'date_desc',
  'venue_asc', 'venue_desc',
  'city_asc', 'city_desc',
  'provider_asc', 'provider_desc',
  'price_asc', 'price_desc',
  'status_asc', 'status_desc',
]
const VALID_VISIBILITY   = ['all', 'visible', 'hidden']
const MAX_SEARCH_LEN     = 100
const MAX_PROVIDER_LEN   = 50
const MAX_CITY_LEN       = 100

// Manual (`provider='manual'`) events use a real editorial status
// (draft/published/cancelled). Provider-sourced events never carry an
// editorial status — the column is always NULL for them (confirmed live:
// every sampled provider row has status=null; the pipeline never writes this
// column). `none` is the documented, unambiguous wire value a caller uses to
// request "no editorial status" — never an empty string, which would be
// indistinguishable from "no status filter applied".
const VALID_STATUS_VALUES = ['draft', 'published', 'cancelled', 'none']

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
// Comma-joined multi-value query param → deduped, trimmed, length-capped
// array. Mirrors nav-config.js's decodeMultiValue (kept as a separate, tiny
// copy rather than a shared import — this module must stay import-free of
// the frontend bundle, and the two have slightly different length/count
// caps per field). Empty/whitespace-only entries are dropped; a bare
// single value (no comma) round-trips as a 1-element array, so every
// existing single-value caller/URL keeps working unchanged.
function parseMultiValue(raw, maxItems, maxLen) {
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

export function parseListQuery(q) {
  q = q ?? {}

  const origin     = VALID_ORIGIN.includes(q.origin) ? q.origin : 'all'
  const temporal   = VALID_TEMPORAL.includes(q.temporal) ? q.temporal : 'upcoming'
  const sort       = VALID_SORT.includes(q.sort) ? q.sort : 'date_asc'
  const visibility = VALID_VISIBILITY.includes(q.visibility) ? q.visibility : 'all'

  // search: multiple terms combine with AND (each is its own ilike('title')
  // call — see applySharedFilters). provider/status: multiple values combine
  // with OR (a single .in() call each) — see product rule in the UX-loop-3
  // spec ("different dimensions AND, same dimension OR values").
  const search   = parseMultiValue(q.search, 10, MAX_SEARCH_LEN)
  const provider = parseMultiValue(q.provider, 20, MAX_PROVIDER_LEN)
  const city     = (q.city ?? '').trim().slice(0, MAX_CITY_LEN)
  const venueId  = (q.venue_id ?? '').trim()

  // A malformed venue_id reaches Postgres as a raw filter value and fails
  // with a generic 500 ("invalid input syntax for type uuid") rather than a
  // clear client error — validate the shape here, before any DB round trip,
  // mirroring the UUID_RE check venues.js already applies to its own
  // venue-id-bearing routes.
  if (venueId && !UUID_RE.test(venueId)) return { error: 'invalid_venue_id' }

  // Unlike origin/temporal/sort, an invalid/unrecognized status value is not
  // silently coerced to a default — it is dropped (filter not applied) so an
  // unrecognized value never accidentally narrows results to zero rows.
  const status = parseMultiValue(q.status, 4, 20).filter(s => VALID_STATUS_VALUES.includes(s))

  if (provider.length > 0 && origin === 'manual') return { error: 'provider_filter_incompatible_with_manual_origin' }

  let limit  = parseInt(q.limit ?? String(DEFAULT_LIST_LIMIT), 10)
  let offset = parseInt(q.offset ?? '0', 10)
  if (!Number.isFinite(limit)  || limit  <= 0) limit  = DEFAULT_LIST_LIMIT
  if (!Number.isFinite(offset) || offset <  0) offset = 0
  limit = Math.min(limit, MAX_LIST_LIMIT)

  const dateFrom = parseDateParam(q.date_from)
  const dateTo   = parseDateParam(q.date_to)

  return { origin, temporal, sort, search, provider, city, venueId, status, visibility, limit, offset, dateFrom, dateTo }
}

// Escapes PostgREST ilike wildcards in a user-supplied search term so `%`/`_`
// are matched literally rather than as pattern metacharacters.
export function escapeIlike(term) {
  return term.replace(/[%_]/g, c => `\\${c}`)
}

// Applies the filter dimensions shared between the main list query and the
// facet queries. `skip` lets a caller omit one dimension from its own facet
// computation (e.g. the provider facet must NOT filter by the currently
// selected `provider`, or the dropdown would collapse to a single option the
// moment an operator picks one — see "Facet semantics" in the Loop 2.1
// report). Origin/venue/temporal/date range ARE applied to facets, so facet
// options always reflect "what's available under the current scope", not
// "what's available globally regardless of scope".
export function applySharedFilters(query, parsed, skip = {}) {
  const { origin, temporal, provider, city, venueId, status, visibility, search, dateFrom, dateTo } = parsed

  if (!skip.origin) {
    if (origin === 'manual')   query = query.eq('provider', 'manual')
    if (origin === 'provider') query = query.neq('provider', 'manual')
  }
  // provider/status: multiple values combine with OR — a single value uses
  // .eq() (identical SQL to before this loop); 2+ values use .in() (same
  // "OR within one dimension" pattern already used elsewhere in this
  // codebase — see venues.js's genre-id lookup and conflicts.js's status
  // filter — rather than a hand-built .or() filter string).
  if (!skip.provider && provider?.length > 0) {
    query = provider.length === 1 ? query.eq('provider', provider[0]) : query.in('provider', provider)
  }
  if (!skip.venue && venueId)     query = query.eq('venue_id', venueId)
  if (!skip.city && city)         query = query.ilike('city', `%${city}%`)
  if (!skip.status && status?.length > 0) {
    // 'none' (status IS NULL) can't be expressed inside .in() — only handle
    // it specially when it's the SOLE selected value; a status list mixing
    // 'none' with real statuses is not currently supported (no product
    // requirement for it, and .in() + .is(null) would need an .or(), which
    // this codebase deliberately avoids for user-influenced filter values).
    if (status.length === 1) {
      query = status[0] === 'none' ? query.is('status', null) : query.eq('status', status[0])
    } else {
      query = query.in('status', status.filter(s => s !== 'none'))
    }
  }
  if (!skip.visibility && visibility === 'visible') query = query.is('hidden_at', null)
  if (!skip.visibility && visibility === 'hidden')  query = query.not('hidden_at', 'is', null)
  // search: multiple terms combine with AND — chaining .ilike('title', …)
  // more than once on the same query builder AND-combines them (same
  // established pattern as date_from/date_to below, which already chain two
  // independent .or() calls that AND together). No search-service, no
  // full-text-search extension — the smallest extension the existing ilike
  // contract supports.
  if (!skip.search) {
    for (const term of search ?? []) query = query.ilike('title', `%${escapeIlike(term)}%`)
  }

  if (!skip.temporal) {
    const { y, m, d } = todayPartsInBuenosAires()
    if (temporal === 'upcoming') {
      query = query.or(`year.gt.${y},and(year.eq.${y},month.gt.${m}),and(year.eq.${y},month.eq.${m},day.gte.${d})`)
    } else if (temporal === 'past') {
      query = query.or(`year.lt.${y},and(year.eq.${y},month.lt.${m}),and(year.eq.${y},month.eq.${m},day.lt.${d})`)
    }
  }

  if (!skip.dateRange) {
    if (dateFrom) query = query.or(`year.gt.${dateFrom.y},and(year.eq.${dateFrom.y},month.gt.${dateFrom.m}),and(year.eq.${dateFrom.y},month.eq.${dateFrom.m},day.gte.${dateFrom.d})`)
    if (dateTo)   query = query.or(`year.lt.${dateTo.y},and(year.eq.${dateTo.y},month.lt.${dateTo.m}),and(year.eq.${dateTo.y},month.eq.${dateTo.m},day.lte.${dateTo.d})`)
  }

  return query
}

const FACET_PROBE_SAFETY_CAP = 50 // hard ceiling on distinct-value probes — real cardinality is ~7

// Discovers the complete, exact set of distinct `provider` values present
// under the given (already-filtered) scope, without ever fetching event rows
// or scanning the full table. Uses a "skip scan": since PostgREST returns
// rows in ascending `provider` order, each probe fetches exactly ONE row
// (`select('provider').order('provider').gt('provider', lastSeen).limit(1)`)
// to jump directly to the next distinct value — cost is O(distinct count)
// round-trips, not O(row count). This was validated live: 7 real providers
// resolved in 7 probes regardless of the fact the table has 64k+ rows and the
// project's PostgREST instance caps any single request at 1000 rows (which
// makes a naive "select provider, dedupe client-side" approach silently
// incomplete — confirmed live: a 1000-row unsorted sample returned only
// 'alpogo', missing autoentrada/edenentradas/manual/plazadelamusica/quality/
// ticketmaster entirely).
//
// Each discovered value is then paired with an exact `head:true` count under
// the SAME scope, run in parallel. No provider list is hardcoded anywhere —
// completeness comes from the skip-scan itself, so a provider added to the
// pipeline in the future appears here automatically with zero code change.
async function discoverProviderFacets(db, parsed) {
  const distinctValues = []
  let last = null
  for (let i = 0; i < FACET_PROBE_SAFETY_CAP; i++) {
    let probe = applySharedFilters(
      db.from('events').select('provider'),
      parsed,
      { provider: true }, // never filter facets by the currently-selected provider
    ).order('provider', { ascending: true }).limit(1)
    if (last != null) probe = probe.gt('provider', last)

    const { data, error } = await probe
    if (error) return { error }
    if (!data || data.length === 0) break
    const value = data[0].provider
    if (value == null) break // NULLs sort last in ascending order — stop, don't loop forever
    distinctValues.push(value)
    last = value
  }

  const counted = await Promise.all(distinctValues.map(async (value) => {
    const { count, error } = await applySharedFilters(
      db.from('events').select('id', { count: 'exact', head: true }),
      parsed,
      { provider: true },
    ).eq('provider', value)
    return { value, count: error ? null : (count ?? 0), error }
  }))

  const firstError = counted.find(c => c.error)
  if (firstError) return { error: firstError.error }

  return { facets: counted.map(({ value, count }) => ({ value, count })).filter(f => f.count > 0) }
}

// Status facets: unlike providers, the full status vocabulary is small,
// fixed, and known (VALID_STATUS_VALUES minus the sentinel is exactly the
// manual-event lifecycle plus one "no editorial status" bucket for provider
// rows) — no discovery scan needed, just one bounded parallel count fan-out
// under the current scope (again never filtered by the currently-selected
// status, for the same reason providers aren't self-filtered).
async function computeStatusFacets(db, parsed) {
  const counted = await Promise.all(VALID_STATUS_VALUES.map(async (value) => {
    let q = applySharedFilters(db.from('events').select('id', { count: 'exact', head: true }), parsed, { status: true })
    q = value === 'none' ? q.is('status', null) : q.eq('status', value)
    const { count, error } = await q
    return { value, count: error ? null : (count ?? 0), error }
  }))
  const firstError = counted.find(c => c.error)
  if (firstError) return { error: firstError.error }
  return { facets: counted.map(({ value, count }) => ({ value, count })).filter(f => f.count > 0) }
}

// Applies the .order() calls for a given `sort` key. Every non-date key
// orders by exactly one plain column, nulls last (PostgREST default for
// ascending; explicit `nullsFirst: false` for descending so an unset venue/
// price/etc. never jumps to the top of a "highest first" sort), then always
// falls through to the same date_asc ordering as a secondary key (so rows
// sharing the same venue/city/provider/price/status still appear in a
// stable, chronological sub-order) and finally `id` as the last tiebreaker.
export function applySort(query, sort) {
  const [key, dir] = sort.split(/_(?=asc$|desc$)/)
  const ascending = dir !== 'desc'

  if (key === 'venue')    query = query.order('venue_name', { ascending, nullsFirst: !ascending ? false : undefined })
  if (key === 'city')     query = query.order('city',       { ascending, nullsFirst: !ascending ? false : undefined })
  if (key === 'provider') query = query.order('provider',   { ascending, nullsFirst: !ascending ? false : undefined })
  if (key === 'price')    query = query.order('price_min',  { ascending, nullsFirst: !ascending ? false : undefined })
  if (key === 'status')   query = query.order('status',     { ascending, nullsFirst: !ascending ? false : undefined })

  const dateAscending = key === 'date' ? ascending : true
  return query
    .order('year',  { ascending: dateAscending })
    .order('month', { ascending: dateAscending })
    .order('day',   { ascending: dateAscending })
    .order('id',    { ascending: true }) // stable tiebreaker for identical dates
}

export async function list(req, res, _user) {
  const parsed = parseListQuery(req.query)
  if (parsed.error) return badRequest(res, parsed.error)

  const { sort, limit, offset } = parsed

  const db = getAdminClient()
  let query = applySharedFilters(db.from('events').select(LIST_COLUMNS, { count: 'exact' }), parsed)
  query = applySort(query, sort).range(offset, offset + limit - 1)

  const { data, error, count } = await query
  if (error) return serverError(res, 'events list failed', error)

  // is_manual is derived from `provider` (the explicit origin contract), not
  // from the row's id — see isManualEvent() above. Added to every list row so
  // the UI never needs to re-derive origin from the id prefix either.
  const events = (data ?? []).map(e => ({ ...e, is_manual: e.provider === 'manual' }))

  res.status(200).json({
    ok: true,
    events,
    total: count ?? 0,
    limit,
    offset,
  })
}

// ─── unified catalog: facets ────────────────────────────────────────────────
//
// GET /api/admin/events/facets — a dedicated, additive, read-only endpoint
// (does not touch or duplicate the events.list route) returning the complete
// set of provider/status values available under the current filter scope,
// each with an exact count. Deliberately separate from list() rather than
// inlined into every list response: the provider skip-scan is O(distinct
// count) round-trips (~7 sequential probes in production, ~2-3s cold), which
// is cheap ONCE but would be wasteful to repeat on every page/sort/search
// keystroke-driven list refresh. The catalog UI calls this endpoint only when
// the facet-relevant scope changes (origin/venue/temporal/date range), not on
// every list refresh — see EventCatalog.jsx.
//
// Facet scope semantics (deterministic, documented contract):
//   - Respects: origin, venue_id, temporal, date_from/date_to, search, city.
//   - Does NOT respect the currently-selected `provider` filter when
//     computing provider facets, and does NOT respect the currently-selected
//     `status` filter when computing status facets — otherwise the dropdown
//     would collapse to a single remaining option the instant an operator
//     picked one, making it impossible to switch back. This is the one
//     deliberate exception to "facets reflect the current scope".
//   - Provider facets ARE constrained by the currently-selected `status`
//     filter (and vice versa) — i.e. each facet dimension ignores only
//     itself, not its sibling dimensions.
export async function facets(req, res, _user) {
  const parsed = parseListQuery(req.query)
  if (parsed.error) return badRequest(res, parsed.error)

  const db = getAdminClient()
  const [providerFacetResult, statusFacetResult] = await Promise.all([
    discoverProviderFacets(db, parsed),
    computeStatusFacets(db, parsed),
  ])

  if (providerFacetResult.error) return serverError(res, 'events provider facets failed', providerFacetResult.error)
  if (statusFacetResult.error) return serverError(res, 'events status facets failed', statusFacetResult.error)

  res.status(200).json({
    ok: true,
    facets: {
      providers: providerFacetResult.facets,
      statuses: statusFacetResult.facets,
    },
  })
}

// ─── unified catalog: detail ────────────────────────────────────────────────
//
// Works for both manual (provider==='manual') and provider events (any other
// provider value). Read-only for provider rows — callers must not expose
// write affordances for them; that policy lives in the client, not here, but
// this handler does add an `is_manual` flag (derived from `provider`, the
// explicit origin contract) so the client never has to re-derive origin from
// the id prefix.

export async function get(req, res, _user, id) {
  const db = getAdminClient()
  const event = await fetchEvent(db, id)
  if (!event) return notFound(res)
  res.status(200).json({ ok: true, event: { ...event, is_manual: event.provider === 'manual' } })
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

// ─── visibility: hide / unhide ──────────────────────────────────────────────
//
// Operator-controlled editorial visibility override (Loop 1). Independent of
// `status` (draft/published/cancelled) by design — hiding is not cancelling,
// and applies identically to manual AND provider-sourced events, unlike
// update/publish/cancel/audit above, which are deliberately manual-only.
// This is why hide/unhide do NOT use the `id.startsWith('manual-')` guard
// those routes use: visibility is not scoped to event origin.
//
// Idempotent: hiding an already-hidden event or unhiding an already-visible
// event is a no-op success, not an error — the operator's intent ("this
// should be hidden" / "this should be visible") is already satisfied.

export async function hide(req, res, user, id) {
  const db = getAdminClient()
  const existing = await fetchEvent(db, id)
  if (!existing) return notFound(res)

  if (existing.hidden_at) {
    // Already hidden — idempotent no-op, no redundant write or audit row.
    return res.status(200).json({ ok: true, event: existing })
  }

  const hidden_at = new Date().toISOString()
  const { data, error } = await db
    .from('events')
    .update({ hidden_at })
    .eq('id', id)
    .select()
    .single()

  if (error) return serverError(res, 'event hide failed', error)

  await auditEvent(db, id, user.email, 'event_hidden',
    { hidden_at: null }, { hidden_at })

  res.status(200).json({ ok: true, event: data })
}

export async function unhide(req, res, user, id) {
  const db = getAdminClient()
  const existing = await fetchEvent(db, id)
  if (!existing) return notFound(res)

  if (!existing.hidden_at) {
    // Already visible — idempotent no-op.
    return res.status(200).json({ ok: true, event: existing })
  }

  const previousHiddenAt = existing.hidden_at
  const { data, error } = await db
    .from('events')
    .update({ hidden_at: null })
    .eq('id', id)
    .select()
    .single()

  if (error) return serverError(res, 'event unhide failed', error)

  await auditEvent(db, id, user.email, 'event_unhidden',
    { hidden_at: previousHiddenAt }, { hidden_at: null })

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
