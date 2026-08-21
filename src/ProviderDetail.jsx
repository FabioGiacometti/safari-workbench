import { useState, useEffect } from 'react'
import { adminFetch } from './EventCreateForm.jsx'
import { providerLabel } from './EventCatalog.jsx'

// ---------------------------------------------------------------------------
// ProviderDetail — Loop 2 (entity navigation): the SMALLEST useful Provider
// destination. Deliberately not the full Provider Workspace (see the Loop 2
// report's "deferred Provider functionality" section) — no source health, no
// ingestion controls, no venue coverage, no trends. Just:
//   provider identity + total/upcoming event counts (existing data, cheap:
//   two list() calls with limit=1, reading only the `total` count already
//   returned by every list request) + "Ver eventos" → Event Catalog filtered
//   by provider (reuses the existing filter, no provider-specific list).
//
// No new backend endpoint — both counts come from the same GET /events list
// route every other screen already uses, just with limit=1 (cheapest
// possible query that still returns an exact count).
// ---------------------------------------------------------------------------

export default function ProviderDetail({ providerKey, onBack, onViewEvents }) {
  const [totalCount, setTotalCount]     = useState(null)
  const [upcomingCount, setUpcomingCount] = useState(null)
  const [loading, setLoading]           = useState(true)
  const [error, setError]               = useState(null)

  useEffect(() => {
    if (!providerKey) return
    let cancelled = false
    setLoading(true); setError(null); setTotalCount(null); setUpcomingCount(null)

    Promise.all([
      adminFetch(`/events?provider=${encodeURIComponent(providerKey)}&temporal=all&limit=1`),
      adminFetch(`/events?provider=${encodeURIComponent(providerKey)}&temporal=upcoming&limit=1`),
    ])
      .then(([allRes, upcomingRes]) => {
        if (cancelled) return
        if (!allRes.ok) { setError(allRes.error ?? 'No se pudo cargar el proveedor'); return }
        setTotalCount(allRes.total ?? 0)
        setUpcomingCount(upcomingRes.ok ? (upcomingRes.total ?? 0) : null)
      })
      .catch(err => { if (!cancelled) setError(err.message) })
      .finally(() => { if (!cancelled) setLoading(false) })

    return () => { cancelled = true }
  }, [providerKey])

  if (!providerKey) return null

  return (
    <div className="p-4 text-xs max-w-lg">
      <button onClick={onBack} className="text-blue-500 hover:text-blue-700 mb-3 text-[11px]">← Volver</button>

      <div className="flex items-center gap-2 mb-4">
        <span className="px-2 py-0.5 rounded font-semibold text-[10px] bg-sky-100 text-sky-700">Proveedor</span>
        <h2 className="font-bold text-gray-900 text-base">{providerLabel(providerKey)}</h2>
      </div>

      {loading && <p className="text-gray-400">Cargando…</p>}
      {!loading && error && <p className="text-red-500">Error: {error}</p>}

      {!loading && !error && (
        <div className="grid grid-cols-2 gap-3 mb-5">
          <div className="border border-gray-200 rounded p-3">
            <div className="text-[10px] text-gray-400 uppercase tracking-wide mb-1">Eventos totales</div>
            <div className="text-xl font-bold text-gray-900">{totalCount}</div>
          </div>
          <div className="border border-gray-200 rounded p-3">
            <div className="text-[10px] text-gray-400 uppercase tracking-wide mb-1">Próximos</div>
            <div className="text-xl font-bold text-gray-900">{upcomingCount ?? '—'}</div>
          </div>
        </div>
      )}

      <button
        onClick={() => onViewEvents(providerKey)}
        className="px-3 py-1.5 bg-blue-600 text-white rounded text-xs hover:bg-blue-700"
      >
        Ver eventos de este proveedor →
      </button>

      <p className="text-[10px] text-gray-400 mt-4">
        Clave del proveedor: <span className="font-mono">{providerKey}</span>. Panel de proveedor completo
        (salud de la fuente, ingesta, tendencias) fuera del alcance de este loop.
      </p>
    </div>
  )
}
