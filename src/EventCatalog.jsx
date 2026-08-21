import { useState, useEffect, useCallback, useRef } from 'react'
import { adminFetch, VenuePicker, statusBadge, EventDetail, CreateForm } from './EventCreateForm.jsx'

// ---------------------------------------------------------------------------
// EventCatalog — Loop 2: Unified Event Catalog (read-only for provider
// events; preserves the existing manual-event authoring workflow unchanged).
// Hardened in Loop 2.1 — see reports/workbench-events-catalog-loop-2-1-*.md:
//   1. Provider dropdown now sourced from the backend facets endpoint
//      (complete, not limited to loaded pages).
//   2. provider/status/sort now persist in the URL (were local-only state).
//   3. Manual-vs-provider classification now uses explicit origin
//      (event.is_manual / event.provider === 'manual'), never the id prefix.
//   4. Status filter added (draft/published/cancelled/none).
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
// refresh or browser back/forward. `filters` now includes provider/status/
// sort alongside the Loop 2 fields (venue/origin/search/event/temporal/
// date_from/date_to) — see nav-config.js's EVENT_CATALOG_PARAM_DEFAULTS.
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

// Sortable table columns — key matches the sort-key prefix the backend
// understands (events.js's VALID_SORT: `${key}_asc` / `${key}_desc`).
// Column/key pairs the backend does NOT support (venue navigation, provider
// workspace, etc.) are simply not listed here — §4's "only make a column
// sortable if the backend can support it cleanly".
const SORTABLE_COLUMNS = [
  { key: 'date',     label: 'Fecha' },
  { key: 'venue',    label: 'Venue' },
  { key: 'city',     label: 'Ubicación' },
  { key: 'provider', label: 'Proveedor' },
  { key: 'price',    label: 'Precio' },
  { key: 'status',   label: 'Estado' },
]

// Toolbar sort <select> — the only sort affordance on mobile, where there
// are no clickable column headers. Derived from SORTABLE_COLUMNS so the two
// never drift out of sync.
const SORT_OPTIONS = SORTABLE_COLUMNS.flatMap(col => [
  { value: `${col.key}_asc`,  label: `${col.label} ↑` },
  { value: `${col.key}_desc`, label: `${col.label} ↓` },
])

// Status options are NOT discovered dynamically the way providers are — the
// full editorial-status vocabulary is small, fixed, and already known (it's
// the manual-event lifecycle plus one explicit "no editorial status" bucket
// for provider rows — see events.js VALID_STATUS_VALUES, the single source
// of truth this list mirrors). 'none' is the documented wire value for
// "status IS NULL" — see Correction 4 in the Loop 2.1 report for why an
// empty string was rejected (ambiguous with "no filter applied").
const STATUS_OPTIONS = [
  { value: 'draft',     label: 'Borrador' },
  { value: 'published', label: 'Publicado' },
  { value: 'cancelled', label: 'Cancelado' },
  { value: 'none',      label: 'Sin estado editorial' },
]

// Visibility is a fixed, 3-value vocabulary — unlike providers (unbounded,
// discovered via the facets endpoint), it never needs a live count query.
// Loop 1 — Operator-controlled Hide/Unhide.
const VISIBILITY_OPTIONS = [
  { value: 'all',     label: 'Todos' },
  { value: 'visible', label: 'Visibles' },
  { value: 'hidden',  label: 'Ocultos' },
]

// Display-label prettification only — never a source of truth for which
// providers exist (that's now the backend facets endpoint's job — see
// fetchFacets below — following the same "don't hardcode existence, only
// labels" principle VenueDiscrepancies.jsx already established).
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

function statusLabel(s) {
  return STATUS_OPTIONS.find(o => o.value === s)?.label ?? s
}

// ─── Explicit origin/authority classification (Loop 2.1 correction) ───────
//
// Mirrors events.js's isManualEvent() — the UI must use the same rule the
// backend uses, never re-derive it independently. Priority: (1) is_manual if
// the backend already computed it (both list() and get() always set this
// now); (2) provider === 'manual' as a fallback if only a raw row somehow
// lacks is_manual; (3) fails CLOSED to false (read-only) if neither field is
// present — a missing/unknown origin is never treated as editable. The event
// id is NEVER consulted here.
function isManualEvent(event) {
  if (!event) return false
  if (typeof event.is_manual === 'boolean') return event.is_manual
  if (typeof event.provider === 'string') return event.provider === 'manual'
  return false
}

function fmtDate(y, m, d) {
  if (!y) return '—'
  return `${y}-${String(m ?? '').padStart(2, '0')}-${String(d ?? '').padStart(2, '0')}`
}

// Existing price fields only (§13/§3 — "use existing data", "do not create
// pricing normalization"). No currency conversion, no inference when both
// are null.
function fmtPrice(e) {
  const { price_min: min, price_max: max, currency } = e
  if (min == null && max == null) return '—'
  if (min === 0 && (max == null || max === 0)) return 'Gratis'
  const cur = currency ? `${currency} ` : '$'
  const fmt = (n) => `${cur}${Number(n).toLocaleString('es-AR')}`
  if (min != null && max != null && min !== max) return `${fmt(min)}–${fmt(max)}`
  return fmt(min ?? max)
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
  if (isManualEvent(e) && !e.source_url) warnings.push('Sin URL de origen')
  return warnings
}

// ─── Filter toolbar ─────────────────────────────────────────────────────────

function Toolbar({ filters, onChange, providerFacets, statusFacets, facetsLoading, venueLabel, onClearVenue }) {
  const [searchDraft, setSearchDraft] = useState(filters.search)
  const debounceRef = useRef(null)

  useEffect(() => { setSearchDraft(filters.search) }, [filters.search])

  function commitSearch(value) {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => onChange({ search: value }), 300)
  }

  // The currently-selected provider/status must always remain a valid
  // <option>, even if the facets endpoint hasn't returned it yet (e.g. right
  // after a URL-restored deep link, before the facets fetch resolves) or if
  // its count has since dropped to zero under the current scope — otherwise
  // the <select> would silently reset to a different option.
  const providerOptions = filters.provider && !providerFacets.some(f => f.value === filters.provider)
    ? [{ value: filters.provider, count: null }, ...providerFacets]
    : providerFacets
  const statusOptions = filters.status && !statusFacets.some(f => f.value === filters.status)
    ? [{ value: filters.status, count: null }, ...statusFacets]
    : statusFacets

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
        onChange={e => {
          const nextOrigin = e.target.value
          // Switching to 'manual' makes any selected provider meaningless
          // (manual rows have no provider facet) — clear it in the same URL
          // update rather than leaving a stale, backend-rejected combination.
          onChange(nextOrigin === 'manual' ? { origin: nextOrigin, provider: null } : { origin: nextOrigin })
        }}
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
        title="Proveedor específico — lista completa desde el backend, no solo lo cargado en pantalla"
      >
        <option value="">{facetsLoading ? 'Cargando proveedores…' : 'Todos los proveedores'}</option>
        {providerOptions.filter(f => f.value !== 'manual').map(f => (
          <option key={f.value} value={f.value}>
            {providerLabel(f.value)}{f.count != null ? ` (${f.count})` : ''}
          </option>
        ))}
      </select>

      <select
        value={filters.status ?? ''}
        onChange={e => onChange({ status: e.target.value || null })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
        title="Estado editorial"
      >
        <option value="">{facetsLoading ? 'Cargando estados…' : 'Todos los estados'}</option>
        {statusOptions.map(f => (
          <option key={f.value} value={f.value}>
            {statusLabel(f.value)}{f.count != null ? ` (${f.count})` : ''}
          </option>
        ))}
      </select>

      <select
        value={filters.visibility ?? 'all'}
        onChange={e => onChange({ visibility: e.target.value })}
        className="text-xs border border-gray-300 rounded px-2 py-1.5"
        title="Visibilidad"
      >
        {VISIBILITY_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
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
  if (filters.status)   chips.push(`estado: ${statusLabel(filters.status)}`)
  if (filters.visibility && filters.visibility !== 'all') {
    chips.push(`visibilidad: ${VISIBILITY_OPTIONS.find(o => o.value === filters.visibility)?.label}`)
  }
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

// ─── Small reusable primitives (Loop 1A §11 — deliberately tiny) ───────────
//
// Each exists because the SAME behavior is needed in at least two places
// (desktop table header sorting is one concern reused across 6 columns;
// row-level and bulk hide/unhide share one mutation shape; the responsive
// shell toggles between exactly two renderings of the same data). None of
// these grow into a framework — see §18 (complexity review) in the PR
// report for the explicit "removable without losing behavior" check.

// SortableHeader — used by all 6 sortable desktop <th>s. Click cycles
// unsorted→asc→desc→asc (there's no true "unsorted" state once a column has
// been clicked, since the backend always orders by *something*; the visual
// arrow simply reflects whichever column/direction is currently active).
function SortableHeader({ label, sortKey, currentSort, onSort }) {
  const isActive = currentSort.startsWith(sortKey + '_')
  const isAsc = currentSort === `${sortKey}_asc`
  const nextSort = isActive && isAsc ? `${sortKey}_desc` : `${sortKey}_asc`
  return (
    <th
      onClick={() => onSort(nextSort)}
      className="px-2 py-2 text-left font-semibold text-gray-500 cursor-pointer select-none hover:text-gray-700 whitespace-nowrap"
      title={`Ordenar por ${label}`}
    >
      {label}{' '}
      <span className="text-gray-300">
        {isActive ? (isAsc ? '▲' : '▼') : '↕'}
      </span>
    </th>
  )
}

// RowSelectionCheckbox — identical markup/stopPropagation contract needed
// both in the per-row checkbox and the header "select all on this page"
// checkbox (§7 — select-all is page-scoped only).
function RowSelectionCheckbox({ checked, onChange, indeterminate, label }) {
  const ref = useRef(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!indeterminate }, [indeterminate])
  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      onClick={e => e.stopPropagation()}
      aria-label={label}
      className="w-3.5 h-3.5 cursor-pointer"
    />
  )
}

// RowActionsMenu — the compact "···" menu (§3/§6). Shared verbatim between
// the desktop table row and the mobile card, both of which offer identical
// actions (Open / Ocultar / Volver a mostrar).
function RowActionsMenu({ event, onOpen, onHide, onUnhide, busy }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)

  useEffect(() => {
    if (!open) return
    function onDocClick(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [open])

  return (
    <div ref={ref} className="relative inline-block" onClick={e => e.stopPropagation()}>
      <button
        onClick={() => setOpen(v => !v)}
        disabled={busy}
        className="px-1.5 py-0.5 rounded text-gray-400 hover:text-gray-700 hover:bg-gray-100 disabled:opacity-40"
        title="Acciones"
      >
        ···
      </button>
      {open && (
        <div className="absolute right-0 z-10 mt-1 w-40 bg-white border border-gray-200 rounded shadow-lg text-xs py-1">
          <button
            onClick={() => { setOpen(false); onOpen(event.id) }}
            className="w-full text-left px-3 py-1.5 hover:bg-gray-50"
          >
            Abrir evento
          </button>
          {event.hidden_at ? (
            <button
              onClick={() => { setOpen(false); onUnhide(event.id) }}
              className="w-full text-left px-3 py-1.5 hover:bg-gray-50"
            >
              Volver a mostrar
            </button>
          ) : (
            <button
              onClick={() => { setOpen(false); onHide(event.id) }}
              className="w-full text-left px-3 py-1.5 hover:bg-gray-50"
            >
              Ocultar
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// BulkActionBar — appears only when selection is non-empty (§7).
function BulkActionBar({ count, onHideSelected, onUnhideSelected, onClear, busy }) {
  return (
    <div className="px-4 py-2 bg-blue-50 border-b border-blue-100 flex items-center gap-3 text-xs flex-shrink-0">
      <span className="text-blue-700 font-medium">{count} seleccionado{count === 1 ? '' : 's'}</span>
      <button
        onClick={onHideSelected}
        disabled={busy}
        className="px-2.5 py-1 border border-blue-300 bg-white rounded hover:border-blue-400 disabled:opacity-40"
      >
        Ocultar seleccionados
      </button>
      <button
        onClick={onUnhideSelected}
        disabled={busy}
        className="px-2.5 py-1 border border-blue-300 bg-white rounded hover:border-blue-400 disabled:opacity-40"
      >
        Volver a mostrar seleccionados
      </button>
      <button onClick={onClear} disabled={busy} className="text-blue-400 hover:text-blue-600 ml-auto disabled:opacity-40">
        Cancelar selección
      </button>
      {busy && <span className="text-blue-400">Procesando…</span>}
    </div>
  )
}

function EventBadges({ event }) {
  const manual = isManualEvent(event)
  return (
    <div className="flex items-center gap-1 flex-wrap">
      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${manual ? 'bg-purple-100 text-purple-700' : 'bg-sky-100 text-sky-700'}`}>
        {manual ? 'Manual' : providerLabel(event.provider)}
      </span>
      {/* Status badge only for manual events, which have a real editorial
          status. Provider events never show a status badge here — their
          status column is always null, and labeling that as "draft" (or any
          editorial state) would misrepresent an event the pipeline fully
          owns as if it were in an editorial workflow it never entered. */}
      {manual && (
        <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${statusBadge(event.status)}`}>
          {event.status ?? 'draft'}
        </span>
      )}
      {event.hidden_at && (
        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-gray-200 text-gray-600">Oculto</span>
      )}
    </div>
  )
}

// ─── Desktop table row ───────────────────────────────────────────────────────

function EventTableRow({ event, onSelect, selected, isChecked, onToggleCheck, onHide, onUnhide, busyId }) {
  const warnings = dataQualityWarnings(event)
  const busy = busyId === event.id

  return (
    <tr
      onClick={() => onSelect(event.id)}
      className={`cursor-pointer hover:bg-gray-50 border-b border-gray-100 ${selected ? 'bg-blue-50' : ''}`}
    >
      <td className="px-2 py-2 align-top">
        <RowSelectionCheckbox checked={isChecked} onChange={() => onToggleCheck(event.id)} label={`Seleccionar ${event.title}`} />
      </td>
      <td className="px-2 py-2 align-top max-w-xs">
        <div className="font-semibold text-gray-900 truncate">{event.title}</div>
        {warnings.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {warnings.map((w, i) => (
              <span key={i} className="text-[9px] px-1 py-0.5 bg-amber-50 text-amber-600 rounded border border-amber-100">{w}</span>
            ))}
          </div>
        )}
      </td>
      <td className="px-2 py-2 align-top font-mono whitespace-nowrap">
        {fmtDate(event.year, event.month, event.day)}{event.start_time ? ` ${event.start_time.slice(0, 5)}` : ''}
      </td>
      <td className="px-2 py-2 align-top truncate max-w-[10rem]">{event.venue_name ?? '—'}</td>
      <td className="px-2 py-2 align-top whitespace-nowrap text-gray-500">
        {event.city ? (event.region ? `${event.city} · ${event.region}` : event.city) : <span className="text-amber-600">Sin ciudad</span>}
      </td>
      <td className="px-2 py-2 align-top whitespace-nowrap">{isManualEvent(event) ? 'Manual' : providerLabel(event.provider)}</td>
      <td className="px-2 py-2 align-top whitespace-nowrap font-mono">{fmtPrice(event)}</td>
      <td className="px-2 py-2 align-top whitespace-nowrap">
        <EventBadges event={event} />
      </td>
      <td className="px-2 py-2 align-top text-right">
        <RowActionsMenu event={event} onOpen={onSelect} onHide={onHide} onUnhide={onUnhide} busy={busy} />
      </td>
    </tr>
  )
}

// ─── Mobile card ─────────────────────────────────────────────────────────────
//
// §9: same fields as the table, restructured for a dense card instead of a
// horizontally-scrolling row. Thumbnail only from `media` already present in
// the list payload (no per-card Event-detail fetch) — lazy-loaded, fixed
// dimensions.

function EventCard({ event, onSelect, onHide, onUnhide, busyId }) {
  const busy = busyId === event.id
  const thumbUrl = Array.isArray(event.media) && event.media[0]?.url ? event.media[0].url : null

  return (
    <button
      onClick={() => onSelect(event.id)}
      className="w-full text-left px-3 py-3 border-b border-gray-100 hover:bg-gray-50 flex gap-3"
    >
      {thumbUrl && (
        <img
          src={thumbUrl}
          alt=""
          loading="lazy"
          width={56}
          height={56}
          className="w-14 h-14 rounded object-cover flex-shrink-0 bg-gray-100"
        />
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <span className="font-semibold text-gray-900 text-xs leading-snug">{event.title}</span>
          <RowActionsMenu event={event} onOpen={onSelect} onHide={onHide} onUnhide={onUnhide} busy={busy} />
        </div>
        <div className="text-[11px] text-gray-500 mt-1 font-mono">
          {fmtDate(event.year, event.month, event.day)}{event.start_time ? ` ${event.start_time.slice(0, 5)}` : ''}
        </div>
        <div className="text-[11px] text-gray-400 truncate">
          {event.venue_name ?? '—'}{event.city ? ` · ${event.city}` : ''}
        </div>
        <div className="text-[11px] text-gray-500 mt-0.5">
          {isManualEvent(event) ? 'Manual' : providerLabel(event.provider)} · <span className="font-mono">{fmtPrice(event)}</span>
        </div>
        <div className="mt-1.5"><EventBadges event={event} /></div>
      </div>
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

function ProviderEventDetail({ event, onBack, onRefresh }) {
  const [showRaw, setShowRaw] = useState(false)
  const [current, setCurrent] = useState(event)
  const [busy, setBusy]       = useState(false)
  const [msg, setMsg]         = useState(null)
  const dateStr = fmtDate(current.year, current.month, current.day)
  const metaSummary = extractionMetaSummary(current.extraction_meta)

  // Visibility (hide/unhide) is the ONE mutation allowed on a provider-owned
  // event — everything else in this component stays read-only, per Loop 1's
  // explicit scope: this is an editorial override, not provider-field
  // editing. onRefresh() keeps the catalog list's "Oculto" badge in sync;
  // local state keeps this detail panel's own badge/button in sync without
  // a redundant re-fetch of the whole event.
  async function doHide() {
    setBusy(true); setMsg(null)
    const r = await adminFetch(`/${current.id}/hide`, { method: 'POST' })
    if (r.ok) { setCurrent(r.event); setMsg('Oculto.'); onRefresh?.() }
    else setMsg(`Error: ${r.error}`)
    setBusy(false)
  }

  async function doUnhide() {
    setBusy(true); setMsg(null)
    const r = await adminFetch(`/${current.id}/unhide`, { method: 'POST' })
    if (r.ok) { setCurrent(r.event); setMsg('Visible de nuevo.'); onRefresh?.() }
    else setMsg(`Error: ${r.error}`)
    setBusy(false)
  }

  return (
    <div className="p-4 text-xs overflow-y-auto">
      <button onClick={onBack} className="text-blue-500 hover:text-blue-700 mb-3 text-[11px]">← Volver</button>

      <div className="flex items-center gap-2 mb-3 flex-wrap">
        <span className="px-2 py-0.5 rounded font-semibold text-[10px] bg-sky-100 text-sky-700">
          {providerLabel(current.provider)}
        </span>
        {current.hidden_at && (
          <span className="px-2 py-0.5 rounded font-semibold text-[10px] bg-gray-200 text-gray-600">Oculto</span>
        )}
        <h2 className="font-bold text-gray-900">{current.title}</h2>
      </div>

      <div className="mb-3 px-2.5 py-1.5 bg-gray-50 border border-gray-200 rounded text-[11px] text-gray-500">
        Evento administrado por proveedor — solo lectura en Workbench.
      </div>

      {msg && <p className="mb-3 text-[11px] text-blue-700 bg-blue-50 px-2 py-1 rounded">{msg}</p>}

      <div className="mb-4">
        {current.hidden_at ? (
          <button onClick={doUnhide} disabled={busy}
            className="px-3 py-1.5 border border-gray-300 rounded text-xs hover:border-gray-400 disabled:opacity-40 w-fit">
            {busy ? 'Restaurando…' : 'Volver a mostrar'}
          </button>
        ) : (
          <button onClick={doHide} disabled={busy}
            className="px-3 py-1.5 border border-gray-300 rounded text-xs hover:border-gray-400 disabled:opacity-40 w-fit">
            {busy ? 'Ocultando…' : 'Ocultar'}
          </button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-1 text-[11px] text-gray-600 mb-4">
        <span><strong>ID:</strong> <span className="font-mono">{current.id}</span></span>
        <span><strong>Proveedor:</strong> {providerLabel(current.provider)}</span>
        <span><strong>Venue:</strong> {current.venue_name ?? '—'}</span>
        <span><strong>Fecha:</strong> {dateStr}{current.start_time ? ` ${current.start_time}` : ''}</span>
        <span><strong>Ciudad:</strong> {current.city ?? '—'}</span>
        <span><strong>Coords:</strong> {current.effective_lat?.toFixed?.(4) ?? current.lat?.toFixed?.(4) ?? '—'}, {current.effective_lng?.toFixed?.(4) ?? current.lng?.toFixed?.(4) ?? '—'}</span>
        {current.artist_name && <span><strong>Artista:</strong> {current.artist_name}</span>}
        {current.category && <span><strong>Categoría:</strong> {current.category}</span>}
        {current.sale_status && <span><strong>Estado de venta:</strong> {current.sale_status}</span>}
        {current.dedup_key && <span className="col-span-2"><strong>Dedup key:</strong> <span className="font-mono text-[10px]">{current.dedup_key}</span></span>}
      </div>

      {current.description && (
        <div className="mb-3">
          <p className="text-[10px] font-semibold text-gray-400 uppercase mb-1">Descripción</p>
          <p className="text-gray-700">{current.description}</p>
        </div>
      )}

      <div className="flex flex-wrap gap-2 mb-4">
        {current.ticket_url && (
          <a href={current.ticket_url} target="_blank" rel="noreferrer"
             className="px-2.5 py-1 border border-gray-300 rounded text-[11px] hover:border-gray-400">
            Ver tickets ↗
          </a>
        )}
        {current.source_url && (
          <a href={current.source_url} target="_blank" rel="noreferrer"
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
              {JSON.stringify(current.extraction_meta, null, 2)}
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
    // Guard against out-of-order resolution: if the operator navigates to a
    // second event before the first event's fetch resolves (the first was
    // observed taking >1s for a 404 lookup), the stale response must not be
    // allowed to overwrite state that by then belongs to a different eventId.
    let cancelled = false
    setLoading(true); setError(null); setEvent(null)
    adminFetch(`/${eventId}`)
      .then(r => {
        if (cancelled) return
        if (!r.ok) { setError(r.error ?? 'No se pudo cargar el evento'); return }
        setEvent(r.event)
      })
      .catch(err => { if (!cancelled) setError(err.message) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [eventId])

  if (loading) return <div className="p-4 text-xs text-gray-400">Cargando…</div>
  if (error)   return (
    <div className="p-4 text-xs">
      <button onClick={onBack} className="text-blue-500 hover:text-blue-700 mb-3 text-[11px] block">← Volver</button>
      <p className="text-red-500">{error}</p>
    </div>
  )
  if (!event) return null

  if (isManualEvent(event)) {
    return <EventDetail eventSummary={{ id: event.id }} onBack={onBack} onRefresh={onRefresh} />
  }
  return <ProviderEventDetail event={event} onBack={onBack} onRefresh={onRefresh} />
}

// ─── Root: EventCatalog ──────────────────────────────────────────────────────
//
// `filters` shape matches nav-config.js's eventCatalog contract:
//   { venue, origin, provider, status, search, event, temporal, date_from,
//     date_to, sort }
// ALL of these are URL-persisted (Loop 2.1 correction — provider/status/sort
// used to be local component state and were lost on refresh; they are now
// exactly as durable as venue/origin/search always were).

// Params that scope the facets query — a facets re-fetch is only needed when
// one of THESE changes, not on every page/sort/provider/status change (which
// would otherwise re-run the ~7-probe provider skip-scan on every click).
const FACET_SCOPE_KEYS = ['origin', 'venue', 'search', 'temporal', 'date_from', 'date_to']

export default function EventCatalog({ filters, onFiltersChange, venueLabel }) {
  const [page, setPage]         = useState(0)
  const [events, setEvents]     = useState([])
  const [total, setTotal]       = useState(null)
  const [loading, setLoading]   = useState(true)
  const [error, setError]       = useState(null)
  const [providerFacets, setProviderFacets] = useState([])
  const [statusFacets, setStatusFacets]     = useState([])
  const [facetsLoading, setFacetsLoading]   = useState(true)
  const [creating, setCreating] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [rowBusyId, setRowBusyId] = useState(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkError, setBulkError] = useState(null)

  const selectedId = filters.event
  const provider   = filters.provider ?? null
  const status     = filters.status ?? null
  const visibility = filters.visibility ?? 'all'
  const sort       = filters.sort ?? 'date_asc'

  // Reset to page 0 whenever a filter that changes the result set changes.
  useEffect(() => { setPage(0) }, [filters.origin, filters.search, filters.venue, filters.temporal, filters.date_from, filters.date_to, provider, status, visibility, sort])

  // Selection is page-scoped only (§7 — no cross-page selection) — clear it
  // whenever the loaded page changes, so a stale selection from a previous
  // page/filter/refresh can never be silently acted on again.
  useEffect(() => { setSelectedIds(new Set()) }, [events])

  const load = useCallback(() => {
    setLoading(true); setError(null)
    const params = new URLSearchParams()
    if (filters.origin && filters.origin !== 'all') params.set('origin', filters.origin)
    // The backend rejects provider+origin=manual as an invalid combination
    // (a specific provider can never match manually-authored rows). A stale
    // URL (manual edit, old bookmark, or a race between changing origin and
    // clearing provider) must not surface that as a hard error — silently
    // drop the now-irrelevant provider filter instead, matching what the
    // toolbar's disabled provider <select> already implies visually.
    if (provider && filters.origin !== 'manual') params.set('provider', provider)
    if (status) params.set('status', status)
    if (visibility !== 'all') params.set('visibility', visibility)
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
  }, [filters.origin, filters.search, filters.venue, filters.temporal, filters.date_from, filters.date_to, provider, status, visibility, sort, page, refreshKey])

  useEffect(() => { load() }, [load])

  // Facets: fetched from the dedicated backend endpoint (complete, exact —
  // never derived from loaded rows), and only re-fetched when the
  // facet-relevant scope changes (see FACET_SCOPE_KEYS) — NOT on every page/
  // sort/provider/status click, since the provider facet is an O(distinct
  // count) skip-scan that's cheap once but wasteful to repeat per keystroke.
  const facetScopeKey = FACET_SCOPE_KEYS.map(k => filters[k] ?? '').join('\u0000')
  const loadFacets = useCallback(() => {
    setFacetsLoading(true)
    const params = new URLSearchParams()
    if (filters.origin && filters.origin !== 'all') params.set('origin', filters.origin)
    if (filters.search) params.set('search', filters.search)
    if (filters.venue) params.set('venue_id', filters.venue)
    if (filters.temporal) params.set('temporal', filters.temporal)
    if (filters.date_from) params.set('date_from', filters.date_from)
    if (filters.date_to) params.set('date_to', filters.date_to)

    adminFetch(`/events/facets?${params.toString()}`)
      .then(r => {
        if (!r.ok) return
        setProviderFacets(r.facets?.providers ?? [])
        setStatusFacets(r.facets?.statuses ?? [])
      })
      .catch(() => { /* facets are an enhancement, not critical — fail silently */ })
      .finally(() => setFacetsLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [facetScopeKey, refreshKey])

  useEffect(() => { loadFacets() }, [loadFacets])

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

  // ─── Row-level hide/unhide (§6) ────────────────────────────────────────
  // Reuses the same POST /:id/hide|unhide endpoints Loop 1 already exposed
  // for the detail panel — moved into the row-actions menu, no new route.
  async function hideOne(id) {
    setRowBusyId(id)
    const r = await adminFetch(`/${id}/hide`, { method: 'POST' })
    setRowBusyId(null)
    if (r.ok) refresh()
  }

  async function unhideOne(id) {
    setRowBusyId(id)
    const r = await adminFetch(`/${id}/unhide`, { method: 'POST' })
    setRowBusyId(null)
    if (r.ok) refresh()
  }

  // ─── Bulk hide/unhide (§7/§8) ───────────────────────────────────────────
  // Reuses the individual per-event endpoints rather than adding a bulk
  // backend route — the selection is bounded to a single loaded page
  // (PAGE_SIZE = 25 max), so 25 sequential requests is not a meaningful UX
  // or correctness problem. Sequential (not concurrent) so a clear count of
  // failures can be collected without racing writes to the same table.
  // Refreshes the list exactly once, after all requests settle.
  async function bulkAction(action) {
    const ids = [...selectedIds]
    if (ids.length === 0) return
    setBulkBusy(true); setBulkError(null)
    const failures = []
    for (const id of ids) {
      const r = await adminFetch(`/${id}/${action}`, { method: 'POST' })
      if (!r.ok) failures.push(id)
    }
    setBulkBusy(false)
    setSelectedIds(new Set())
    if (failures.length > 0) {
      setBulkError(`${failures.length} de ${ids.length} eventos no se pudieron ${action === 'hide' ? 'ocultar' : 'volver a mostrar'}.`)
    }
    refresh()
  }

  function toggleCheck(id) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id); else next.add(id)
      return next
    })
  }

  function toggleSelectAllOnPage() {
    setSelectedIds(prev => {
      const allSelected = events.length > 0 && events.every(e => prev.has(e.id))
      return allSelected ? new Set() : new Set(events.map(e => e.id))
    })
  }

  const allOnPageSelected = events.length > 0 && events.every(e => selectedIds.has(e.id))
  const someOnPageSelected = events.some(e => selectedIds.has(e.id))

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
        filters={{ ...filters, provider, status, visibility, sort }}
        onChange={patch => updateFilters(patch)}
        providerFacets={providerFacets}
        statusFacets={statusFacets}
        facetsLoading={facetsLoading}
        venueLabel={venueLabel}
        onClearVenue={() => updateFilters({ venue: null })}
      />
      <ActiveFilterChips filters={{ ...filters, provider, status, visibility }} venueLabel={venueLabel} />

      {selectedIds.size > 0 && (
        <BulkActionBar
          count={selectedIds.size}
          busy={bulkBusy}
          onHideSelected={() => bulkAction('hide')}
          onUnhideSelected={() => bulkAction('unhide')}
          onClear={() => setSelectedIds(new Set())}
        />
      )}
      {bulkError && (
        <p className="px-4 py-1.5 bg-red-50 border-b border-red-100 text-[11px] text-red-600 flex-shrink-0">{bulkError}</p>
      )}

      <div className="flex-1 overflow-y-auto">
        {loading && <p className="text-xs text-gray-400 p-4">Cargando eventos…</p>}
        {!loading && error && (
          <p className="text-xs text-red-500 p-4">
            {/no session/i.test(error)
              ? 'Sesión expirada — volvé a iniciar sesión.'
              : `Error al cargar eventos: ${error}`}
          </p>
        )}
        {!loading && !error && events.length === 0 && (
          <p className="text-xs text-gray-400 p-4">
            {(() => {
              const activeFilters = []
              if (provider) activeFilters.push(`proveedor "${providerLabel(provider)}"`)
              if (status)   activeFilters.push(`estado "${statusLabel(status)}"`)
              if (visibility !== 'all') activeFilters.push(`visibilidad "${VISIBILITY_OPTIONS.find(o => o.value === visibility)?.label}"`)
              if (filters.search) activeFilters.push(`título "${filters.search}"`)
              if (filters.venue)  activeFilters.push('el venue seleccionado')
              if (filters.date_from || filters.date_to) activeFilters.push('el rango de fechas')
              if (filters.origin !== 'all' && activeFilters.length === 0) {
                activeFilters.push(filters.origin === 'manual' ? 'origen manual' : 'origen proveedor')
              }
              if (activeFilters.length === 0) return 'No hay eventos.'
              if (activeFilters.length === 1) return `Ningún evento coincide con ${activeFilters[0]}.`
              return `Ningún evento coincide con los filtros combinados (${activeFilters.join(', ')}).`
            })()}
          </p>
        )}
        {!loading && !error && events.length > 0 && (
          <>
            {/* Desktop: dense data table. Hidden below md; §9 requires cards,
                not a horizontally-scrolling table, on mobile. */}
            <table className="hidden md:table w-full text-xs border-collapse">
              <thead className="sticky top-0 bg-white border-b border-gray-200 z-[1]">
                <tr>
                  <th className="px-2 py-2 text-left">
                    <RowSelectionCheckbox
                      checked={allOnPageSelected}
                      indeterminate={someOnPageSelected && !allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      label="Seleccionar todos en esta página"
                    />
                  </th>
                  <th className="px-2 py-2 text-left font-semibold text-gray-500">Evento</th>
                  {SORTABLE_COLUMNS.map(col => (
                    <SortableHeader key={col.key} label={col.label} sortKey={col.key} currentSort={sort} onSort={s => updateFilters({ sort: s })} />
                  ))}
                  <th className="px-2 py-2 text-right font-semibold text-gray-500">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {events.map(e => (
                  <EventTableRow
                    key={e.id}
                    event={e}
                    onSelect={selectEvent}
                    selected={e.id === selectedId}
                    isChecked={selectedIds.has(e.id)}
                    onToggleCheck={toggleCheck}
                    onHide={hideOne}
                    onUnhide={unhideOne}
                    busyId={rowBusyId}
                  />
                ))}
              </tbody>
            </table>

            {/* Mobile: compact cards, same data/query/mutation source. */}
            <div className="md:hidden">
              {events.map(e => (
                <EventCard
                  key={e.id}
                  event={e}
                  onSelect={selectEvent}
                  onHide={hideOne}
                  onUnhide={unhideOne}
                  busyId={rowBusyId}
                />
              ))}
            </div>
          </>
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
