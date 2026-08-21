import { useState, useEffect, useRef } from 'react'

// ---------------------------------------------------------------------------
// table-shell — tiny, genuinely-shared table primitives (Loop 1A nav-state
// loop, §F). Extracted from EventCatalog.jsx once a second real consumer
// (VenueCatalog.jsx) needed the exact same behavior — not built ahead of
// need.
//
// What lives here: layout/interaction chrome with zero entity knowledge —
// no column definitions, no API fetching, no entity-specific filters, no
// mutation logic. Each consumer still owns its own columns, its own fetch,
// its own filters, and its own row/card rendering.
//
// Deliberately NOT here (and not planned): a column-schema DSL, a generic
// "DataTable" component that takes rows+columns and renders itself, virtual
// scrolling, persisted column preferences. See the Loop 1A report's
// complexity-review section for the per-primitive "what current duplication
// justified this" accounting.
// ---------------------------------------------------------------------------

// SortableHeader — a <th> that cycles asc/desc on click and shows an arrow
// for the currently-active sort column. `currentSort` is the full sort
// string (e.g. "date_asc"); `sortKey` is this column's own key (e.g. "date").
export function SortableHeader({ label, sortKey, currentSort, onSort }) {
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

// RowSelectionCheckbox — identical markup/stopPropagation contract needed by
// both a per-row checkbox and a header "select all on this page" checkbox.
export function RowSelectionCheckbox({ checked, onChange, indeterminate, label }) {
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

// ActionsMenu — the compact "···" row-actions menu. Entity-agnostic: takes a
// plain list of { label, onClick } actions rather than hardcoding any
// specific entity's action set (Events' hide/unhide, Venues' edit/merge,
// etc. all differ) — each consumer builds its own action list.
export function ActionsMenu({ actions, busy, title = 'Acciones' }) {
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
        title={title}
      >
        ···
      </button>
      {open && (
        <div className="absolute right-0 z-10 mt-1 w-44 bg-white border border-gray-200 rounded shadow-lg text-xs py-1">
          {actions.map((a, i) => (
            <button
              key={i}
              onClick={() => { setOpen(false); a.onClick() }}
              className="w-full text-left px-3 py-1.5 hover:bg-gray-50"
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// SearchInput — a text input with a clear-X affordance, shown only when
// non-empty. Used by 2+ collection screens immediately (Events, Venues,
// Rules) — see nav-state loop §B, which requires at least two consumers
// before this is justified as a shared component.
export function SearchInput({ value, onChange, placeholder, className = '', testId }) {
  return (
    <div className={`relative ${className}`}>
      <input
        type="text"
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        data-testid={testId}
        className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 pr-6 focus:outline-none focus:border-blue-400"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Limpiar búsqueda"
          title="Limpiar búsqueda"
          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-300 hover:text-gray-600 text-xs leading-none px-0.5"
        >
          ✕
        </button>
      )}
    </div>
  )
}

// Collection empty/loading/error presentation — the same three-state
// pattern every collection screen already re-implements slightly
// differently. Renders nothing (returns null) when none of the three states
// apply, so callers wrap their real content: {CollectionStatus(...) ?? <realContent/>}.
export function collectionStatus({ loading, error, isEmpty, loadingLabel = 'Cargando…', emptyLabel = 'Sin resultados.' }) {
  if (loading) return <p className="text-xs text-gray-400 p-4">{loadingLabel}</p>
  if (error)   return <p className="text-xs text-red-500 p-4">Error: {error}</p>
  if (isEmpty) return <p className="text-xs text-gray-400 p-4">{emptyLabel}</p>
  return null
}

// ---------------------------------------------------------------------------
// UX loop 3 (chip filters) — CriteriaInput / FilterChips / FilterByValueAction
//
// Two real consumers from the start: EventCatalog.jsx and VenueCatalog.jsx
// both need "type → Enter → chip, chips OR within a dimension, × removes
// one" and "small icon that adds a filter criterion from a displayed value"
// — see the loop spec §4/§9's explicit "at least two real consumers"
// justification for a shared primitive here. Deliberately NOT a generic
// query-builder: no boolean nesting, no parentheses, no dimension registry —
// each caller still owns its own dimensions and how they map to filter state.
// ---------------------------------------------------------------------------

// CriteriaInput — text entry that does NOT filter on every keystroke. Enter
// commits the trimmed, non-empty, de-duplicated value via onCommit and clears
// the input; typing alone never calls onCommit. Distinct from SearchInput
// above (which applies immediately) — the two model different interactions
// and are not merged into one "sometimes-immediate" component.
export function CriteriaInput({ value, onChange, onCommit, placeholder, className = '', testId }) {
  return (
    <input
      type="text"
      value={value}
      onChange={e => onChange(e.target.value)}
      onKeyDown={e => {
        if (e.key !== 'Enter') return
        const trimmed = value.trim()
        if (!trimmed) return
        onCommit(trimmed)
        onChange('')
      }}
      placeholder={placeholder}
      data-testid={testId}
      className={`text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400 ${className}`}
    />
  )
}

// FilterChips — one dimension's active criteria, OR-joined visually when
// there are 2+. `values` is a plain array of { value, label } (label
// defaults to value). `onRemove(value)` removes exactly that one value.
export function FilterChips({ dimensionLabel, values, onRemove }) {
  if (!values || values.length === 0) return null
  return (
    <span className="inline-flex items-center gap-1 flex-wrap">
      {values.length > 1 && <span className="text-[10px] text-gray-400">{dimensionLabel}:</span>}
      {values.map(({ value, label }, i) => (
        <span key={value} className="inline-flex items-center gap-1">
          {i > 0 && <span className="text-[9px] text-gray-400 font-semibold">O</span>}
          <span className="inline-flex items-center gap-1 bg-blue-50 text-blue-700 border border-blue-100 rounded px-1.5 py-0.5 text-[10px]">
            {values.length === 1 && `${dimensionLabel}: `}{label ?? value}
            <button
              type="button"
              onClick={() => onRemove(value)}
              aria-label={`Quitar filtro ${dimensionLabel}: ${label ?? value}`}
              className="text-blue-400 hover:text-blue-700 leading-none"
            >
              ✕
            </button>
          </span>
        </span>
      ))}
    </span>
  )
}

// FilterByValueAction — the small "🔍 filter by this value" affordance used
// next to a displayed value in a table cell or a detail field-grid row. A
// button (not a link) so it never navigates; stopPropagation so it can sit
// inside a clickable table row without also triggering the row's own
// navigate-to-detail handler.
export function FilterByValueAction({ label, onClick }) {
  return (
    <button
      type="button"
      onClick={e => { e.stopPropagation(); onClick() }}
      aria-label={`Filtrar por ${label}`}
      title={`Filtrar por ${label}`}
      className="text-gray-300 hover:text-blue-600 leading-none px-0.5 shrink-0"
    >
      🔍
    </button>
  )
}

// CopyButton — small "copy to clipboard" affordance for URL/id fields shown
// in a detail panel. Two real consumers from the start: Event detail's
// image/ticket/source URLs and (where present) Venue detail's image_url.
export function CopyButton({ value, label = 'Copiar' }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          // Clipboard API can be unavailable (insecure context, permissions) —
          // failing silently is acceptable for a convenience action; the URL
          // itself remains visible/selectable as a fallback.
        }
      }}
      aria-label={`${label}: ${value}`}
      className="text-[10px] text-blue-500 hover:text-blue-700"
    >
      {copied ? '✓ Copiado' : label}
    </button>
  )
}
