import { useState, useEffect, useCallback, useRef } from 'react'
import VenueEditForm from './VenueEditForm.jsx'
import VenueCreateForm from './VenueCreateForm.jsx'
import VenueMergeProposeForm from './VenueMergeProposeForm.jsx'
import { authClient } from './LoginForm.jsx'
import { buildHash, encodeMultiValue, decodeMultiValue } from './nav-config.js'
import { ActionsMenu, CriteriaInput, FilterChips, FilterByValueAction, CopyButton, collectionStatus } from './table-shell.jsx'

// search/city are comma-joined multi-value strings on the wire (nav-config.js's
// VENUE_CATALOG_PARAM_DEFAULTS contract — mirrors EventCatalog.jsx's identical
// helpers). Decoded to arrays at the point of use.
function multiValues(raw) {
  return decodeMultiValue(raw, 20, 100)
}

function addCriterion(filters, key, value) {
  const current = multiValues(filters[key])
  if (current.includes(value)) return filters[key]
  return encodeMultiValue([...current, value])
}

function removeCriterion(filters, key, value) {
  const next = multiValues(filters[key]).filter(v => v !== value)
  return next.length > 0 ? encodeMultiValue(next) : null
}

// Venue sort is NOT the 6-key asc/desc grammar Events uses — venues.js's
// `order` param is a pre-existing fixed 3-value enum ('events'|'name'|
// 'city'), each with ITS OWN fixed direction (events desc, name asc, city
// asc — see venues.js's list() .order() calls). Mapping that through
// SortableHeader's generic "${key}_asc/${key}_desc" contract would invent
// directions the backend doesn't support, so table headers here use the
// existing 3-button toggle semantics instead — clicking always re-applies
// that column's one supported direction, there is no reverse click. This is
// the "only make a column sortable if the backend can support it cleanly"
// principle from Loop 1A §4, now applied to Venues.
// Order here IS the desktop table's header/column order (the <thead> maps
// this array directly) — it must match VenueTableRow's/VenueCard's <td>
// order exactly (Venue, Ciudad · Región, Eventos, ...). Previously listed
// events-first while the row cells were always venue-first, so every
// header silently sat over the wrong column in every filter/sort state
// (not state-dependent — the two orderings just never matched). `value` is
// still the sort key sent to the backend order= param, independent of this
// display order.
const VENUE_ORDER_OPTIONS = [
  { value: 'name',   label: 'Nombre',  column: 'Venue' },
  { value: 'city',   label: 'Ciudad',  column: 'Ciudad · Región' },
  { value: 'events', label: 'Eventos', column: 'Eventos' },
]

async function adminFetch(path, options = {}) {
  const { data: { session } } = await authClient.auth.getSession()
  const token = session?.access_token
  if (!token) throw new Error('No session — please sign in again')
  const res = await fetch(`/api/admin${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers ?? {}) },
  })
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }))
  return { status: res.status, ...json }
}

const PAGE_SIZE = 100

// Throwing variant for callers that want try/catch with err.code (the merge
// propose form). Mirrors App.jsx's apiFetch contract.
async function adminFetchThrow(path, options = {}) {
  const result = await adminFetch(path, options)
  if (!result.ok) {
    const err = new Error(result.error ?? `HTTP ${result.status}`)
    err.status = result.status
    err.code   = result.error
    throw err
  }
  return result
}

async function fetchDuplicates() {
  const result = await adminFetch('/venues/duplicates')
  if (!result.ok) throw new Error(result.error ?? 'duplicates scan failed')
  return { groups: result.groups ?? [], counts: result.counts ?? {}, scanned: result.scanned ?? 0 }
}

// ---------------------------------------------------------------------------
// Data fetching — serverized via /api/admin/venues*
// ---------------------------------------------------------------------------

async function fetchVenues({ search, city, statusFilter, noCity, driftOnly, order, offset }) {
  const params = new URLSearchParams()
  if (search)  params.set('search', search)
  if (city)    params.set('city', city)
  if (noCity)  params.set('no_city', 'true')
  if (statusFilter) params.set('status', statusFilter)
  if (order)   params.set('order', order)
  params.set('limit', String(PAGE_SIZE))
  params.set('offset', String(offset))

  const result = await adminFetch(`/venues?${params.toString()}`)
  if (!result.ok) throw new Error(result.error ?? 'load failed')

  let rows = result.venues ?? []

  // drift filter is client-side (no SQL column for it in the view filter)
  if (driftOnly) rows = rows.filter(r => Number(r.real_event_count) !== Number(r.stored_event_count))

  return { rows, total: result.total ?? 0 }
}

// Single call returns venue + all sub-resource sections.
async function fetchVenueFull(id) {
  const result = await adminFetch(`/venues/${id}`)
  if (!result.ok) throw new Error(result.error ?? 'load failed')
  return result
}

async function fetchVenueDiscrepancies(venueId) {
  const result = await adminFetch(`/venues/${venueId}/discrepancies`)
  return {
    discrepancies: result.discrepancies ?? [],
    supportedFields: result.accept_provider_supported_fields ?? null,
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmt(val) { return val ?? '—' }

function fmtDate(iso) {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('es-AR', { year: 'numeric', month: 'short', day: 'numeric' })
}

function fmtEventDate(y, m, d) {
  if (!y) return '—'
  return [y, String(m ?? 1).padStart(2, '0'), String(d ?? 1).padStart(2, '0')].join('-')
}

function DriftBadge({ stored, real }) {
  const s = Number(stored ?? 0)
  const r = Number(real ?? 0)
  if (s === r) return null
  return (
    <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-100 text-orange-700 font-mono shrink-0"
          title={`stored=${s} real=${r}`}>
      drift {r}≠{s}
    </span>
  )
}

function StatusBadge({ mergedInto }) {
  if (!mergedInto) return (
    <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-50 text-green-700 shrink-0">active</span>
  )
  return (
    <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-500 shrink-0">merged</span>
  )
}

function Pill({ children, color = 'gray' }) {
  const cls = {
    gray:   'bg-gray-100 text-gray-600',
    blue:   'bg-blue-50 text-blue-700',
    orange: 'bg-orange-100 text-orange-700',
    green:  'bg-green-50 text-green-700',
  }[color] ?? 'bg-gray-100 text-gray-600'
  return <span className={`text-[10px] px-1.5 py-0.5 rounded ${cls}`}>{children}</span>
}

// ---------------------------------------------------------------------------
// VenueDetail — panel derecho
// ---------------------------------------------------------------------------

function VenueDetail({ venueId, onNavigateTo, onEditRequest, onProposeMerge, onNavigateToEvent }) {
  const [venue, setVenue]               = useState(null)
  const [genres, setGenres]             = useState([])
  const [events, setEvents]             = useState([])
  const [mergeLog, setMergeLog]         = useState([])
  const [mutations, setMutations]       = useState([])
  const [rules, setRules]               = useState([])
  const [discrepancies, setDiscrepancies] = useState([])
  const [discSupportedFields, setDiscSupportedFields] = useState(null)
  const [mergedIntoVenue, setMergedIntoVenue] = useState(null)
  const [sectionErrors, setSectionErrors] = useState(null)
  const [loading, setLoading]           = useState(true)
  const [error, setError]               = useState(null)
  const [discErr, setDiscErr]           = useState(null)

  useEffect(() => {
    if (!venueId) return
    setLoading(true)
    setError(null)
    setDiscErr(null)
    setMergedIntoVenue(null)
    setSectionErrors(null)

    // ONE call to the detail endpoint (venue + all sections) + ONE to discrepancies.
    Promise.all([
      fetchVenueFull(venueId),
      fetchVenueDiscrepancies(venueId),
    ])
      .then(([detail, discResult]) => {
        setVenue(detail.venue)
        setGenres(detail.genres ?? [])
        setEvents(detail.events ?? [])
        setMergeLog(detail.merge_history ?? [])
        setMutations(detail.mutations ?? [])
        setRules(detail.rules ?? [])
        setMergedIntoVenue(detail.merged_into_venue ?? null)
        setSectionErrors(detail.partial ? (detail.section_errors ?? {}) : null)
        setDiscrepancies(discResult.discrepancies)
        setDiscSupportedFields(discResult.supportedFields)
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false))
  }, [venueId])

  async function resolveDisc(discId, action) {
    setDiscErr(null)
    const result = await adminFetch(`/discrepancies/${discId}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    })
    if (!result.ok) { setDiscErr(result.error ?? 'resolve failed'); return }

    if (action === 'accept_provider') {
      // Re-fetch discrepancies and venue so the panel reflects the field change
      const [discResult, freshDetail] = await Promise.all([
        fetchVenueDiscrepancies(venueId),
        fetchVenueFull(venueId),
      ])
      setDiscrepancies(discResult.discrepancies)
      setDiscSupportedFields(discResult.supportedFields)
      setVenue(freshDetail.venue)
    } else {
      setDiscrepancies(prev => prev.map(d =>
        d.id === discId
          ? { ...d, status: action, resolved_at: new Date().toISOString() }
          : d
      ))
    }
  }

  if (!venueId) return (
    <div className="h-full flex items-center justify-center text-gray-400 text-xs">
      Seleccioná un venue para ver su detalle
    </div>
  )

  if (loading) return (
    <div className="h-full flex items-center justify-center text-gray-400 text-xs">Cargando…</div>
  )

  if (error) return (
    <div className="h-full flex items-center justify-center text-red-500 text-xs">Error: {error}</div>
  )

  if (!venue) return null

  const hasDrift = Number(venue.real_event_count) !== Number(venue.stored_event_count)

  // Venue's own media field — a single image_url string (not an array; see
  // VenueEditForm.jsx's EDITORIAL_FIELDS). No logo/media-array field exists
  // on the venue model today, confirmed against VenueEditForm's full field
  // list — so only the one-image case is built (§14 — "if only one image
  // exists, show one image", no gallery component).
  const imageUrl = venue.image_url || null

  return (
    <div className="p-5 text-xs overflow-y-auto h-full">

      {/* Partial-load warning — some sub-sections failed to load (non-fatal) */}
      {sectionErrors && Object.keys(sectionErrors).length > 0 && (
        <div className="mb-4 px-3 py-2 rounded border border-yellow-200 bg-yellow-50 text-[10px] text-yellow-700">
          Algunas secciones no cargaron: {Object.keys(sectionErrors).join(', ')}. El resto del detalle es válido.
        </div>
      )}

      {/* Merged banner */}
      {venue.merged_into && (
        <div className="mb-4 px-3 py-2 rounded border border-orange-200 bg-orange-50 flex items-center gap-2">
          <span className="text-orange-700">Este venue fue absorbido por:</span>
          {mergedIntoVenue ? (
            <button
              onClick={() => onNavigateTo(mergedIntoVenue.id)}
              className="text-orange-800 font-semibold underline hover:no-underline"
            >
              {mergedIntoVenue.canonical_name}
            </button>
          ) : (
            <span className="font-mono text-orange-600">{venue.merged_into}</span>
          )}
          <span className="text-orange-500 ml-auto">{fmtDate(venue.merged_at)} · {venue.merged_by}</span>
        </div>
      )}

      {/* Header */}
      <div className="mb-5">
        <div className="flex items-start justify-between gap-2 mb-1">
          <h1 className="text-lg font-bold text-gray-900">{venue.canonical_name}</h1>
          <div className="flex gap-2 shrink-0">
            {onProposeMerge && !venue.merged_into && (
              <button
                onClick={() => onProposeMerge(venue)}
                className="text-[10px] px-3 py-1.5 border border-blue-300 text-blue-600 rounded hover:border-blue-400"
                title="Proponer merge con otro venue duplicado"
              >
                ⧉ Proponer merge
              </button>
            )}
            {onEditRequest && !venue.merged_into && (
              <button
                onClick={onEditRequest}
                className="text-[10px] px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                ✏ Editar
              </button>
            )}
          </div>
          {onEditRequest && venue.merged_into && (
            <button
              onClick={onEditRequest}
              className="shrink-0 text-[10px] px-3 py-1.5 border border-gray-300 rounded text-gray-400 hover:border-gray-400"
              title="Venue merged — ver detalle"
            >
              ✏ Editar
            </button>
          )}
        </div>
        <div className="flex gap-2 flex-wrap mb-1">
          <StatusBadge mergedInto={venue.merged_into} />
          {hasDrift && <DriftBadge stored={venue.stored_event_count} real={venue.real_event_count} />}
          {!venue.city && <Pill color="orange">sin ciudad</Pill>}
          {(venue.aliases?.length > 0) && <Pill color="blue">{venue.aliases.length} alias</Pill>}
          {(venue.manually_edited_fields?.length > 0) && (
            <Pill color="blue" title={venue.manually_edited_fields.join(', ')}>
              {venue.manually_edited_fields.length} protegido(s)
            </Pill>
          )}
          {discrepancies.filter(d => d.status === 'open').length > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">
              {discrepancies.filter(d => d.status === 'open').length} discrepancia(s)
            </span>
          )}
        </div>
      </div>

      {/* Primary image (§14) — shown BEFORE edit mode, from the venue's own
          image_url field, no enrichment call. Constrained width, matching
          Event detail's identical treatment (§9 shared filter-affordance
          grammar carries over to consistent media presentation too). */}
      {imageUrl && (
        <div className="mb-5">
          <img src={imageUrl} alt="" loading="lazy" className="max-w-sm max-h-64 rounded border border-gray-200 object-cover" />
          <div className="mt-1 flex items-center gap-2">
            <span className="text-[10px] text-gray-400 truncate max-w-xs">{imageUrl}</span>
            <CopyButton value={imageUrl} label="Copiar URL de imagen" />
          </div>
        </div>
      )}

      {/* Campos del venue */}
      <Section title="Campos del registro">
        <FieldGrid>
          <Field label="canonical_name"       value={fmt(venue.canonical_name)} />
          <Field label="display_name"         value={fmt(venue.display_name)} />
          <Field label="city"                 value={fmt(venue.city)} highlight={!venue.city} />
          <Field label="region"               value={fmt(venue.region)} />
          <Field label="address"              value={fmt(venue.address)} />
          <Field label="category"             value={fmt(venue.category)} />
          <Field label="fingerprint"          value={fmt(venue.fingerprint)} mono />
          <Field label="lat / lng"            value={venue.lat != null ? `${venue.lat.toFixed(5)}, ${venue.lng.toFixed(5)}` : '—'} mono />
          <Field label="geo_confidence"       value={venue.geo_confidence != null ? `${(venue.geo_confidence * 100).toFixed(1)}%` : '—'} />
          <Field label="resolution_conf."     value={venue.resolution_confidence != null ? `${(venue.resolution_confidence * 100).toFixed(1)}%` : '—'} />
          <Field label="real_event_count"     value={String(venue.real_event_count ?? 0)} highlight={hasDrift} />
          <Field label="stored_event_count"   value={String(venue.stored_event_count ?? 0)} highlight={hasDrift} />
          <Field label="geo_entity_id"        value={fmt(venue.geo_entity_id)} mono />
          <Field label="canonical_city_id"    value={fmt(venue.canonical_city_id)} mono />
          <Field label="created_at"           value={fmtDate(venue.created_at)} />
          <Field label="updated_at"           value={fmtDate(venue.updated_at)} />
        </FieldGrid>

        {venue.aliases?.length > 0 && (
          <div className="mt-3">
            <span className="text-gray-400">aliases:</span>{' '}
            {venue.aliases.map((a, i) => (
              <span key={i} className="inline-block mr-1 mb-1 px-1.5 py-0.5 bg-blue-50 text-blue-700 rounded text-[10px]">{a}</span>
            ))}
          </div>
        )}
        {genres.length > 0 && (
          <div className="mt-3">
            <span className="text-gray-400">genres:</span>{' '}
            {genres.map(g => (
              <span key={g.id} className="inline-block mr-1 mb-1 px-1.5 py-0.5 bg-purple-50 text-purple-700 rounded text-[10px]">{g.name}</span>
            ))}
          </div>
        )}
        {venue.description && (
          <div className="mt-3">
            <span className="text-gray-400 block mb-0.5">description:</span>
            <p className="text-gray-700">{venue.description}</p>
          </div>
        )}
        {/* social_links (§15) — read-only, URL fields get a copy action;
            not every internal field is surfaced, only this one operator-
            useful URL set already present on the venue record. */}
        {venue.social_links && typeof venue.social_links === 'object' && Object.keys(venue.social_links).length > 0 && (
          <div className="mt-3">
            <span className="text-gray-400 block mb-1">social_links:</span>
            <div className="space-y-1">
              {Object.entries(venue.social_links).filter(([, url]) => url).map(([platform, url]) => (
                <div key={platform} className="flex items-center gap-2">
                  <span className="text-gray-400 w-16 shrink-0">{platform}</span>
                  <a href={url} target="_blank" rel="noreferrer" className="text-blue-600 hover:text-blue-800 hover:underline truncate max-w-xs">{url}</a>
                  <CopyButton value={url} />
                </div>
              ))}
            </div>
          </div>
        )}
      </Section>

      {/* Eventos asociados */}
      <Section title={`Eventos asociados (${events.length} mostrados, real_count=${venue.real_event_count})`}>
        <div className="mb-2">
          <a
            href={buildHash('crear-evento', null, { venue: venueId })}
            className="inline-block text-[11px] text-blue-500 hover:text-blue-700"
          >
            Ver todos los eventos de este venue en el catálogo →
          </a>
        </div>
        {events.length === 0 ? (
          <p className="text-gray-400">Sin eventos activos.</p>
        ) : (
          <div className="space-y-1">
            {/* Venue → Event (Loop 2 §A). Event title is the primary
                navigation affordance — opens the exact Event, not a filtered
                list. No separate "Abrir" button; the title itself is the
                interactive target. */}
            {events.map(e => (
              <button
                key={e.id}
                onClick={() => onNavigateToEvent?.(e.id)}
                className="w-full flex gap-2 items-baseline py-1 border-b border-gray-100 last:border-0 text-left hover:bg-gray-50"
              >
                <span className="text-gray-400 w-20 shrink-0 font-mono">{fmtEventDate(e.year, e.month, e.day)}</span>
                <span className="text-blue-600 hover:text-blue-800 hover:underline flex-1 truncate">{e.title}</span>
                <span className="text-gray-400 shrink-0">{e.provider}</span>
              </button>
            ))}
          </div>
        )}
      </Section>

      {/* Merge history */}
      <Section title={`Historial de merge (${mergeLog.length})`}>
        {mergeLog.length === 0 ? (
          <p className="text-gray-400">Sin historial de merge.</p>
        ) : (
          <div className="space-y-1">
            {mergeLog.map(l => (
              <div key={l.id} className="py-1 border-b border-gray-100 last:border-0">
                <div className="flex gap-2 items-center">
                  <span className="text-gray-400 font-mono text-[10px]">{fmtDate(l.merged_at)}</span>
                  <span className="text-gray-600">evento</span>
                  <span className="font-mono text-[10px] text-gray-700 truncate">{l.event_id}</span>
                </div>
                <div className="text-gray-400 font-mono text-[10px] mt-0.5">
                  {l.old_fingerprint} → {l.new_fingerprint}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* Mutations */}
      <Section title={`venue_mutations (${mutations.length})`}>
        {mutations.length === 0 ? (
          <p className="text-gray-400">Sin mutaciones registradas.</p>
        ) : (
          <div className="space-y-1">
            {mutations.map(m => (
              <div key={m.id} className="flex gap-2 items-center py-1 border-b border-gray-100 last:border-0">
                <span className="text-gray-400 font-mono text-[10px]">{fmtDate(m.occurred_at)}</span>
                <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                  m.mutation_type === 'merge' ? 'bg-green-50 text-green-700' :
                  m.mutation_type === 'merge_rollback' ? 'bg-orange-50 text-orange-700' :
                  'bg-gray-100 text-gray-600'
                }`}>{m.mutation_type}</span>
                <span className="text-gray-400">{m.provider}</span>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* Canonical rules */}
      <Section title={`canonical_rules (${rules.length})`}>
        {rules.length === 0 ? (
          <p className="text-gray-400">Sin reglas asociadas.</p>
        ) : (
          <div className="space-y-1">
            {rules.map(r => (
              <div key={r.id} className="py-1 border-b border-gray-100 last:border-0">
                <div className="flex gap-2 items-center">
                  <span className={`px-1.5 py-0.5 rounded text-[10px] ${
                    r.type === 'VENUE_OVERRIDE' ? 'bg-purple-50 text-purple-700' : 'bg-blue-50 text-blue-700'
                  }`}>{r.type}</span>
                  <span className="text-gray-600 truncate flex-1">{r.match_raw_location}</span>
                  <span className="text-gray-400 shrink-0">
                    {r.match_provider === '' ? 'global' : `prov=${r.match_provider}`}
                  </span>
                </div>
                {r.notes && (
                  <div className="text-gray-400 text-[10px] mt-0.5 italic truncate">{r.notes}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* Discrepancias */}
      <Section title={`Discrepancias (${discrepancies.length})`}>
        {discErr && (
          <div className="mb-2 px-2 py-1.5 bg-red-50 border border-red-200 rounded text-[10px] text-red-700">
            {discErr}
          </div>
        )}
        {discrepancies.length === 0 ? (
          <p className="text-gray-400">Sin discrepancias.</p>
        ) : (
          <div className="space-y-2">
            {discrepancies.map(d => (
              <DiscrepancyInline
                key={d.id}
                disc={d}
                supportedFields={discSupportedFields}
                onResolve={resolveDisc}
              />
            ))}
          </div>
        )}
      </Section>

    </div>
  )
}

// ---------------------------------------------------------------------------
// DiscrepancyInline — compact discrepancy card for VenueDetail
// ---------------------------------------------------------------------------

const DISC_STATUS_LABELS = {
  open:            { label: 'Abierta',          cls: 'bg-red-100 text-red-700' },
  keep_manual:     { label: 'Conservar manual', cls: 'bg-blue-100 text-blue-700' },
  accept_provider: { label: 'Aceptado provider', cls: 'bg-green-100 text-green-700' },
  dismissed:       { label: 'Descartada',       cls: 'bg-gray-100 text-gray-500' },
}

function fmtDiscVal(raw) {
  if (raw === null || raw === undefined) return <span className="text-gray-300 italic">null</span>
  if (typeof raw === 'object' && 'value' in raw) return <span className="font-mono">{String(raw.value)}</span>
  return <span className="font-mono">{JSON.stringify(raw)}</span>
}

function DiscrepancyInline({ disc, supportedFields, onResolve }) {
  const [actionLoading, setActionLoading] = useState(null)
  const [showPreview, setShowPreview]     = useState(false)
  const { label, cls } = DISC_STATUS_LABELS[disc.status] ?? { label: disc.status, cls: 'bg-gray-100 text-gray-500' }
  const isOpen = disc.status === 'open'

  // null = not yet loaded — optimistically allow until we know
  const acceptProviderOk = supportedFields === null || supportedFields.includes(disc.field_name)

  async function handle(action) {
    setActionLoading(action)
    await onResolve(disc.id, action)
    setActionLoading(null)
    setShowPreview(false)
  }

  return (
    <div className={`border rounded p-2.5 text-[11px] ${isOpen ? 'border-red-200 bg-red-50' : 'border-gray-100 bg-white'}`}>
      <div className="flex items-center gap-2 mb-1.5 flex-wrap">
        <span className="font-mono text-gray-700">{disc.field_name}</span>
        <span className="text-gray-400">·</span>
        <span className="text-gray-500">{disc.provider}</span>
        <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ml-auto ${cls}`}>{label}</span>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 mb-1.5">
        <div>
          <div className="text-[10px] text-gray-400 mb-0.5">Valor manual</div>
          <div className="truncate">{fmtDiscVal(disc.manual_value)}</div>
        </div>
        <div>
          <div className="text-[10px] text-gray-400 mb-0.5">Valor provider</div>
          <div className="truncate">{fmtDiscVal(disc.provider_value)}</div>
        </div>
      </div>

      <div className="text-[10px] text-gray-400 mb-1.5">
        Detectada: {new Date(disc.detected_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
        {disc.resolved_at && ` · resuelta: ${new Date(disc.resolved_at).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })} por ${disc.resolved_by}`}
      </div>

      {isOpen && !showPreview && (
        <div className="flex gap-1.5 flex-wrap">
          <button
            onClick={() => handle('keep_manual')}
            disabled={!!actionLoading}
            className="text-[10px] px-2 py-1 border border-blue-300 text-blue-700 rounded hover:bg-blue-50 disabled:opacity-40"
          >
            {actionLoading === 'keep_manual' ? '…' : 'Conservar manual'}
          </button>
          {acceptProviderOk ? (
            <button
              onClick={() => setShowPreview(true)}
              disabled={!!actionLoading}
              className="text-[10px] px-2 py-1 border border-green-300 text-green-700 rounded hover:bg-green-50 disabled:opacity-40"
            >
              Aceptar provider
            </button>
          ) : (
            <span
              title={`El campo "${disc.field_name}" no soporta aceptación automática`}
              className="text-[10px] px-2 py-1 border border-gray-200 text-gray-400 rounded cursor-not-allowed italic"
            >
              Aceptar provider N/A
            </span>
          )}
          <button
            onClick={() => handle('dismissed')}
            disabled={!!actionLoading}
            className="text-[10px] px-2 py-1 border border-gray-300 text-gray-500 rounded hover:bg-gray-50 disabled:opacity-40"
          >
            {actionLoading === 'dismissed' ? '…' : 'Descartar'}
          </button>
        </div>
      )}

      {isOpen && showPreview && (
        <div className="border border-yellow-200 bg-yellow-50 rounded p-2 mt-1.5">
          <p className="text-[10px] font-semibold text-yellow-700 mb-1.5">
            Confirmá: aceptar valor del provider
          </p>
          <div className="text-[10px] text-yellow-700 mb-2">
            El campo <span className="font-mono">{disc.field_name}</span> se actualizará a{' '}
            <span className="font-semibold">{typeof disc.provider_value === 'object' && disc.provider_value !== null && 'value' in disc.provider_value ? String(disc.provider_value.value) : JSON.stringify(disc.provider_value)}</span>
            {' '}y será removido de <span className="font-mono">manually_edited_fields</span>.
          </div>
          <div className="flex gap-1.5">
            <button
              onClick={() => handle('accept_provider')}
              disabled={!!actionLoading}
              className="text-[10px] px-2 py-1 bg-green-600 text-white rounded hover:bg-green-700 disabled:opacity-40"
            >
              {actionLoading === 'accept_provider' ? '…' : 'Confirmar'}
            </button>
            <button
              onClick={() => setShowPreview(false)}
              disabled={!!actionLoading}
              className="text-[10px] px-2 py-1 border border-gray-300 rounded hover:bg-gray-50 disabled:opacity-40"
            >
              Cancelar
            </button>
          </div>
        </div>
      )}

      {!isOpen && disc.resolution && (
        <div className="text-[10px] text-gray-400 italic">{disc.resolution}</div>
      )}
    </div>
  )
}

function Section({ title, children }) {
  return (
    <div className="mb-5">
      <h2 className="text-[10px] uppercase tracking-widest text-gray-400 mb-2">{title}</h2>
      {children}
    </div>
  )
}

function FieldGrid({ children }) {
  return <div className="grid grid-cols-2 gap-x-4 gap-y-1">{children}</div>
}

function Field({ label, value, mono, highlight }) {
  return (
    <div className="flex gap-1 items-baseline py-0.5">
      <span className="text-gray-400 w-36 shrink-0">{label}</span>
      <span className={`${mono ? 'font-mono text-[10px]' : ''} ${highlight ? 'text-orange-600 font-semibold' : 'text-gray-800'} truncate`}>
        {value}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// EditPanel — fetches full venue then renders VenueEditForm
// ---------------------------------------------------------------------------

function EditPanel({ venueId, onSaved, onCancel }) {
  const [venue, setVenue]           = useState(null)
  const [initialGenres, setInitialGenres] = useState([])
  const [loading, setLoading]       = useState(true)
  const [error, setError]           = useState(null)

  useEffect(() => {
    if (!venueId) return
    setLoading(true)
    fetchVenueFull(venueId)
      .then(detail => {
        setVenue(detail.venue)
        setInitialGenres(detail.genres ?? [])
        setLoading(false)
      })
      .catch(e => { setError(e.message); setLoading(false) })
  }, [venueId])

  if (loading) return (
    <div className="h-full flex items-center justify-center text-gray-400 text-xs">Cargando…</div>
  )
  if (error) return (
    <div className="h-full flex items-center justify-center text-red-500 text-xs">Error: {error}</div>
  )
  if (!venue) return null

  return (
    <VenueEditForm
      venue={venue}
      initialGenres={initialGenres}
      onSaved={onSaved}
      onCancel={onCancel}
    />
  )
}

// ---------------------------------------------------------------------------
// VenueRow — fila en la lista
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// VenueTableRow / VenueCard — Loop 1A nav-state loop: Event Catalog's
// data-table pattern applied to Venue Catalog. Desktop table, mobile cards,
// same columns as evaluated in the audit: Venue / City·Region / Event count
// / Status / quality indicator / Updated / Actions. No selection checkbox —
// there is no current bulk operation for venues (unlike Events' hide/unhide),
// so one was deliberately NOT added just to visually match Events (§C).
// ---------------------------------------------------------------------------

function QualityBadges({ venue }) {
  const hasDrift   = Number(venue.real_event_count) !== Number(venue.stored_event_count)
  const hasAliases = venue.aliases?.length > 0
  const isMerged   = !!venue.merged_into
  const noCity     = !venue.city
  return (
    <div className="flex gap-1 flex-wrap items-center">
      <StatusBadge mergedInto={venue.merged_into} />
      {hasDrift && <DriftBadge stored={venue.stored_event_count} real={venue.real_event_count} />}
      {noCity && !isMerged && <Pill color="orange">sin ciudad</Pill>}
      {hasAliases && <Pill color="blue">{venue.aliases.length}a</Pill>}
    </div>
  )
}

function VenueTableRow({ venue, onSelect, onFilterByCity }) {
  const isMerged = !!venue.merged_into
  return (
    <tr
      onClick={() => onSelect(venue.id)}
      className={`cursor-pointer hover:bg-gray-50 border-b border-gray-100 ${isMerged ? 'opacity-50' : ''}`}
    >
      <td className="px-2 py-2 align-top max-w-xs">
        <span className={`font-semibold truncate block ${isMerged ? 'line-through text-gray-400' : 'text-gray-900'}`}>
          {venue.canonical_name}
        </span>
      </td>
      <td className="px-2 py-2 align-top whitespace-nowrap text-gray-500">
        {venue.city ? (
          <span className="inline-flex items-center gap-1">
            {venue.region ? `${venue.city} · ${venue.region}` : venue.city}
            <FilterByValueAction label={venue.city} onClick={() => onFilterByCity(venue.city)} />
          </span>
        ) : <span className="text-amber-600">Sin ciudad</span>}
      </td>
      <td className="px-2 py-2 align-top text-right font-mono whitespace-nowrap">{venue.real_event_count ?? 0}</td>
      <td className="px-2 py-2 align-top whitespace-nowrap">
        <QualityBadges venue={venue} />
      </td>
      <td className="px-2 py-2 align-top whitespace-nowrap text-gray-400">{fmtDate(venue.updated_at)}</td>
      <td className="px-2 py-2 align-top text-right">
        <ActionsMenu actions={[
          { label: 'Abrir venue', onClick: () => onSelect(venue.id) },
          ...(venue.city ? [{ label: `Filtrar por ciudad: ${venue.city}`, onClick: () => onFilterByCity(venue.city) }] : []),
        ]} />
      </td>
    </tr>
  )
}

function VenueCard({ venue, onSelect, onFilterByCity }) {
  const isMerged = !!venue.merged_into
  // div[role=button] rather than <button>: ActionsMenu below renders its own
  // <button> — a <button> descendant of a <button> is invalid HTML (browsers
  // render the inner control unreliably). Same pattern App.jsx's ClusterItem
  // already established for the identical nested-checkbox problem.
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelect(venue.id)}
      onKeyDown={e => { if (e.key === 'Enter') onSelect(venue.id) }}
      className="w-full text-left px-3 py-3 border-b border-gray-100 hover:bg-gray-50 cursor-pointer"
    >
      <div className="flex items-start justify-between gap-2">
        <span className={`font-semibold text-xs leading-snug ${isMerged ? 'line-through text-gray-400' : 'text-gray-900'}`}>
          {venue.canonical_name}
        </span>
        <ActionsMenu actions={[
          { label: 'Abrir venue', onClick: () => onSelect(venue.id) },
          ...(venue.city ? [{ label: `Filtrar por ciudad: ${venue.city}`, onClick: () => onFilterByCity(venue.city) }] : []),
        ]} />
      </div>
      <div className="text-[11px] text-gray-400 mt-1">
        {venue.city ? (venue.region ? `${venue.city} · ${venue.region}` : venue.city) : 'Sin ciudad'}
      </div>
      <div className="text-[11px] text-gray-500 mt-0.5">
        {venue.real_event_count ?? 0} eventos · {fmtDate(venue.updated_at)}
      </div>
      <div className="mt-1.5"><QualityBadges venue={venue} /></div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// DuplicateGroups — the "Duplicados" sub-view list (item #3)
// ---------------------------------------------------------------------------

const BUCKET_META = {
  city_variant: { label: 'ciudad distinta', color: 'bg-red-100 text-red-700',    hint: 'Mismas coords, ciudad distinta — revisar y elegir cuál queda.' },
  null_city:    { label: 'sin ciudad',      color: 'bg-yellow-100 text-yellow-700', hint: 'Uno sin ciudad — normalmente el generador los detecta.' },
  distinct:     { label: 'lejanos',         color: 'bg-gray-100 text-gray-500',   hint: 'Mismo nombre pero lejos — probablemente lugares distintos.' },
}

function DuplicateGroups({ groups, counts, loading, error, onProposeMerge, onSelectVenue, onReload }) {
  if (loading) return <div className="px-4 py-6 text-xs text-gray-400 text-center">Escaneando venues…</div>
  if (error)   return <div className="px-4 py-6 text-xs text-red-600 text-center">Error: {error}</div>
  if (groups.length === 0) return <div className="px-4 py-6 text-xs text-gray-400 text-center">No se encontraron grupos duplicados.</div>

  return (
    <div>
      <div className="px-3 py-2 bg-purple-50 border-b border-purple-100 flex items-center gap-2 flex-wrap">
        <span className="text-[10px] text-purple-700 font-medium">{groups.length} grupos</span>
        {Object.entries(counts).map(([b, n]) => (
          <span key={b} className={`text-[10px] px-1.5 py-0.5 rounded ${BUCKET_META[b]?.color ?? 'bg-gray-100'}`}>
            {BUCKET_META[b]?.label ?? b}: {n}
          </span>
        ))}
        <button onClick={onReload} className="ml-auto text-[10px] text-purple-600 hover:text-purple-800">↻ re-escanear</button>
      </div>

      {groups.map(g => {
        const meta = BUCKET_META[g.bucket] ?? BUCKET_META.distinct
        return (
          <div key={g.key} className="border-b border-gray-200 px-4 py-3">
            <div className="flex items-center gap-2 mb-2">
              <span className={`text-[10px] px-1.5 py-0.5 rounded ${meta.color}`}>{meta.label}</span>
              {g.distance_km != null && <span className="text-[10px] text-gray-400">{g.distance_km} km</span>}
              <span className="text-[10px] text-gray-400 ml-auto">{g.members.length} venues</span>
            </div>
            <div className="space-y-1">
              {g.members.map(m => (
                <button
                  key={m.id}
                  onClick={() => onSelectVenue(m.id)}
                  className="w-full text-left flex items-center gap-2 rounded px-2 py-1 hover:bg-gray-50"
                >
                  <span className="text-xs text-gray-900 flex-1 truncate">{m.canonical_name}</span>
                  <span className="text-[10px] text-gray-500 shrink-0">{m.city ?? <em className="text-orange-400 not-italic">sin ciudad</em>}</span>
                  <span className="text-[10px] text-gray-400 font-mono shrink-0 w-8 text-right">{m.event_count ?? 0}</span>
                </button>
              ))}
            </div>
            {/* Propose merge for the first-vs-rest pairing. For a 2-member group
                this is the obvious pair; for larger groups the operator picks
                the partner in the form (base is the highest-event member). */}
            {g.bucket !== 'distinct' && g.members.length >= 2 && (
              <button
                onClick={() => {
                  const sorted = [...g.members].sort((a, b) => (b.event_count ?? 0) - (a.event_count ?? 0))
                  onProposeMerge(sorted[0], g.members.length === 2 ? sorted[1] : null)
                }}
                className="mt-2 text-[10px] px-2 py-1 bg-blue-600 text-white rounded hover:bg-blue-700"
              >
                ⧉ Proponer merge
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------------------
// VenueCatalog — componente principal
// ---------------------------------------------------------------------------

// `filters` shape matches nav-config.js's VENUE_CATALOG_PARAM_DEFAULTS:
//   { search, city, status, noCity, drift, order, venue, page }
// URL-persisted the same way EventCatalog's filters are (nav-state loop —
// previously all of this was local-only useState, lost on section switch).
export default function VenueCatalog({ filters, onFiltersChange, onNavigateToEvent }) {
  // List state (not URL-persisted — transient fetch results, not filters)
  const [rows, setRows]           = useState([])
  const [total, setTotal]         = useState(0)
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState(null)
  const [refreshKey, setRefreshKey] = useState(0)

  // UI mode — deliberately NOT URL/session-persisted (nav-state loop §
  // "state boundaries": modal/mode state, not list state).
  const [editMode, setEditMode]     = useState(false)
  const [createMode, setCreateMode] = useState(false)
  const [saveResult, setSaveResult] = useState(null)
  const [createResult, setCreateResult] = useState(null)
  const [mergeProposal, setMergeProposal] = useState(null)
  const [proposeResult, setProposeResult] = useState(null)
  const [dupView, setDupView]       = useState(false)
  const [dupGroups, setDupGroups]   = useState([])
  const [dupCounts, setDupCounts]   = useState({})
  const [dupLoading, setDupLoading] = useState(false)
  const [dupError, setDupError]     = useState(null)

  const search       = filters.search
  const city         = filters.city
  const statusFilter = filters.status
  const noCity       = filters.noCity
  const driftOnly    = filters.drift
  const order        = filters.order
  const selectedId   = filters.venue
  const page         = filters.page
  const offset       = page * PAGE_SIZE

  // Chip criteria model (UX loop 3 §11/§2) — draft text only, no filtering
  // until Enter commits it as a criterion. Replaces the previous debounced
  // free-text search/city inputs entirely (both dimensions now support
  // multiple OR-joined values — see multiValues/addCriterion above).
  const [searchDraft, setSearchDraft] = useState('')
  const [cityDraft, setCityDraft]     = useState('')

  function commitSearchTerm(term) {
    onFiltersChange({ search: addCriterion(filters, 'search', term), page: 0 })
  }

  function commitCityTerm(term) {
    onFiltersChange({ city: addCriterion(filters, 'city', term), page: 0 })
  }

  function removeSearchTerm(value) {
    onFiltersChange({ search: removeCriterion(filters, 'search', value), page: 0 })
  }

  function removeCityTerm(value) {
    onFiltersChange({ city: removeCriterion(filters, 'city', value), page: 0 })
  }

  // Filter-from-cell (§12) — City is the only cell-level filter action;
  // Venue name stays navigate-only (§12 explicit: "Do not make Venue name
  // itself a filter action").
  function filterByCity(cityValue) {
    onFiltersChange({ city: addCriterion(filters, 'city', cityValue), page: 0 })
  }

  // Out-of-order-response guard (mirrors EventCatalog.jsx's identical fix):
  // the chip model makes rapid successive filter changes (add/remove a
  // criterion in quick succession) easy to trigger, and without this guard
  // a slower earlier request could resolve AFTER a faster later one and
  // silently overwrite its correct, more recent result.
  const load = useCallback(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    const t0 = performance.now()
    fetchVenues({ search, city, statusFilter, noCity, driftOnly, order, offset })
      .then(result => {
        if (cancelled) return
        setRows(result.rows)
        setTotal(result.total)
        if (import.meta.env.DEV) {
          console.log(`[venue-catalog:load] ${result.rows.length} rows in ${(performance.now() - t0).toFixed(0)}ms`)
        }
      })
      .catch(err => { if (!cancelled) setError(err.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [search, city, statusFilter, noCity, driftOnly, order, offset, refreshKey])

  useEffect(() => load(), [load])

  function refresh() { setRefreshKey(k => k + 1) }

  function updateFilter(patch) {
    // Any real filter/sort change resets to page 0 — mirrors EventCatalog's
    // "reset to page 0 whenever a filter that changes the result set
    // changes" rule (nav-state loop §I — never leave a remembered page
    // pointing past the end of a freshly-filtered result set).
    onFiltersChange({ ...patch, page: 0 })
  }

  function handleSelectVenue(id) {
    onFiltersChange({ venue: id })
    setEditMode(false)
    setCreateMode(false)
    setSaveResult(null)
    setCreateResult(null)
  }

  function backToList() {
    onFiltersChange({ venue: null })
  }

  function handleSaved(result) {
    setSaveResult(result)
    setEditMode(false)
    refresh()
  }

  function handleCreated(result) {
    setCreateResult(result)
    setCreateMode(false)
    onFiltersChange({ venue: result.venue_id, page: 0 })
    refresh()
  }

  const loadDuplicates = useCallback(async () => {
    setDupLoading(true)
    setDupError(null)
    try {
      const { groups, counts } = await fetchDuplicates()
      setDupGroups(groups)
      setDupCounts(counts)
    } catch (err) {
      setDupError(err.message)
    }
    setDupLoading(false)
  }, [])

  function enterDupView() {
    setDupView(true)
    setEditMode(false)
    setCreateMode(false)
    setMergeProposal(null)
    if (dupGroups.length === 0) loadDuplicates()
  }

  // Open the merge-propose panel. `partner` optional (from the dup report pair).
  function handleProposeMerge(baseVenue, partner = null) {
    setMergeProposal({ baseVenue, prefillPartner: partner })
    setEditMode(false)
    setCreateMode(false)
    setProposeResult(null)
  }

  function handleProposed(candidateId) {
    setMergeProposal(null)
    setProposeResult({ candidateId })
    if (dupView) loadDuplicates()   // refresh the report if we came from it
  }

  const totalPages  = Math.ceil(total / PAGE_SIZE)
  const hasNextPage = (page + 1) * PAGE_SIZE < total

  // Full-page takeover for create/edit/merge-propose/detail — matches
  // EventCatalog's drill-down pattern (selecting a row replaces the whole
  // view; a back button returns to the table).
  if (mergeProposal) {
    return (
      <div className="h-full overflow-y-auto">
        <VenueMergeProposeForm
          apiFetch={adminFetchThrow}
          baseVenue={mergeProposal.baseVenue}
          prefillPartner={mergeProposal.prefillPartner}
          onProposed={handleProposed}
          onCancel={() => setMergeProposal(null)}
        />
      </div>
    )
  }

  if (createMode) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="px-4 pt-4">
          <button onClick={() => setCreateMode(false)} className="text-blue-500 hover:text-blue-700 text-[11px]">← Volver al catálogo</button>
        </div>
        <VenueCreateForm onCreated={handleCreated} onCancel={() => setCreateMode(false)} />
      </div>
    )
  }

  if (selectedId) {
    return (
      <div className="h-full overflow-y-auto bg-gray-50">
        {editMode ? (
          <EditPanel
            venueId={selectedId}
            onSaved={handleSaved}
            onCancel={() => { setEditMode(false); setSaveResult(null) }}
          />
        ) : (
          <>
            <div className="px-4 pt-4 flex items-center gap-3 flex-wrap">
              <button onClick={backToList} className="text-blue-500 hover:text-blue-700 text-[11px]">← Volver al catálogo</button>
              {saveResult && (
                <span className="text-[10px] text-green-700 bg-green-50 border border-green-200 rounded px-2 py-0.5">
                  ✓ Guardado — {saveResult.changes} campo(s) modificado(s)
                </span>
              )}
              {proposeResult && (
                <span className="text-[10px] text-green-700 bg-green-50 border border-green-200 rounded px-2 py-0.5">
                  ✓ Merge propuesto — pendiente en la pestaña Venue Candidates
                </span>
              )}
            </div>
            <VenueDetail
              venueId={selectedId}
              onNavigateTo={(id) => handleSelectVenue(id)}
              onEditRequest={() => { setSaveResult(null); setEditMode(true) }}
              onProposeMerge={(venue) => handleProposeMerge(venue)}
              onNavigateToEvent={onNavigateToEvent}
            />
          </>
        )}
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 flex-shrink-0">
        <span className="text-xs font-semibold text-gray-900">
          Catálogo de venues {total != null && <span className="text-gray-400 font-normal">({total})</span>}
        </span>
        <button onClick={() => setCreateMode(true)}
          className="px-3 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700">
          + Nuevo venue
        </button>
      </div>

      {/* Filters toolbar */}
      <div className="border-b border-gray-200 bg-white px-4 py-2.5 flex flex-wrap items-center gap-2 flex-shrink-0">
        <CriteriaInput
          value={searchDraft}
          onChange={setSearchDraft}
          onCommit={commitSearchTerm}
          placeholder="Buscar venue… (Enter)"
          className="w-48"
          testId="venue-search-input"
        />
        <CriteriaInput
          value={cityDraft}
          onChange={setCityDraft}
          onCommit={commitCityTerm}
          placeholder="Filtrar ciudad… (Enter)"
          className="w-40"
        />
        <button
          onClick={() => multiValues(city).some(c => c.toLowerCase() === 'córdoba') ? removeCityTerm('Córdoba') : filterByCity('Córdoba')}
          className={[
            'text-[10px] px-2 py-1.5 rounded border shrink-0',
            multiValues(city).some(c => c.toLowerCase() === 'córdoba' || c.toLowerCase() === 'cordoba')
              ? 'bg-gray-900 text-white border-gray-900'
              : 'border-gray-300 text-gray-600 hover:border-gray-400',
          ].join(' ')}
        >
          Córdoba
        </button>

        <div className="h-4 w-px bg-gray-200 mx-1" />

        {['active', 'merged', 'all'].map(s => (
          <button
            key={s}
            onClick={() => updateFilter({ status: s })}
            className={[
              'text-[10px] px-2 py-1 rounded border',
              statusFilter === s ? 'bg-gray-900 text-white border-gray-900' : 'border-gray-300 text-gray-500 hover:border-gray-400',
            ].join(' ')}
          >
            {s}
          </button>
        ))}

        <button
          onClick={() => updateFilter({ noCity: !noCity })}
          className={[
            'text-[10px] px-2 py-1 rounded border',
            noCity ? 'bg-orange-500 text-white border-orange-500' : 'border-gray-300 text-gray-500 hover:border-gray-400',
          ].join(' ')}
        >
          sin ciudad
        </button>

        <button
          onClick={() => updateFilter({ drift: !driftOnly })}
          className={[
            'text-[10px] px-2 py-1 rounded border',
            driftOnly ? 'bg-orange-500 text-white border-orange-500' : 'border-gray-300 text-gray-500 hover:border-gray-400',
          ].join(' ')}
        >
          drift
        </button>

        <div className="h-4 w-px bg-gray-200 mx-1" />

        <button
          onClick={() => dupView ? setDupView(false) : enterDupView()}
          className={[
            'text-[10px] px-2 py-1 rounded border',
            dupView ? 'bg-purple-600 text-white border-purple-600' : 'border-purple-300 text-purple-600 hover:border-purple-400',
          ].join(' ')}
        >
          Duplicados
        </button>
      </div>

      {/* Active filter chips (§11) — search/city are the only multi-value
          dimensions here (status/noCity/drift are single toggle buttons
          above, not chip-represented — consistent with how Events keeps
          origin/visibility/temporal as single toggles, not chips, since
          they're already single-valued exclusive choices). */}
      {(multiValues(search).length > 0 || multiValues(city).length > 0) && (
        <div className="px-4 py-1.5 bg-blue-50/50 border-b border-blue-100 flex flex-wrap items-center gap-2 flex-shrink-0">
          <FilterChips
            dimensionLabel="Nombre"
            values={multiValues(search).map(v => ({ value: v, label: `"${v}"` }))}
            onRemove={removeSearchTerm}
          />
          <FilterChips
            dimensionLabel="Ciudad"
            values={multiValues(city).map(v => ({ value: v }))}
            onRemove={removeCityTerm}
          />
          <button
            onClick={() => onFiltersChange({ search: null, city: null, page: 0 })}
            className="ml-auto text-[10px] text-blue-400 hover:text-blue-700 underline"
          >
            Limpiar filtros
          </button>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {dupView ? (
          <DuplicateGroups
            groups={dupGroups}
            counts={dupCounts}
            loading={dupLoading}
            error={dupError}
            onReload={loadDuplicates}
            onSelectVenue={(id) => handleSelectVenue(id)}
            onProposeMerge={handleProposeMerge}
          />
        ) : (
          collectionStatus({ loading, error, isEmpty: rows.length === 0 }) ?? (
            <>
              <table className="hidden md:table w-full text-xs border-collapse">
                <thead className="sticky top-0 bg-white border-b border-gray-200 z-[1]">
                  <tr>
                    {VENUE_ORDER_OPTIONS.map(opt => (
                      <th
                        key={opt.value}
                        onClick={() => updateFilter({ order: opt.value })}
                        className={`px-2 py-2 font-semibold text-gray-500 cursor-pointer select-none hover:text-gray-700 whitespace-nowrap ${
                          // Eventos is a right-aligned numeric column (see
                          // VenueTableRow's matching <td> — text-right
                          // font-mono) — the header must match that
                          // alignment (UX loop 3 §10) or the count values
                          // visually drift from their column.
                          opt.value === 'events' ? 'text-right' : 'text-left'
                        }`}
                        title={`Ordenar por ${opt.label}`}
                      >
                        {opt.column} <span className="text-gray-300">{order === opt.value ? '●' : '○'}</span>
                      </th>
                    ))}
                    <th className="px-2 py-2 text-left font-semibold text-gray-500">Estado / calidad</th>
                    <th className="px-2 py-2 text-left font-semibold text-gray-500">Actualizado</th>
                    <th className="px-2 py-2 text-right font-semibold text-gray-500">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(v => <VenueTableRow key={v.id} venue={v} onSelect={handleSelectVenue} onFilterByCity={filterByCity} />)}
                </tbody>
              </table>
              <div className="md:hidden">
                {rows.map(v => <VenueCard key={v.id} venue={v} onSelect={handleSelectVenue} onFilterByCity={filterByCity} />)}
              </div>
            </>
          )
        )}
      </div>

      {!dupView && !loading && !error && rows.length > 0 && (
        <div className="flex items-center justify-between px-4 py-2 border-t border-gray-200 text-[11px] text-gray-500 flex-shrink-0">
          <span>Página {page + 1}{totalPages ? ` de ${totalPages}` : ''} · {total} venues{driftOnly && ' · filtrado por drift'}</span>
          <div className="flex gap-2">
            <button
              onClick={() => onFiltersChange({ page: Math.max(0, page - 1) })}
              disabled={page === 0}
              className="px-2 py-1 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
            >← Anterior</button>
            <button
              onClick={() => onFiltersChange({ page: page + 1 })}
              disabled={!hasNextPage}
              className="px-2 py-1 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
            >Siguiente →</button>
          </div>
        </div>
      )}
    </div>
  )
}
