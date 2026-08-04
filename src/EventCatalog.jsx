import { useState, useEffect, useCallback, useRef } from 'react'
import { adminFetch, VenuePicker, statusBadge, EventDetail, CreateForm } from './EventCreateForm.jsx'

// ---------------------------------------------------------------------------
// EventCatalog — Loop 2: Unified Event Catalog (read-only for provider
// events; preserves the existing manual-event authoring workflow unchanged).
//
// Replaces the old EventCreateForm root (manual-only list/detail) as the
// 'crear-evento' section's content. Shows manual AND provider events in one
// list, with server-side filtering/search/pagination/sorting. Provider rows
// are read-only; manual rows keep their existing edit/publish/cancel/audit
// actions via the (unmodified) EventDetail component imported above.
//
// URL state (section + filters + selection) is owned by the caller (App.jsx)
// via nav-config.js's buildHash/parseHash 'crear-evento' contract — this
// component is controlled: it receives `filters` + `onFiltersChange` rather
// than owning its own source of truth for anything that must survive a
// refresh or browser back/forward.
// ---------------------------------------------------------------------------

const PAGE_SIZE = 25

const ORIGIN_OPTIONS = [
  { value: 'all',      label: 'Todos' },
  { value: 'manual',   label: 'Manuales' },
  { value: 'provider', label: 'Proveedores' },
]

const TEMPORAL_OPTIONS = [
  { value: 'upcoming', label: 'Próximos' },
  { value: 'past',     label: 'Pasados' },
  { value: 'all',      label: 'Todas las fechas' },
]

const SORT_OPTIONS = [
  { value: 'date_asc',  label: 'Fecha ↑' },
  { value: 'date_desc', label: 'Fecha ↓' },
]

// Display-label prettification only — never a source of truth for which
// providers exist (that's derived from the data itself, see `providersSeen`
// below, following the same pattern as VenueDiscrepancies.jsx).
const PROVIDER_LABELS = {
  manual: 'Manual',
  alpogo: 'Alpogo',
  autoentrada: 'Autoentrada',
  edenentradas: 'Edenentradas',
  plazadelamusica: 'Plaza de la Música',
  quality: 'Quality',
  ticketmaster: 'Ticketmaster',
}

function providerLabel(p) {
  return PROVIDER_LABELS[p] ?? p
}

function isManualId(id) {
  return typeof id === 'string' && id.startsWith('manual-')
}

function fmtDate(y, m, d) {
  if (!y) return '—'
  return `${y}-${String(m ?? '').padStart(2, '0')}-${String(d ?? '').padStart(2, '0')}`
}

// Deterministic, from-current-fields-only data quality warnings. No
// speculative scoring — a plain list of concrete gaps.
function dataQualityWarnings(e) {
  const warnings = []
  if (!e.venue_id && !e.venue_name) warnings.push('Sin venue')
  if (!e.media || (Array.isArray(e.media) && e.media.length === 0)) warnings.push('Sin imagen')
  if (!e.ticket_url) warnings.push('Sin link de tickets')
  if (!e.city) warnings.push('Sin ciudad')
  if (!e.year || !e.month || !e.day) warnings.push('Fecha incompleta')
  if (isManualId(e.id) && !e.source_url) warnings.push('Sin URL de origen')
  return warnings
}

// ─── Filter toolbar ─────────────────────────────────────────────────────────

function Toolbar({ filters, onChange, providersSeen, venueLabel, onClearVenue }) {
  const [searchDraft, setSearchDraft] = useState(filters.search)
  const debounceRef = useRef(null)

  useEffect(() => { setSearchDraft(filters.search) }, [filters.search])

  function commitSearch(value) {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onChange({ search: value }), 300)
  }

  return (
    <div className="border-b border-gray-200 bg-white px-4 py-2.5 flex flex-wrap items-center gap-2 flex-shrink-0">
      <input
        type="text"
        value={searchDraft}
        onChange={e => { setSearchDraft(e.target.value); commitSearch(e.target.value) }}
        placeholder="Buscar por título…"
        className="text-xs border border-gray-300 rounded px-2 py-1.5 w-48 focus:outline-none focus:border-blue-400"
      />

      <select
        value={filters.origin}
        onChange={e => onChange({ origin: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
        title="Origen: manual vs. proveedor"
      >
        {ORIGIN_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>

      <select
        value={filters.origin === 'manual' ? '' : (filters.provider ?? '')}
        onChange={e => onChange({ provider: e.target.value || null })}
        disabled={filters.origin === 'manual'}
        className="text-xs border border-gray-300 rounded px-2 py-1.5 disabled:opacity-40 disabled:bg-gray-50"
        title="Proveedor específico"
      >
        <option value="">Todos los proveedores</option>
        {providersSeen.filter(p => p !== 'manual').map(p => (
          <option key={p} value={p}>{providerLabel(p)}</option>
        ))}
      </select>

      <select
        value={filters.temporal}
        onChange={e => onChange({ temporal: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
      >
        {TEMPORAL_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>

      <input
        type="date"
        value={filters.date_from}
        onChange={e => onChange({ date_from: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
        title="Desde"
      />
      <span className="text-gray-300 text-xs">–</span>
      <input
        type="date"
        value={filters.date_to}
        onChange={e => onChange({ date_to: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
        title="Hasta"
      />

      <select
        value={filters.sort}
        onChange={e => onChange({ sort: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
      >
        {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>

      {venueLabel && (
        <span className="flex items-center gap-1 text-[11px] bg-blue-50 text-blue-700 px-2 py-1 rounded">
          Venue: <strong>{venueLabel}</strong>
          <button onClick={onClearVenue} className="text-blue-400 hover:text-blue-600 ml-1" title="Quitar filtro de venue">✕</button>
        </span>
      )}
    </div>
  )
}

// ─── Active filter chips (visibility requirement) ──────────────────────────

function ActiveFilterChips({ filters, venueLabel }) {
  const chips = []
  if (filters.search)   chips.push(`título: "${filters.search}"`)
  if (filters.origin !== 'all') chips.push(`origen: ${ORIGIN_OPTIONS.find(o => o.value === filters.origin)?.label}`)
  if (filters.provider) chips.push(`proveedor: ${providerLabel(filters.provider)}`)
  if (filters.temporal !== 'upcoming') chips.push(TEMPORAL_OPTIONS.find(o => o.value === filters.temporal)?.label)
  if (filters.date_from) chips.push(`desde ${filters.date_from}`)
  if (filters.date_to)   chips.push(`hasta ${filters.date_to}`)
  if (venueLabel) chips.push(`venue: ${venueLabel}`)

  if (chips.length === 0) return null

  return (
    <div className="px-4 py-1.5 bg-blue-50/50 border-b border-blue-100 text-[10px] text-blue-600 flex flex-wrap gap-1.5">
      {chips.map((c, i) => (
        <span key={i} className="bg-white px-1.5 py-0.5 rounded border border-blue-100">{c}</span>
      ))}
    </div>
  )
}

// ─── Event list row ─────────────────────────────────────────────────────────

function EventRow({ event, onSelect, selected }) {
  const manual = isManualId(event.id)
  const warnings = dataQualityWarnings(event)
  const hasImage = event.media && Array.isArray(event.media) && event.media.length > 0

  return (
    <button
      onClick={() => onSelect(event.id)}
      className={`w-full text-left px-4 py-2.5 hover:bg-gray-50 text-xs border-b border-gray-100 ${selected ? 'bg-blue-50' : ''}`}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${manual ? 'bg-purple-100 text-purple-700' : 'bg-sky-100 text-sky-700'}`}>
          {manual ? 'Manual' : providerLabel(event.provider)}
        </span>
        {manual && (
          <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${statusBadge(event.status)}`}>
            {event.status ?? 'draft'}
          </span>
        )}
        <span className="font-semibold text-gray-900 truncate flex-1">{event.title}</span>
      </div>
      <div className="text-gray-400 mt-0.5 flex items-center gap-2 flex-wrap">
        <span className="font-mono">{fmtDate(event.year, event.month, event.day)}</span>
        {event.venue_name && <span>· {event.venue_name}</span>}
        {event.city && <span className="text-gray-300">({event.city})</span>}
        {event.ticket_url && <span title="Tiene link de tickets">🎟</span>}
        {hasImage && <span title="Tiene imagen">🖼</span>}
        {event.source_url && <span title="Tiene URL de origen">🔗</span>}
      </div>
      {warnings.length > 0 && (
        <div className="mt-1 flex flex-wrap gap-1">
          {warnings.map((w, i) => (
            <span key={i} className="text-[9px] px-1 py-0.5 bg-amber-50 text-amber-600 rounded border border-amber-100">{w}</span>
          ))}
        </div>
      )}
    </button>
  )
}

// ─── Provider event read-only detail ────────────────────────────────────────

function extractionMetaSummary(meta) {
  if (!meta || typeof meta !== 'object') return null
  const { extractor_version, extracted_at, confidence, low_confidence_fields } = meta
  if (!extractor_version && !extracted_at && confidence == null && !low_confidence_fields) return null
  return { extractor_version, extracted_at, confidence, low_confidence_fields }
}

function ProviderEventDetail({ event, onBack }) {
  const [showRaw, setShowRaw] = useState(false)
  const dateStr = fmtDate(event.year, event.month, event.day)
  const metaSummary = extractionMetaSummary(event.extraction_meta)

  return (
    <div className="p-4 text-xs overflow-y-auto">
      <button onClick={onBack} className="text-blue-500 hover:text-blue-700 mb-3 text-[11px]">← Volver</button>

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="px-2 py-0.5 rounded font-semibold text-[10px] bg-sky-100 text-sky-700">
          {providerLabel(event.provider)}
        </span>
        <h2 className="font-bold text-gray-900">{event.title}</h2>
      </div>

      <div className="mb-3 px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded text-[11px] text-gray-500">
        Evento administrado por proveedor — solo lectura en Workbench.
      </div>

      <div className="grid grid-cols-2 gap-1 text-[11px] text-gray-600 mb-4">
        <span><strong>ID:</strong> <span className="font-mono">{event.id}</span></span>
        <span><strong>Proveedor:</strong> {providerLabel(event.provider)}</span>
        <span><strong>Venue:</strong> {event.venue_name ?? '—'}</span>
        <span><strong>Fecha:</strong> {dateStr}{event.start_time ? ` ${event.start_time}` : ''}</span>
        <span><strong>Ciudad:</strong> {event.city ?? '—'}</span>
        <span><strong>Coords:</strong> {event.effective_lat?.toFixed?.(4) ?? event.lat?.toFixed?.(4) ?? '—'}, {event.effective_lng?.toFixed?.(4) ?? event.lng?.toFixed?.(4) ?? '—'}</span>
        {event.artist_name && <span><strong>Artista:</strong> {event.artist_name}</span>}
        {event.category && <span><strong>Categoría:</strong> {event.category}</span>}
        {event.sale_status && <span><strong>Estado de venta:</strong> {event.sale_status}</span>}
        {event.dedup_key && <span className="col-span-2"><strong>Dedup key:</strong> <span className="font-mono text-[10px]">{event.dedup_key}</span></span>}
      </div>

      {event.description && (
        <div className="mb-3">
          <p className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Descripción</p>
          <p className="text-gray-700">{event.description}</p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-4">
        {event.ticket_url && (
          <a href={event.ticket_url} target="_blank" rel="noreferrer"
             className="px-2.5 py-1 border border-gray-300 rounded text-[11px] hover:border-gray-400">
            Ver tickets ↗
          </a>
        )}
        {event.source_url && (
          <a href={event.source_url} target="_blank" rel="noreferrer"
             className="px-2.5 py-1 border border-gray-300 rounded text-[11px] hover:border-gray-400">
            URL de origen ↗
          </a>
        )}
      </div>

      {metaSummary && (
        <div className="mb-4">
          <p className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Extracción</p>
          <div className="text-[11px] text-gray-600 space-y-0.5">
            {metaSummary.extractor_version && <div>Versión: {metaSummary.extractor_version}</div>}
            {metaSummary.extracted_at && <div>Extraído: {new Date(metaSummary.extracted_at).toLocaleString()}</div>}
            {metaSummary.confidence != null && <div>Confianza: {metaSummary.confidence}</div>}
            {metaSummary.low_confidence_fields?.length > 0 && (
              <div>Campos de baja confianza: {metaSummary.low_confidence_fields.join(', ')}</div>
            )}
          </div>
          <button onClick={() => setShowRaw(v => !v)} className="text-[10px] text-blue-500 hover:text-blue-700 mt-1">
            {showRaw ? 'Ocultar JSON crudo' : 'Ver JSON crudo'}
          </button>
          {showRaw && (
            <pre className="mt-1 p-2 bg-gray-50 border border-gray-200 rounded text-[10px] overflow-x-auto">
              {JSON.stringify(event.extraction_meta, null, 2)}
            </pre>
          )}
        </div>
      )}

      <p className="text-[10px] text-gray-400 mt-4">
        Los eventos de proveedor se crean y actualizan mediante el pipeline de ingesta.
        Edición, reasignación de venue y cancelación quedan fuera del alcance de este loop.
      </p>
    </div>
  )
}

// ─── Detail panel dispatcher ────────────────────────────────────────────────

function DetailPanel({ eventId, onBack, onRefresh }) {
  const [event, setEvent]     = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState(null)

  useEffect(() => {
    if (!eventId) return
    setLoading(true); setError(null); setEvent(null)
    adminFetch(`/${eventId}`)
      .then(r => {
        if (!r.ok) { setError(r.error ?? 'No se pudo cargar el evento'); return }
        setEvent(r.event)
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false))
  }, [eventId])

  if (loading) return <div className="p-4 text-xs text-gray-400">Cargando…</div>
  if (error)   return (
    <div className="p-4 text-xs">
      <button onClick={onBack} className="text-blue-500 hover:text-blue-700 mb-3 text-[11px] block">← Volver</button>
      <p className="text-red-500">{error}</p>
    </div>
  )
  if (!event) return null

  if (isManualId(event.id)) {
    return <EventDetail eventSummary={{ id: event.id }} onBack={onBack} onRefresh={onRefresh} />
  }
  return <ProviderEventDetail event={event} onBack={onBack} />
}

// ─── Root: EventCatalog ──────────────────────────────────────────────────────
//
// `filters` shape matches nav-config.js's eventCatalog contract:
//   { venue, origin, search, event, temporal, date_from, date_to }
// plus locally-owned (non-URL) `provider` and `sort`, which are intentionally
// NOT part of the URL contract per the task's "avoid placing every transient
// UI state in the URL" guidance — provider narrows within an origin and sort
// is a display preference, neither is essential for a bookmarkable/shareable
// link the way venue/origin/search/date/selection are.

export default function EventCatalog({ filters, onFiltersChange, venueLabel }) {
  const [provider, setProvider] = useState(null)
  const [sort, setSort]         = useState('date_asc')
  const [page, setPage]         = useState(0)
  const [events, setEvents]     = useState([])
  const [total, setTotal]       = useState(null)
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState(null)
  const [providersSeen, setProvidersSeen] = useState([])
  const [creating, setCreating] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)

  const selectedId = filters.event

  // Reset to page 0 whenever a filter that changes the result set changes.
  useEffect(() => { setPage(0) }, [filters.origin, filters.search, filters.venue, filters.temporal, filters.date_from, filters.date_to, provider, sort])

  const load = useCallback(() => {
    setLoading(true); setError(null)
    const params = new URLSearchParams()
    if (filters.origin && filters.origin !== 'all') params.set('origin', filters.origin)
    if (provider) params.set('provider', provider)
    if (filters.search) params.set('search', filters.search)
    if (filters.venue) params.set('venue_id', filters.venue)
    if (filters.temporal) params.set('temporal', filters.temporal)
    if (filters.date_from) params.set('date_from', filters.date_from)
    if (filters.date_to) params.set('date_to', filters.date_to)
    params.set('sort', sort)
    params.set('limit', String(PAGE_SIZE))
    params.set('offset', String(page * PAGE_SIZE))

    adminFetch(`/events?${params.toString()}`)
      .then(r => {
        if (!r.ok) { setError(r.error ?? 'events_list_failed'); return }
        setEvents(r.events ?? [])
        setTotal(r.total ?? null)
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false))
  }, [filters.origin, filters.search, filters.venue, filters.temporal, filters.date_from, filters.date_to, provider, sort, page, refreshKey])

  useEffect(() => { load() }, [load])

  // Derive the set of providers seen so far (from currently-loaded rows) for
  // the provider dropdown — same dynamic-derivation pattern used in
  // VenueDiscrepancies.jsx, never a hardcoded list.
  useEffect(() => {
    setProvidersSeen(prev => {
      const merged = new Set(prev)
      for (const e of events) if (e.provider) merged.add(e.provider)
      return [...merged].sort()
    })
  }, [events])

  function updateFilters(patch) {
    onFiltersChange(patch)
  }

  function selectEvent(id) {
    onFiltersChange({ event: id })
  }

  function backToList() {
    onFiltersChange({ event: null })
  }

  function refresh() {
    setRefreshKey(k => k + 1)
  }

  const totalPages = total != null ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : null
  const hasNextPage = total != null ? (page + 1) * PAGE_SIZE < total : events.length === PAGE_SIZE

  if (creating) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="px-4 pt-4">
          <button onClick={() => setCreating(false)} className="text-blue-500 hover:text-blue-700 text-[11px]">← Volver al catálogo</button>
        </div>
        <CreateForm onCreated={event => { setCreating(false); refresh(); onFiltersChange({ event: event.id }) }} />
      </div>
    )
  }

  if (selectedId) {
    return (
      <div className="h-full overflow-y-auto">
        <DetailPanel eventId={selectedId} onBack={backToList} onRefresh={refresh} />
      </div>
    )
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-gray-200 flex-shrink-0">
        <span className="text-xs font-semibold text-gray-900">
          Catálogo de eventos {total != null && <span className="text-gray-400 font-normal">({total})</span>}
        </span>
        <button onClick={() => setCreating(true)}
          className="px-3 py-1 bg-blue-600 text-white rounded text-xs hover:bg-blue-700">
          + Nuevo borrador manual
        </button>
      </div>

      <Toolbar
        filters={{ ...filters, provider, sort }}
        onChange={patch => {
          if ('provider' in patch) { setProvider(patch.provider); return }
          if ('sort' in patch)     { setSort(patch.sort); return }
          updateFilters(patch)
        }}
        providersSeen={providersSeen}
        venueLabel={venueLabel}
        onClearVenue={() => updateFilters({ venue: null })}
      />
      <ActiveFilterChips filters={{ ...filters, provider }} venueLabel={venueLabel} />

      <div className="flex-1 overflow-y-auto">
        {loading && <p className="text-xs text-gray-400 p-4">Cargando eventos…</p>}
        {!loading && error && (
          <p className="text-xs text-red-500 p-4">Error al cargar eventos: {error}</p>
        )}
        {!loading && !error && events.length === 0 && (
          <p className="text-xs text-gray-400 p-4">
            {filters.search || filters.origin !== 'all' || provider || filters.venue || filters.date_from || filters.date_to
              ? 'Ningún evento coincide con los filtros actuales.'
              : 'No hay eventos.'}
          </p>
        )}
        {!loading && !error && events.length > 0 && (
          <div>
            {events.map(e => (
              <EventRow key={e.id} event={e} onSelect={selectEvent} selected={e.id === selectedId} />
            ))}
          </div>
        )}
      </div>

      {!loading && !error && events.length > 0 && (
        <div className="flex items-center justify-between px-4 py-2 border-t border-gray-200 text-[11px] text-gray-500 flex-shrink-0">
          <span>
            Página {page + 1}{totalPages ? ` de ${totalPages}` : ''}
            {total != null && ` · ${total} eventos`}
          </span>
          <div className="flex gap-2">
            <button
              onClick={() => setPage(p => Math.max(0, p - 1))}
              disabled={page === 0}
              className="px-2 py-1 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
            >
              ← Anterior
            </button>
            <button
              onClick={() => setPage(p => p + 1)}
              disabled={!hasNextPage}
              className="px-2 py-1 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
            >
              Siguiente →
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
