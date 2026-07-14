import { useState, useEffect, useRef } from 'react'
import { stringSimilarity } from './conflict-meta.js'

// ---------------------------------------------------------------------------
// VenueMergeProposeForm
//
// Lets an operator propose a manual venue merge. One venue (`baseVenue`) is
// fixed (the one selected in the catalog); the operator searches for the
// partner, chooses which side is KEEP vs DROP, and submits. This creates a
// pending `manual` venue_merge_candidates row (POST /venue-candidates) that
// then rides the existing approve→merge→rollback flow in the Venue Candidates
// tab. Resolves the duplicate classes no generator can safely judge
// (city-string variants, name variants, bad geocodes).
//
// Props:
//   apiFetch   — async (path, options?) => parsed body ({ ok, ... }); throws on !ok
//   baseVenue  — { id, canonical_name, city, lat, lng, event_count }
//   prefillPartner — optional { id, canonical_name, city, lat, lng, event_count }
//                    (used when opened from the duplicates report with a pair)
//   onProposed(candidateId) — called after a successful proposal
//   onCancel()
// ---------------------------------------------------------------------------

function haversineKm(a, b) {
  if (!a || !b || a.lat == null || b.lat == null) return null
  const R = 6371
  const dLat = (b.lat - a.lat) * Math.PI / 180
  const dLng = (b.lng - a.lng) * Math.PI / 180
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * Math.PI / 180) * Math.cos(b.lat * Math.PI / 180) * Math.sin(dLng / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

function VenueSide({ label, venue, accent }) {
  return (
    <div className={`border-l-4 ${accent} pl-3 py-1 text-xs`}>
      <div className="font-semibold text-gray-500 uppercase tracking-wide text-[10px] mb-1">{label}</div>
      <div className="font-medium text-gray-900">{venue.canonical_name}</div>
      <div className="text-gray-500">
        city: <span className={venue.city ? 'text-gray-800' : 'text-orange-500 font-medium'}>{venue.city ?? 'NULL'}</span>
      </div>
      {venue.lat != null && (
        <div className="text-gray-400 font-mono text-[10px]">{venue.lat.toFixed(5)}, {venue.lng.toFixed(5)}</div>
      )}
      <div className="text-gray-500">{venue.event_count ?? 0} eventos</div>
    </div>
  )
}

export default function VenueMergeProposeForm({ apiFetch, baseVenue, prefillPartner = null, onProposed, onCancel }) {
  const [partner, setPartner]       = useState(prefillPartner)
  const [query, setQuery]           = useState('')
  const [results, setResults]       = useState([])
  const [searching, setSearching]   = useState(false)
  // baseIsKeep: is the fixed baseVenue the KEEP side? Default: the one WITH a
  // city (or more events) is keep — but Bucket B is exactly where this is
  // ambiguous, so it's freely swappable.
  const [baseIsKeep, setBaseIsKeep] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError]           = useState(null)
  const debounceRef = useRef(null)

  // Sensible default for keep/drop once a partner is chosen.
  useEffect(() => {
    if (!partner) return
    if (!baseVenue.city && partner.city) setBaseIsKeep(false)
    else if (baseVenue.city && !partner.city) setBaseIsKeep(true)
    else setBaseIsKeep((baseVenue.event_count ?? 0) >= (partner.event_count ?? 0))
  }, [partner, baseVenue])

  useEffect(() => {
    if (prefillPartner) return   // no search needed when opened with a pair
    if (debounceRef.current) clearTimeout(debounceRef.current)
    const q = query.trim()
    if (q.length < 2) { setResults([]); return }
    debounceRef.current = setTimeout(async () => {
      setSearching(true)
      try {
        const body = await apiFetch(`/venues/search?q=${encodeURIComponent(q)}&limit=20`)
        setResults((body.venues ?? []).filter(v => v.id !== baseVenue.id))
      } catch {
        setResults([])
      }
      setSearching(false)
    }, 300)
    return () => debounceRef.current && clearTimeout(debounceRef.current)
  }, [query, baseVenue.id, prefillPartner, apiFetch])

  const keep = baseIsKeep ? baseVenue : partner
  const drop = baseIsKeep ? partner : baseVenue

  const nameSim = partner ? stringSimilarity(baseVenue.canonical_name ?? '', partner.canonical_name ?? '') : null
  const dist    = partner ? haversineKm(baseVenue, partner) : null
  const citiesDiffer = partner && baseVenue.city && partner.city && baseVenue.city !== partner.city

  async function handleSubmit() {
    if (!partner || submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const body = await apiFetch('/venue-candidates', {
        method: 'POST',
        body: JSON.stringify({ venue_id_keep: keep.id, venue_id_drop: drop.id }),
      })
      onProposed(body.candidate_id)
    } catch (err) {
      if (err.code === 'duplicate_candidate') {
        setError('Ya existe un candidato de merge para este par (revisalo en la pestaña Venue Candidates).')
      } else if (err.code === 'venue_already_merged') {
        setError('Uno de los venues ya fue mergeado — no se puede proponer.')
      } else {
        setError(err.message ?? 'Error al proponer el merge')
      }
    }
    setSubmitting(false)
  }

  return (
    <div className="p-6 max-w-2xl" data-testid="venue-merge-propose">
      <div className="flex items-center justify-between mb-4">
        <h1 className="text-lg font-bold text-gray-900">Proponer merge</h1>
        <button onClick={onCancel} className="text-xs text-gray-400 hover:text-gray-600">Cancelar</button>
      </div>

      <p className="text-xs text-gray-500 mb-4">
        Elegí el venue duplicado y cuál queda como principal (KEEP). Se creará un candidato pendiente
        que podés confirmar en la pestaña Venue Candidates.
      </p>

      {/* Partner selection */}
      {!partner ? (
        <div className="mb-4">
          <label className="text-xs text-gray-500 block mb-1">Buscar venue duplicado</label>
          <input
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            autoFocus
            placeholder={`ej: ${baseVenue.canonical_name}`}
            className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
            data-testid="merge-partner-search"
          />
          {searching && <p className="text-xs text-gray-400 mt-1">Buscando…</p>}
          {!searching && query.trim().length >= 2 && results.length === 0 && (
            <p className="text-xs text-gray-400 mt-1">Sin resultados.</p>
          )}
          <div className="mt-2 space-y-1">
            {results.map(v => (
              <button
                key={v.id}
                onClick={() => setPartner(v)}
                className="w-full text-left rounded border border-gray-200 px-2 py-1.5 hover:border-blue-300"
              >
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-gray-900">{v.canonical_name}</span>
                  <span className="text-xs text-gray-400 ml-auto">{v.city ?? 'sin ciudad'}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      ) : (
        <>
          {/* KEEP / DROP preview */}
          <div className="grid grid-cols-2 gap-4 mb-3">
            <VenueSide label="KEEP (se conserva)" venue={keep} accent="border-green-400" />
            <VenueSide label="DROP (se absorbe)" venue={drop} accent="border-red-300" />
          </div>

          <div className="flex items-center gap-3 mb-3">
            <button
              onClick={() => setBaseIsKeep(v => !v)}
              className="text-xs px-2 py-1 border border-gray-300 rounded hover:border-gray-400"
            >
              ↔ Invertir keep/drop
            </button>
            {!prefillPartner && (
              <button
                onClick={() => { setPartner(null); setQuery('') }}
                className="text-xs text-gray-400 hover:text-gray-600"
              >
                Elegir otro venue
              </button>
            )}
          </div>

          {/* Signals */}
          <div className="mb-3 text-xs space-y-1">
            <p className="text-gray-500">
              Similitud de nombre: <span className={nameSim != null && nameSim < 0.6 ? 'text-orange-600 font-medium' : 'text-gray-800'}>
                {nameSim != null ? `${(nameSim * 100).toFixed(0)}%` : '—'}
              </span>
              {'  ·  '}
              Distancia: <span className={dist != null && dist > 1 ? 'text-orange-600 font-medium' : 'text-gray-800'}>
                {dist != null ? `${dist.toFixed(2)} km` : '— (sin coords)'}
              </span>
            </p>
            {nameSim != null && nameSim < 0.6 && (
              <p className="text-orange-600">⚠ Los nombres son bastante distintos — verificá que sean el mismo lugar.</p>
            )}
            {dist != null && dist > 1 && (
              <p className="text-orange-600">⚠ Los venues están a más de 1 km — podrían ser lugares distintos.</p>
            )}
            {citiesDiffer && (
              <p className="text-gray-500">Ciudades distintas: "{baseVenue.city}" vs "{partner.city}" — el merge usará la ciudad del KEEP.</p>
            )}
          </div>

          {error && (
            <div className="mb-3 px-2 py-1.5 bg-red-50 border border-red-200 rounded text-xs text-red-700">
              {error}
            </div>
          )}

          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="text-xs px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
            data-testid="merge-propose-submit"
          >
            {submitting ? 'Proponiendo…' : 'Proponer merge'}
          </button>
        </>
      )}
    </div>
  )
}
