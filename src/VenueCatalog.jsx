import { useState, useEffect, useCallback, useRef } from 'react'
import VenueEditForm from './VenueEditForm.jsx'
import VenueCreateForm from './VenueCreateForm.jsx'
import VenueMergeProposeForm from './VenueMergeProposeForm.jsx'
import { authClient } from './LoginForm.jsx'
import { buildHash } from './nav-config.js'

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

function VenueDetail({ venueId, onNavigateTo, onEditRequest, onProposeMerge }) {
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

  return (
    <div className="p-5 max-w-2xl text-xs overflow-y-auto h-full">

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

      {/* Campos del venue */}
      <Section title="Campos del registro">
        <FieldGrid>
          <Field label="canonical_name"       value={fmt(venue.canonical_name)} />
          <Field label="display_name"         value={fmt(venue.display_name)} />
          <Field label="city"                 value={fmt(venue.city)} highlight={!venue.city} />
          <Field label="region"               value={fmt(venue.region)} />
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
            {events.map(e => (
              <div key={e.id} className="flex gap-2 items-baseline py-1 border-b border-gray-100 last:border-0">
                <span className="text-gray-400 w-20 shrink-0 font-mono">{fmtEventDate(e.year, e.month, e.day)}</span>
                <span className="text-gray-800 flex-1 truncate">{e.title}</span>
                <span className="text-gray-400 shrink-0">{e.provider}</span>
              </div>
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

function VenueRow({ venue, isSelected, onClick }) {
  const hasDrift    = Number(venue.real_event_count) !== Number(venue.stored_event_count)
  const hasAliases  = venue.aliases?.length > 0
  const isMerged    = !!venue.merged_into

  return (
    <button
      className={[
        'w-full text-left px-4 py-2.5 border-b border-gray-100 flex items-center gap-3',
        'hover:bg-gray-50 transition-colors',
        isSelected ? 'bg-blue-50 border-l-2 border-l-blue-500' : 'border-l-2 border-l-transparent',
        isMerged ? 'opacity-50' : '',
      ].join(' ')}
      onClick={onClick}
    >
      {/* Name */}
      <span className={`flex-1 truncate text-xs ${isMerged ? 'line-through text-gray-400' : 'text-gray-900'}`}>
        {venue.canonical_name}
      </span>

      {/* City */}
      <span className="text-[10px] text-gray-500 shrink-0 w-24 truncate text-right">
        {venue.city ?? <em className="text-orange-400 not-italic">sin ciudad</em>}
      </span>

      {/* Event count */}
      <span className="text-[10px] text-gray-400 shrink-0 w-10 text-right font-mono">
        {venue.real_event_count}
      </span>

      {/* Badges */}
      <div className="flex gap-1 shrink-0 w-28 justify-end">
        {hasDrift    && <DriftBadge stored={venue.stored_event_count} real={venue.real_event_count} />}
        {isMerged    && <Pill color="gray">merged</Pill>}
        {hasAliases  && <Pill color="blue">{venue.aliases.length}a</Pill>}
      </div>
    </button>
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

export default function VenueCatalog() {
  // List state
  const [rows, setRows]           = useState([])
  const [total, setTotal]         = useState(0)
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState(null)
  const [offset, setOffset]       = useState(0)

  // Filters
  const [search, setSearch]       = useState('')
  const [city, setCity]           = useState('')
  const [statusFilter, setStatus] = useState('active')
  const [noCity, setNoCity]       = useState(false)
  const [driftOnly, setDriftOnly] = useState(false)
  const [order, setOrder]         = useState('events')

  // Detail + edit mode
  const [selectedId, setSelectedId] = useState(null)
  const [editMode, setEditMode]     = useState(false)
  const [createMode, setCreateMode] = useState(false)
  const [saveResult, setSaveResult] = useState(null)
  const [createResult, setCreateResult] = useState(null)

  // Merge-propose mode: { baseVenue, prefillPartner? } | null
  const [mergeProposal, setMergeProposal] = useState(null)
  const [proposeResult, setProposeResult] = useState(null)

  // Duplicates sub-view (item #3): left panel switches to duplicate-groups mode
  const [dupView, setDupView]       = useState(false)
  const [dupGroups, setDupGroups]   = useState([])
  const [dupCounts, setDupCounts]   = useState({})
  const [dupLoading, setDupLoading] = useState(false)
  const [dupError, setDupError]     = useState(null)

  // Debounce search
  const searchTimer = useRef(null)
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [debouncedCity, setDebouncedCity]     = useState('')

  useEffect(() => {
    clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => {
      setDebouncedSearch(search)
      setDebouncedCity(city)
      setOffset(0)
    }, 300)
  }, [search, city])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    const t0 = performance.now()
    try {
      const result = await fetchVenues({
        search: debouncedSearch,
        city:   debouncedCity,
        statusFilter,
        noCity,
        driftOnly,
        order,
        offset,
      })
      setRows(result.rows)
      setTotal(result.total)
      if (import.meta.env.DEV) {
        console.log(`[venue-catalog:load] ${result.rows.length} rows in ${(performance.now() - t0).toFixed(0)}ms`)
      }
    } catch (err) {
      setError(err.message)
    }
    setLoading(false)
  }, [debouncedSearch, debouncedCity, statusFilter, noCity, driftOnly, order, offset])

  useEffect(() => { load() }, [load])

  const handleFilterChange = (setter) => (val) => {
    setter(val)
    setOffset(0)
  }

  function handleSelectVenue(id) {
    setSelectedId(id)
    setEditMode(false)
    setCreateMode(false)
    setSaveResult(null)
    setCreateResult(null)
  }

  function handleSaved(result) {
    setSaveResult(result)
    setEditMode(false)
    // The PATCH response carries the fresh venue; remount the detail panel so it
    // re-fetches authoritative state (incl. sub-sections), then refresh the list
    // to reflect canonical_name/city changes.
    const id = selectedId
    setSelectedId(null)
    setTimeout(() => setSelectedId(id), 50)
    load()
  }

  function handleCreated(result) {
    setCreateResult(result)
    setCreateMode(false)
    setSelectedId(result.venue_id)
    setOffset(0)
    load()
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
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1

  return (
    <div className="h-full flex overflow-hidden">

      {/* LEFT: list */}
      <div className="w-[420px] flex flex-col border-r border-gray-200 overflow-hidden flex-shrink-0 bg-white">

        {/* Header + filters */}
        <div className="px-3 py-2 border-b border-gray-200 flex-shrink-0 space-y-2">
          {/* New venue */}
          <button
            onClick={() => { setCreateMode(true); setEditMode(false); setCreateResult(null); setSaveResult(null) }}
            className="w-full text-[11px] px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 font-semibold"
          >
            + Nuevo venue
          </button>

          {/* Search */}
          <input
            type="text"
            placeholder="Buscar venue…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
          />

          {/* City + quick Córdoba */}
          <div className="flex gap-1">
            <input
              type="text"
              placeholder="Filtrar ciudad…"
              value={city}
              onChange={e => handleFilterChange(setCity)(e.target.value)}
              className="flex-1 text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
            />
            <button
              onClick={() => { handleFilterChange(setCity)('Córdoba') }}
              className={[
                'text-[10px] px-2 py-1.5 rounded border shrink-0',
                city.toLowerCase() === 'córdoba' || city.toLowerCase() === 'cordoba'
                  ? 'bg-gray-900 text-white border-gray-900'
                  : 'border-gray-300 text-gray-600 hover:border-gray-400',
              ].join(' ')}
            >
              Córdoba
            </button>
            {city && (
              <button
                onClick={() => handleFilterChange(setCity)('')}
                className="text-[10px] px-2 py-1.5 rounded border border-gray-200 text-gray-400 hover:border-gray-400"
              >
                ✕
              </button>
            )}
          </div>

          {/* Toggles row */}
          <div className="flex gap-1 flex-wrap">
            {/* Status */}
            {['active', 'merged', 'all'].map(s => (
              <button
                key={s}
                onClick={() => handleFilterChange(setStatus)(s)}
                className={[
                  'text-[10px] px-2 py-0.5 rounded border',
                  statusFilter === s
                    ? 'bg-gray-900 text-white border-gray-900'
                    : 'border-gray-300 text-gray-500 hover:border-gray-400',
                ].join(' ')}
              >
                {s}
              </button>
            ))}

            <div className="h-3 w-px bg-gray-200 self-center mx-0.5" />

            <button
              onClick={() => { setNoCity(v => !v); setOffset(0) }}
              className={[
                'text-[10px] px-2 py-0.5 rounded border',
                noCity
                  ? 'bg-orange-500 text-white border-orange-500'
                  : 'border-gray-300 text-gray-500 hover:border-gray-400',
              ].join(' ')}
            >
              sin ciudad
            </button>

            <button
              onClick={() => { setDriftOnly(v => !v); setOffset(0) }}
              className={[
                'text-[10px] px-2 py-0.5 rounded border',
                driftOnly
                  ? 'bg-orange-500 text-white border-orange-500'
                  : 'border-gray-300 text-gray-500 hover:border-gray-400',
              ].join(' ')}
            >
              drift
            </button>

            <div className="h-3 w-px bg-gray-200 self-center mx-0.5" />

            <button
              onClick={() => dupView ? setDupView(false) : enterDupView()}
              className={[
                'text-[10px] px-2 py-0.5 rounded border',
                dupView
                  ? 'bg-purple-600 text-white border-purple-600'
                  : 'border-purple-300 text-purple-600 hover:border-purple-400',
              ].join(' ')}
            >
              Duplicados
            </button>
          </div>

          {/* Sort */}
          <div className="flex gap-1 items-center flex-wrap">
            <span className="text-[10px] text-gray-400">Orden:</span>
            {[['events', 'eventos ↓'], ['name', 'nombre A-Z'], ['city', 'ciudad']].map(([val, label]) => (
              <button
                key={val}
                onClick={() => { setOrder(val); setOffset(0) }}
                className={[
                  'text-[10px] px-2 py-0.5 rounded border',
                  order === val
                    ? 'bg-gray-700 text-white border-gray-700'
                    : 'border-gray-300 text-gray-500 hover:border-gray-400',
                ].join(' ')}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Stats */}
        <div className="px-3 py-1.5 bg-gray-50 border-b border-gray-200 flex items-center gap-3 flex-shrink-0">
          <span className="text-[10px] text-gray-500">{total} venues</span>
          {driftOnly && <span className="text-[10px] text-orange-600">filtrado por drift</span>}
          <span className="ml-auto text-[10px] text-gray-400">
            p.{currentPage}/{totalPages || 1}
            {totalPages > 1 && (
              <>
                <button
                  onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                  disabled={offset === 0}
                  className="ml-2 px-1.5 py-0.5 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-100"
                >←</button>
                <button
                  onClick={() => setOffset(offset + PAGE_SIZE)}
                  disabled={offset + PAGE_SIZE >= total}
                  className="ml-1 px-1.5 py-0.5 border border-gray-300 rounded disabled:opacity-40 hover:bg-gray-100"
                >→</button>
              </>
            )}
          </span>
        </div>

        {/* Column headers */}
        <div className="px-4 py-1 border-b border-gray-200 flex gap-3 text-[10px] text-gray-400 flex-shrink-0">
          <span className="flex-1">venue</span>
          <span className="w-24 text-right">ciudad</span>
          <span className="w-10 text-right">evts</span>
          <span className="w-28 text-right">badges</span>
        </div>

        {/* List (or duplicates sub-view) */}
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
            <>
              {loading && (
                <div className="px-4 py-6 text-xs text-gray-400 text-center">Cargando…</div>
              )}
              {!loading && error && (
                <div className="px-4 py-6 text-xs text-red-600 text-center">Error: {error}</div>
              )}
              {!loading && !error && rows.length === 0 && (
                <div className="px-4 py-6 text-xs text-gray-400 text-center">Sin resultados.</div>
              )}
              {!loading && !error && rows.map(v => (
                <VenueRow
                  key={v.id}
                  venue={v}
                  isSelected={selectedId === v.id}
                  onClick={() => handleSelectVenue(v.id)}
                />
              ))}
            </>
          )}
        </div>
      </div>

      {/* RIGHT: detail, edit form, create form, or merge-propose form */}
      <div className="flex-1 overflow-hidden bg-gray-50 flex flex-col">
        {mergeProposal ? (
          <div className="flex-1 overflow-y-auto">
            <VenueMergeProposeForm
              apiFetch={adminFetchThrow}
              baseVenue={mergeProposal.baseVenue}
              prefillPartner={mergeProposal.prefillPartner}
              onProposed={handleProposed}
              onCancel={() => setMergeProposal(null)}
            />
          </div>
        ) : createMode ? (
          <VenueCreateForm
            onCreated={handleCreated}
            onCancel={() => setCreateMode(false)}
          />
        ) : editMode && selectedId ? (
          <EditPanel
            venueId={selectedId}
            onSaved={handleSaved}
            onCancel={() => { setEditMode(false); setSaveResult(null) }}
          />
        ) : (
          <>
            {createResult && (
              <div className="px-4 py-2 bg-green-50 border-b border-green-200 text-[10px] text-green-700 flex-shrink-0">
                ✓ Venue creado — {createResult.venue?.canonical_name}
              </div>
            )}
            {saveResult && (
              <div className="px-4 py-2 bg-green-50 border-b border-green-200 text-[10px] text-green-700 flex-shrink-0">
                ✓ Guardado — {saveResult.changes} campo(s) modificado(s)
              </div>
            )}
            {proposeResult && (
              <div className="px-4 py-2 bg-green-50 border-b border-green-200 text-[10px] text-green-700 flex-shrink-0">
                ✓ Merge propuesto — pendiente en la pestaña Venue Candidates
              </div>
            )}
            <div className="flex-1 overflow-y-auto">
              <VenueDetail
                venueId={selectedId}
                onNavigateTo={(id) => handleSelectVenue(id)}
                onEditRequest={() => { setSaveResult(null); setEditMode(true) }}
                onProposeMerge={(venue) => handleProposeMerge(venue)}
              />
            </div>
          </>
        )}
      </div>

    </div>
  )
}
