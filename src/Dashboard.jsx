import { useState, useEffect } from 'react'

// ---------------------------------------------------------------------------
// Dashboard — minimal operational landing page.
//
// Uses only existing, already-returned counts from existing endpoints — no
// new backend contracts, no full-table scans performed solely to compute a
// tile number. Each card links to its operational section.
//
// Metrics shown (all backed by an exact/accurate count already returned by
// the endpoint):
//   - Open conflicts            → GET /conflicts            → rows.length (endpoint returns only active-status rows)
//   - Pending venue candidates  → GET /venue-candidates      → total (Postgres exact count, status=pending default)
//   - Venues missing geo data   → GET /venues?no_city=true   → total (Postgres exact count)
//
//   - Upcoming events (Loop 2)  → GET /events?temporal=upcoming&limit=1 → total
//     (Postgres exact count via the same `{ count: 'exact' }` + `.range()`
//     pattern venues.list already uses — cheap because it's a head-style
//     count, not a full-row fetch, and the underlying query is ordered/date-
//     filtered the same way the catalog itself queries.)
//
// Metrics deliberately OMITTED (documented, not fabricated):
//   - Open venue discrepancies: GET /discrepancies has no total/count field;
//     it returns up to 500 rows capped by MAX_LIMIT with no exact-count option.
//     Fetching all rows just to show a tile number would contradict the
//     explicit instruction not to fetch hundreds of records merely to compute
//     a count. Shown as a descriptive link-only card instead.
//   - Manual vs. provider event breakdown, events missing venue/image: would
//     require either a second filtered count query per metric (multiplying
//     Dashboard load latency for marginal value) or a dedicated aggregate
//     endpoint — out of scope for this loop. The catalog itself surfaces
//     these via its origin filter and per-row data-quality warnings.
//   - Recent editorial activity: no cross-entity audit-log read endpoint
//     exists (editorial_actions is only exposed scoped to a single event id
//     via GET /:id/audit). Omitted entirely — see Audit section deferral.
// ---------------------------------------------------------------------------

function Card({ label, value, description, onClick, testId, accent }) {
  return (
    <button
      onClick={onClick}
      data-testid={testId}
      className="text-left bg-white border border-gray-200 rounded-lg p-4 hover:border-gray-400 hover:shadow-sm transition-all"
    >
      <p className="text-xs text-gray-400 uppercase tracking-widest mb-2">{label}</p>
      {value != null ? (
        <p className={`text-3xl font-bold ${accent ?? 'text-gray-900'}`}>{value}</p>
      ) : (
        <p className="text-sm text-gray-500">{description}</p>
      )}
      {value != null && description && (
        <p className="text-xs text-gray-400 mt-1">{description}</p>
      )}
    </button>
  )
}

export default function Dashboard({ apiFetch, onNavigate }) {
  const [loading, setLoading] = useState(true)
  const [error, setError]     = useState(null)
  const [counts, setCounts]   = useState({
    openConflicts: null,
    pendingCandidates: null,
    venuesNoGeo: null,
    upcomingEvents: null,
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    Promise.all([
      apiFetch('conflicts'),
      apiFetch('venue-candidates?status=pending'),
      apiFetch('venues?no_city=true&limit=1'),
      apiFetch('events?temporal=upcoming&limit=1'),
    ]).then(([conflictsRes, candidatesRes, venuesRes, eventsRes]) => {
      if (cancelled) return
      setCounts({
        openConflicts:     conflictsRes.total ?? conflictsRes.rows?.length ?? null,
        pendingCandidates: candidatesRes.total ?? null,
        venuesNoGeo:       venuesRes.total ?? null,
        upcomingEvents:    eventsRes.total ?? null,
      })
      setLoading(false)
    }).catch(err => {
      if (cancelled) return
      setError(err.message)
      setLoading(false)
    })

    return () => { cancelled = true }
  }, [apiFetch])

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="max-w-4xl mx-auto">
        <h1 className="text-xl font-bold text-gray-900 mb-1">Inicio</h1>
        <p className="text-sm text-gray-500 mb-6">
          Panel operativo — accesos rápidos a las colas de trabajo activas.
        </p>

        {error && (
          <div className="mb-4 rounded border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-600">
            No se pudieron cargar algunas métricas: {error}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <Card
            label="Conflictos abiertos"
            value={loading ? '…' : counts.openConflicts}
            description="Cola de resolución de conflictos"
            accent="text-yellow-600"
            onClick={() => onNavigate('conflicts')}
            testId="dashboard-card-conflicts"
          />
          <Card
            label="Candidatos pendientes"
            value={loading ? '…' : counts.pendingCandidates}
            description="Fusiones de venues por revisar"
            accent="text-blue-600"
            onClick={() => onNavigate('venues')}
            testId="dashboard-card-candidates"
          />
          <Card
            label="Venues sin ciudad"
            value={loading ? '…' : counts.venuesNoGeo}
            description="Locales sin entidad geográfica"
            accent="text-orange-600"
            onClick={() => onNavigate('venues-catalog')}
            testId="dashboard-card-venues-no-geo"
          />
          <Card
            label="Discrepancias"
            description="Diferencias entre datos manuales y de proveedores →"
            onClick={() => onNavigate('discrepancies')}
            testId="dashboard-card-discrepancies"
          />
          <Card
            label="Eventos próximos"
            value={loading ? '…' : counts.upcomingEvents}
            description="Catálogo unificado — manuales y de proveedores"
            accent="text-purple-600"
            onClick={() => onNavigate('crear-evento')}
            testId="dashboard-card-events"
          />
          <Card
            label="Reglas canónicas"
            description="Historial y corrección de reglas de geolocalización →"
            onClick={() => onNavigate('reglas')}
            testId="dashboard-card-rules"
          />
        </div>
      </div>
    </div>
  )
}
