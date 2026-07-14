import { useState, useEffect, useCallback } from 'react'
import { authClient } from './LoginForm.jsx'
import { stringSimilarity } from './conflict-meta.js'

const PAGE_SIZE = 50

const STATUS_BADGE = {
  pending:     'bg-yellow-100 text-yellow-700',
  approved:    'bg-blue-100 text-blue-700',
  rejected:    'bg-gray-100 text-gray-500',
  merged:      'bg-green-100 text-green-700',
  rolled_back: 'bg-orange-100 text-orange-700',
}

// Sanitized error codes from merge/rollback → operator-readable text.
// Falls back to the raw code for anything not mapped here.
const MERGE_ERROR_LABEL = {
  keep_venue_already_merged: 'El venue KEEP ya fue mergeado en otro venue — este candidato ya no es válido.',
  drop_venue_already_merged: 'El venue DROP ya fue mergeado en otro venue — este candidato ya no es válido.',
  keep_venue_not_found:      'El venue KEEP ya no existe.',
  drop_venue_not_found:      'El venue DROP ya no existe.',
  same_venue:                'KEEP y DROP son el mismo venue.',
  candidate_not_found:       'El candidato ya no existe.',
  invalid_status:            'El candidato cambió de estado — recargá la lista.',
}
function mergeErrorText(code) {
  return MERGE_ERROR_LABEL[code] ?? code
}

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function getToken() {
  const { data: { session } } = await authClient.auth.getSession()
  return session?.access_token ?? null
}

async function apiFetch(path, opts = {}) {
  const token = await getToken()
  const res = await fetch(`/api/admin/${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: token ? `Bearer ${token}` : '',
      ...(opts.headers ?? {}),
    },
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const msg = body?.error ?? `HTTP ${res.status}`
    throw Object.assign(new Error(msg), { status: res.status, body })
  }
  return body
}

async function fetchCandidates({ status, page }) {
  const qs = new URLSearchParams({ status, page: String(page) })
  return apiFetch(`venue-candidates?${qs}`)
}

async function fetchCandidateRow(id) {
  // Re-fetch a single row by listing with all statuses and filtering client-side.
  // (No GET /venue-candidates/:id route — full re-fetch is acceptably cheap.)
  const { rows } = await apiFetch(`venue-candidates?status=all&page=1`)
  return rows?.find(r => r.id === id) ?? null
}

// Fetch every page of a status (bounded) — batch mode needs the full set both
// to operate beyond the visible page and to detect venues that appear in more
// than one pending pair (those pairs are mutually exclusive: merging one
// invalidates the other, so they're excluded from batch).
async function fetchAllCandidates(status, maxPages = 10) {
  const first = await fetchCandidates({ status, page: 1 })
  const all = [...(first.rows ?? [])]
  const pages = Math.min(first.pages ?? 1, maxPages)
  for (let p = 2; p <= pages; p++) {
    const next = await fetchCandidates({ status, page: p })
    all.push(...(next.rows ?? []))
  }
  return all
}

// ---------------------------------------------------------------------------
// Batch-merge eligibility — computed entirely from list data (keep/drop are
// embedded in the response). Analysis of the live backlog (2026-07-11, 145
// pending rows) showed every pair is identical-name + identical-coords with
// drop.city=NULL — but 4 rows shared a drop venue across two keeps with
// conflicting cities, which is why noOverlap is a hard exclusion rather than
// a soft warning.
// ---------------------------------------------------------------------------

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371
  const dLat = (lat2 - lat1) * Math.PI / 180
  const dLng = (lng2 - lng1) * Math.PI / 180
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(a))
}

function computeMergeEligibility(row, venueOverlapIds) {
  const k = row.keep, d = row.drop
  const hasCoords = k?.lat != null && k?.lng != null && d?.lat != null && d?.lng != null
  const signals = {
    bothPresent:    !!(k && d),
    nameMatch:      !!(k && d) && stringSimilarity(k.canonical_name ?? '', d.canonical_name ?? '') >= 0.95,
    sameLocation:   !hasCoords || haversineKm(k.lat, k.lng, d.lat, d.lng) < 0.5,
    cityCompatible: d?.city == null || d.city === k?.city,
    noOverlap:      !venueOverlapIds.has(k?.id) && !venueOverlapIds.has(d?.id),
  }
  return { eligible: Object.values(signals).every(Boolean), signals }
}

function buildOverlapIds(rows) {
  const seen = new Map()
  for (const r of rows) {
    for (const v of [r.keep?.id, r.drop?.id]) {
      if (v) seen.set(v, (seen.get(v) ?? 0) + 1)
    }
  }
  return new Set([...seen.entries()].filter(([, n]) => n > 1).map(([v]) => v))
}

// ---------------------------------------------------------------------------
// CandidateRow
// ---------------------------------------------------------------------------

function CandidateRow({
  row, onApprove, onReject, onMerge, onRollback, opId, opStatus, opResult,
  batchMode, batchEligibility, batchChecked, onToggleBatch, batchRowStatus,
}) {
  const [expanded, setExpanded] = useState(false)
  const [showRollbackConfirm, setShowRollbackConfirm] = useState(false)
  const isWorking = opId === row.id

  const keep = row.keep
  const drop = row.drop
  const totalEvents = (keep?.event_count ?? 0) + (drop?.event_count ?? 0)
  const myResult = opId === row.id ? opResult : null

  const eligibility = batchEligibility ?? null
  const overlapExcluded = eligibility != null && !eligibility.signals.noOverlap

  return (
    <div className={`border-b border-gray-200 ${expanded ? 'bg-blue-50' : 'hover:bg-gray-50'}`}>
      {/* Summary row — div[role=button] rather than <button>: the batch-mode
          checkbox is a descendant, and interactive content inside a <button>
          is invalid HTML that several browsers render unclickable. */}
      <div
        role="button"
        tabIndex={0}
        className="w-full text-left px-4 py-3 flex items-center gap-3 cursor-pointer"
        onClick={() => setExpanded(v => !v)}
        onKeyDown={e => { if (e.key === 'Enter') setExpanded(v => !v) }}
      >
        {batchMode && (
          overlapExcluded ? (
            <span
              className="w-3 h-3 shrink-0 rounded-sm border border-red-300 bg-red-50"
              title="Mismo venue en múltiples candidatos — revisar individualmente"
            />
          ) : (
            <input
              type="checkbox"
              checked={batchChecked}
              onClick={e => e.stopPropagation()}
              onChange={e => onToggleBatch?.(row.id, e.target.checked)}
              title={eligibility?.eligible
                ? 'Verificado — mismo nombre y misma ubicación'
                : 'Sin verificación automática — revisá antes de confirmar'}
              className={`shrink-0 ${eligibility?.eligible ? '' : 'accent-amber-500'}`}
            />
          )
        )}
        <span className="text-gray-400 text-xs w-4">{expanded ? '▼' : '▶'}</span>
        <span className="font-medium text-gray-900 flex-1 truncate">
          {keep?.canonical_name ?? '(unknown)'}
        </span>
        {batchRowStatus === 'ok' && <span className="text-xs text-green-600 shrink-0">✓ mergeado</span>}
        {batchRowStatus === 'error' && <span className="text-xs text-red-600 shrink-0">✗ falló</span>}
        {batchRowStatus === 'pending' && <span className="text-xs text-gray-400 shrink-0">…</span>}
        <span className="text-xs text-gray-500 shrink-0">
          {keep?.city ?? <em className="text-orange-400">no city</em>}
        </span>
        <span className="text-xs text-gray-400 shrink-0">{totalEvents} events</span>
        <span className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${STATUS_BADGE[row.status] ?? 'bg-gray-100 text-gray-500'}`}>
          {row.status}
        </span>
      </div>

      {/* Expanded detail */}
      {expanded && (
        <div className="px-4 pb-4">
          <div className="grid grid-cols-2 gap-4 mb-4">
            <VenueCard label="KEEP" venue={keep} accent="border-green-400" />
            <VenueCard label="DROP (city=NULL)" venue={drop} accent="border-red-300" />
          </div>

          {/* Result banner */}
          {myResult && (
            <div className={`mb-3 text-xs px-3 py-2 rounded ${myResult.error ? 'bg-red-50 text-red-700' : 'bg-gray-900 text-green-400 font-mono'}`}>
              {myResult.error ? mergeErrorText(myResult.error) : JSON.stringify(myResult, null, 2)}
            </div>
          )}

          {/* Actions */}
          {row.status === 'pending' && (
            <div className="flex gap-2">
              <button
                onClick={() => onApprove(row.id)}
                disabled={isWorking}
                className="px-3 py-1.5 bg-blue-600 text-white text-xs rounded hover:bg-blue-700 disabled:opacity-50"
              >
                {isWorking && opStatus === 'working' ? 'Guardando…' : 'Aprobar'}
              </button>
              <RejectButton id={row.id} onReject={onReject} disabled={isWorking} />
            </div>
          )}

          {row.status === 'approved' && (
            <div className="flex gap-2 items-center">
              <button
                onClick={() => onMerge(row.id)}
                disabled={isWorking}
                className="px-3 py-1.5 bg-green-700 text-white text-xs rounded hover:bg-green-800 disabled:opacity-50"
              >
                {isWorking && opStatus === 'working' ? 'Mergeando…' : '⚡ Ejecutar merge'}
              </button>
              <button
                onClick={() => onApprove(row.id, 'restore_pending')}
                disabled={isWorking}
                className="px-2 py-1 text-xs text-gray-500 border border-gray-300 rounded hover:bg-gray-100 disabled:opacity-50 ml-auto"
              >
                Desaprobar
              </button>
            </div>
          )}

          {row.status === 'merged' && (
            <div className="flex gap-2 items-center">
              <div className="text-xs text-green-700">
                ✓ Mergeado
                {row.rule_was_created != null && (
                  <span className="ml-2 text-gray-400">
                    · rule {row.rule_was_created ? 'creada' : 'preexistente preservada'}
                    {row.created_rule_id ? ` (#${row.created_rule_id})` : ''}
                  </span>
                )}
              </div>
              {!showRollbackConfirm ? (
                <button
                  onClick={() => setShowRollbackConfirm(true)}
                  disabled={isWorking}
                  className="ml-auto px-3 py-1.5 bg-orange-100 text-orange-700 text-xs rounded hover:bg-orange-200 disabled:opacity-50"
                >
                  ↩ Rollback
                </button>
              ) : (
                <div className="ml-auto flex gap-2 items-center">
                  <span className="text-xs text-orange-600">¿Confirmar rollback?</span>
                  <button
                    onClick={() => { setShowRollbackConfirm(false); onRollback(row.id) }}
                    disabled={isWorking}
                    className="px-3 py-1.5 bg-orange-600 text-white text-xs rounded hover:bg-orange-700 disabled:opacity-50"
                  >
                    {isWorking && opStatus === 'working' ? 'Revirtiendo…' : 'Confirmar'}
                  </button>
                  <button
                    onClick={() => setShowRollbackConfirm(false)}
                    className="text-xs text-gray-400 hover:text-gray-600"
                  >
                    Cancelar
                  </button>
                </div>
              )}
            </div>
          )}

          {row.status === 'rejected' && (
            <div className="flex gap-2 items-center">
              <span className="text-xs text-gray-500">
                ✗ Rechazado{row.rejection_reason ? `: "${row.rejection_reason}"` : ''}
              </span>
              <button
                onClick={() => onApprove(row.id, 'restore_pending')}
                disabled={isWorking}
                className="ml-auto px-2 py-1 text-xs text-gray-500 border border-gray-300 rounded hover:bg-gray-100 disabled:opacity-50"
              >
                Restaurar
              </button>
            </div>
          )}

          {row.status === 'rolled_back' && (
            <div className="flex gap-2 items-center">
              <span className="text-xs text-orange-700">↩ Revertido</span>
              <button
                onClick={() => onApprove(row.id, 'restore_pending')}
                disabled={isWorking}
                className="ml-auto px-2 py-1 text-xs text-gray-500 border border-gray-300 rounded hover:bg-gray-100 disabled:opacity-50"
              >
                Restaurar
              </button>
            </div>
          )}

          {isWorking && opStatus === 'error' && myResult && (
            <div className="text-xs text-red-600 mt-1">Error: {mergeErrorText(myResult.error)}</div>
          )}
        </div>
      )}
    </div>
  )
}

function VenueCard({ label, venue, accent }) {
  if (!venue) return <div className={`border-l-4 ${accent} pl-3 text-xs text-gray-400`}>(missing)</div>
  return (
    <div className={`border-l-4 ${accent} pl-3 text-xs space-y-0.5`}>
      <div className="font-semibold text-gray-700 uppercase tracking-wide text-[10px] mb-1">{label}</div>
      <div className="font-medium text-gray-900">{venue.canonical_name}</div>
      <div className="text-gray-500">city: <span className={venue.city ? 'text-gray-800' : 'text-orange-500 font-medium'}>{venue.city ?? 'NULL'}</span></div>
      <div className="text-gray-400 font-mono text-[10px] truncate">{venue.fingerprint}</div>
      {venue.lat != null && (
        <div className="text-gray-400">{venue.lat.toFixed(5)}, {venue.lng.toFixed(5)}</div>
      )}
      <div className="text-gray-500">{venue.event_count} eventos</div>
    </div>
  )
}

function RejectButton({ id, onReject, disabled }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="px-3 py-1.5 border border-gray-300 text-gray-700 text-xs rounded hover:bg-gray-100 disabled:opacity-50"
      >
        Rechazar
      </button>
    )
  }

  return (
    <div className="flex gap-2 items-center">
      <input
        className="text-xs border border-gray-300 rounded px-2 py-1 w-48"
        placeholder="Motivo de rechazo"
        value={reason}
        onChange={e => setReason(e.target.value)}
        autoFocus
      />
      <button
        onClick={() => { if (reason.trim()) { onReject(id, reason); setOpen(false) } }}
        disabled={!reason.trim()}
        className="px-3 py-1.5 bg-red-100 text-red-700 text-xs rounded hover:bg-red-200 disabled:opacity-50"
      >
        Confirmar rechazo
      </button>
      <button onClick={() => setOpen(false)} className="text-xs text-gray-400 hover:text-gray-600">
        Cancelar
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// VenueCandidates — main component
// ---------------------------------------------------------------------------

export default function VenueCandidates() {
  const [filter, setFilter]       = useState('pending')
  const [search, setSearch]       = useState('')
  const [rows, setRows]           = useState([])
  const [total, setTotal]         = useState(0)
  const [page, setPage]           = useState(1)
  const [pages, setPages]         = useState(1)
  const [loading, setLoading]     = useState(true)
  const [error, setError]         = useState(null)
  const [opId, setOpId]           = useState(null)
  const [opStatus, setOpStatus]   = useState(null)
  const [opResult, setOpResult]   = useState(null)

  // Batch merge mode
  const [batchMode, setBatchMode]               = useState(false)
  const [batchRows, setBatchRows]               = useState([])        // ALL rows of the status, across pages
  const [batchEligibility, setBatchEligibility] = useState(new Map()) // id -> {eligible, signals}
  const [batchSelectedIds, setBatchSelectedIds] = useState(new Set())
  const [batchRowStatus, setBatchRowStatus]     = useState(new Map()) // id -> 'pending'|'ok'|'error'
  const [batchRunning, setBatchRunning]         = useState(false)
  const [batchLoading, setBatchLoading]         = useState(false)
  const [batchSummary, setBatchSummary]         = useState(null)

  // When a search is active, we fetch every page of the current status so the
  // filter spans the whole set (not just the visible page) — cleanup of a
  // venue cluster spread across pages needs this. Kept in a separate state so
  // normal pagination is untouched when the search box is empty.
  const [allRows, setAllRows]       = useState([])
  const [allLoading, setAllLoading] = useState(false)
  const searchActive = search.trim().length > 0

  const load = useCallback(async (f, p) => {
    setLoading(true)
    setError(null)
    try {
      const result = await fetchCandidates({ status: f, page: p })
      setRows(result.rows ?? [])
      setTotal(result.total ?? 0)
      setPages(result.pages ?? 1)
    } catch (err) {
      setError(err.message)
    }
    setLoading(false)
  }, [])

  useEffect(() => { load(filter, page) }, [load, filter, page])

  // Fetch all pages once a search is active (and we're not in batch mode,
  // which already loads everything). Re-runs when the status filter changes.
  useEffect(() => {
    if (!searchActive || batchMode) { setAllRows([]); return }
    let cancelled = false
    setAllLoading(true)
    fetchAllCandidates(filter)
      .then(all => { if (!cancelled) setAllRows(all) })
      .catch(() => { if (!cancelled) setAllRows([]) })
      .finally(() => { if (!cancelled) setAllLoading(false) })
    return () => { cancelled = true }
  }, [searchActive, filter, batchMode])

  // Client-side text filter over the loaded rows (matches keep OR drop name).
  // Applied on top of the server status filter — useful for isolating one
  // venue's cluster (e.g. all "CC Bula" merges) when cleaning up bad merges.
  // When searching, filters across ALL pages (allRows); otherwise the page.
  const displayRows = (() => {
    const q = search.trim().toLowerCase()
    if (!q) return batchMode && !batchLoading ? batchRows : rows
    const base = batchMode && !batchLoading ? batchRows : allRows
    return base.filter(r =>
      (r.keep?.canonical_name ?? '').toLowerCase().includes(q) ||
      (r.drop?.canonical_name ?? '').toLowerCase().includes(q)
    )
  })()

  const handleFilterChange = (f) => {
    setFilter(f)
    setPage(1)
    // Batch state is scoped to one status — leaving it active across a filter
    // change would act on stale rows.
    setBatchMode(false)
    setBatchSelectedIds(new Set())
    setBatchSummary(null)
  }

  const toggleBatchMode = useCallback(async () => {
    if (batchMode) {
      setBatchMode(false)
      setBatchSelectedIds(new Set())
      setBatchSummary(null)
      setBatchRowStatus(new Map())
      return
    }
    setBatchMode(true)
    setBatchLoading(true)
    setBatchSummary(null)
    setBatchRowStatus(new Map())
    try {
      const all = await fetchAllCandidates(filter)
      const overlapIds = buildOverlapIds(all)
      const map = new Map(all.map(r => [r.id, computeMergeEligibility(r, overlapIds)]))
      setBatchRows(all)
      setBatchEligibility(map)
      setBatchSelectedIds(new Set(all.filter(r => map.get(r.id)?.eligible).map(r => r.id)))
    } catch (err) {
      setError(err.message)
      setBatchMode(false)
    }
    setBatchLoading(false)
  }, [batchMode, filter])

  const toggleBatchSelection = useCallback((id, checked) => {
    setBatchSelectedIds(prev => {
      const next = new Set(prev)
      if (checked) next.add(id); else next.delete(id)
      return next
    })
  }, [])

  // Overlap-excluded rows are never selectable; everything else is.
  const batchSelectableIds = batchRows
    .filter(r => batchEligibility.get(r.id)?.signals?.noOverlap !== false)
    .map(r => r.id)
  const allBatchSelected = batchSelectableIds.length > 0 &&
    batchSelectableIds.every(id => batchSelectedIds.has(id))
  const unverifiedSelectedCount = [...batchSelectedIds]
    .filter(id => !(batchEligibility.get(id)?.eligible)).length
  const overlapExcludedCount = batchRows.length - batchSelectableIds.length

  const toggleSelectAll = useCallback((checked) => {
    setBatchSelectedIds(checked ? new Set(batchSelectableIds) : new Set())
  }, [batchSelectableIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  // Bounded loop over the existing single-row endpoints: pending rows get
  // approve→merge (the review RPC forbids pending→merged directly), approved
  // rows just merge. Chunks of 2 — each merge redirects events and writes
  // log/audit rows, so concurrency stays low.
  const handleBatchConfirm = useCallback(async () => {
    const ids = [...batchSelectedIds]
    if (ids.length === 0) return
    setBatchRunning(true)
    setBatchSummary(null)
    const statusMap = new Map(ids.map(id => [id, 'pending']))
    setBatchRowStatus(new Map(statusMap))

    const rowById = new Map(batchRows.map(r => [r.id, r]))
    const CHUNK = 2
    const failures = []
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK)
      await Promise.all(chunk.map(async id => {
        const row = rowById.get(id)
        try {
          if (!row) throw new Error('candidato no encontrado')
          if (row.status === 'pending') {
            await apiFetch(`venue-candidates/${id}/approve`, { method: 'POST' })
          }
          await apiFetch(`venue-candidates/${id}/merge`, { method: 'POST' })
          statusMap.set(id, 'ok')
        } catch (err) {
          statusMap.set(id, 'error')
          failures.push({ id, name: row?.keep?.canonical_name ?? id, message: err.message })
        }
        setBatchRowStatus(new Map(statusMap))
      }))
    }

    const okCount = [...statusMap.values()].filter(s => s === 'ok').length
    setBatchSummary({ ok: okCount, total: ids.length, failures })
    // Only failures stay selected, ready for retry after review.
    setBatchSelectedIds(prev => {
      const next = new Set(prev)
      for (const [id, s] of statusMap) if (s === 'ok') next.delete(id)
      return next
    })
    setBatchRunning(false)
    load(filter, page)
  }, [batchSelectedIds, batchRows, filter, page, load])

  // Shared: after any state-changing operation, re-fetch the row from server
  const refreshRow = useCallback(async (id) => {
    try {
      // Re-fetch current page to get the updated row in context
      const result = await fetchCandidates({ status: filter, page })
      setRows(result.rows ?? [])
      setTotal(result.total ?? 0)
      setPages(result.pages ?? 1)
    } catch (_) {
      // Silent — stale row is acceptable if refresh fails; user can reload
    }
  }, [filter, page])

  const handleApprove = useCallback(async (id, action = 'approve') => {
    setOpId(id); setOpStatus('working'); setOpResult(null)
    try {
      const endpoint = action === 'restore_pending' ? 'restore-pending' : 'approve'
      await apiFetch(`venue-candidates/${id}/${endpoint}`, { method: 'POST' })
      setOpStatus('done')
      await refreshRow(id)
    } catch (err) {
      setOpStatus('error')
      setOpResult({ error: err.message })
    }
    setOpId(null)
  }, [refreshRow])

  const handleReject = useCallback(async (id, reason) => {
    setOpId(id); setOpStatus('working'); setOpResult(null)
    try {
      await apiFetch(`venue-candidates/${id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      })
      setOpStatus('done')
      await refreshRow(id)
    } catch (err) {
      setOpStatus('error')
      setOpResult({ error: err.message })
    }
    setOpId(null)
  }, [refreshRow])

  const handleMerge = useCallback(async (id) => {
    setOpId(id); setOpStatus('working'); setOpResult(null)
    try {
      const result = await apiFetch(`venue-candidates/${id}/merge`, { method: 'POST' })
      setOpStatus('done')
      setOpResult(result.result?.merge ?? result)
      await refreshRow(id)
    } catch (err) {
      setOpStatus('error')
      setOpResult({ error: err.message })
    }
    // Keep opId briefly so result banner stays visible
    setTimeout(() => setOpId(null), 5000)
  }, [refreshRow])

  const handleRollback = useCallback(async (id) => {
    setOpId(id); setOpStatus('working'); setOpResult(null)
    try {
      const result = await apiFetch(`venue-candidates/${id}/rollback`, { method: 'POST' })
      setOpStatus('done')
      setOpResult(result.result?.rollback ?? result)
      await refreshRow(id)
    } catch (err) {
      setOpStatus('error')
      setOpResult({ error: err.message })
    }
    setTimeout(() => setOpId(null), 5000)
  }, [refreshRow])

  return (
    <div className="h-full flex flex-col">
      {/* Header */}
      <div className="px-4 py-3 border-b border-gray-200 bg-white flex items-center gap-4 flex-shrink-0">
        <div>
          <div className="font-semibold text-gray-900 text-sm">Venue Merge Candidates</div>
          <div className="text-xs text-gray-400 mt-0.5">
            Venues con mismo nombre y coords idénticas — uno tiene city=NULL
          </div>
        </div>
        <input
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Filtrar por nombre de venue…"
          className="ml-6 flex-1 max-w-md text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
          data-testid="candidate-search"
        />
        <div className="ml-auto flex items-center gap-2">
          {['pending', 'approved', 'rejected', 'merged', 'rolled_back', 'all'].map(s => (
            <button
              key={s}
              onClick={() => handleFilterChange(s)}
              className={[
                'px-3 py-1 text-xs rounded-full border',
                filter === s
                  ? 'bg-gray-900 text-white border-gray-900'
                  : 'border-gray-300 text-gray-600 hover:border-gray-400',
              ].join(' ')}
            >
              {s}
            </button>
          ))}
          {(filter === 'pending' || filter === 'approved') && (
            <button
              onClick={toggleBatchMode}
              className={[
                'px-3 py-1 text-xs rounded-full border',
                batchMode
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'text-blue-600 border-blue-300 hover:border-blue-400',
              ].join(' ')}
            >
              {batchMode ? 'Salir del modo lote' : 'Modo lote'}
            </button>
          )}
        </div>
      </div>

      {/* Batch confirm bar */}
      {batchMode && (
        <div className="px-4 py-2 border-b border-gray-200 bg-blue-50 flex-shrink-0">
          {batchLoading ? (
            <p className="text-xs text-blue-700">Cargando todos los candidatos…</p>
          ) : (
            <>
              <label className="flex items-center gap-2 mb-1.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allBatchSelected}
                  onChange={e => toggleSelectAll(e.target.checked)}
                  disabled={batchRunning || batchSelectableIds.length === 0}
                  data-testid="batch-select-all"
                />
                <span className="text-xs text-blue-700 font-medium">
                  Seleccionar todo ({batchSelectableIds.length})
                </span>
                <span className="text-xs text-blue-700 ml-2">
                  {batchSelectedIds.size} seleccionado{batchSelectedIds.size === 1 ? '' : 's'}
                </span>
              </label>
              {overlapExcludedCount > 0 && (
                <p className="text-xs text-red-700 mb-1.5">
                  {overlapExcludedCount} candidato{overlapExcludedCount === 1 ? '' : 's'} excluido{overlapExcludedCount === 1 ? '' : 's'} del
                  lote: el mismo venue aparece en múltiples pares con ciudades distintas — revisar individualmente.
                </p>
              )}
              {unverifiedSelectedCount > 0 && (
                <p className="text-xs text-amber-700 mb-1.5">
                  {unverifiedSelectedCount} seleccionado{unverifiedSelectedCount === 1 ? '' : 's'} sin verificación
                  automática — revisá antes de confirmar.
                </p>
              )}
              {batchSummary && (
                <p className={`text-xs mb-1.5 ${batchSummary.failures.length > 0 ? 'text-orange-700' : 'text-green-700'}`}>
                  {batchSummary.ok} de {batchSummary.total} mergeados.
                  {batchSummary.failures.length > 0 && (
                    <span className="block mt-1 text-gray-500">
                      {batchSummary.failures.map(f => `"${f.name}": ${f.message}`).join(' · ')}
                    </span>
                  )}
                </p>
              )}
              <button
                onClick={handleBatchConfirm}
                disabled={batchSelectedIds.size === 0 || batchRunning}
                className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
              >
                {batchRunning ? 'Procesando lote…' : `Confirmar y mergear (${batchSelectedIds.size})`}
              </button>
            </>
          )}
        </div>
      )}

      {/* Stats bar */}
      <div className="px-4 py-2 bg-gray-50 border-b border-gray-200 text-xs text-gray-500 flex gap-4 flex-shrink-0">
        <span>
          {searchActive
            ? (allLoading
                ? 'Buscando en todas las páginas…'
                : `${displayRows.length} de ${total} candidatos (filtrado, todas las páginas)`)
            : `${total} candidatos`}
        </span>
        {batchMode && !batchLoading && (
          <span className="text-blue-600">modo lote: mostrando todas las páginas</span>
        )}
        <span className="ml-auto">
          {!searchActive && <>Página {page} de {pages || 1}</>}
          {!searchActive && pages > 1 && (
            <>
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
                className="ml-3 px-2 py-0.5 border border-gray-300 rounded text-xs disabled:opacity-40 hover:bg-gray-100"
              >
                ←
              </button>
              <button
                onClick={() => setPage(p => Math.min(pages, p + 1))}
                disabled={page >= pages}
                className="ml-1 px-2 py-0.5 border border-gray-300 rounded text-xs disabled:opacity-40 hover:bg-gray-100"
              >
                →
              </button>
            </>
          )}
        </span>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto bg-white">
        {loading && (
          <div className="px-4 py-6 text-xs text-gray-400 text-center">Cargando…</div>
        )}
        {!loading && error && (
          <div className="px-4 py-6 text-xs text-red-600 text-center">Error: {error}</div>
        )}
        {!loading && !error && displayRows.length === 0 && (
          <div className="px-4 py-6 text-xs text-gray-400 text-center">
            {search.trim()
              ? `Ningún candidato "${filter}" coincide con "${search.trim()}".`
              : `No hay candidatos con status "${filter}".`}
          </div>
        )}
        {!loading && !error && displayRows.map(row => (
          <CandidateRow
            key={row.id}
            row={row}
            onApprove={handleApprove}
            onReject={handleReject}
            onMerge={handleMerge}
            onRollback={handleRollback}
            opId={opId}
            opStatus={opStatus}
            opResult={opResult}
            batchMode={batchMode}
            batchEligibility={batchEligibility.get(row.id) ?? null}
            batchChecked={batchSelectedIds.has(row.id)}
            onToggleBatch={toggleBatchSelection}
            batchRowStatus={batchRowStatus.get(row.id) ?? null}
          />
        ))}
      </div>
    </div>
  )
}
