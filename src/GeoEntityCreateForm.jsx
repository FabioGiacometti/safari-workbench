import { useState } from 'react'

// ---------------------------------------------------------------------------
// GeoEntityCreateForm
//
// Creates a new geo_entities row (city/state/country) via POST /geo-entities.
// Used when an operator has searched GeoEntityCombobox and found nothing —
// closes the gap where UNMATCHED conflicts with 0 candidates (e.g. "villa
// dolores") had no path forward other than dismissing the conflict.
//
// Search-first: the operator looks the place up in OpenStreetMap (via the
// server-side /geo-lookup Nominatim proxy) and picks a validated result,
// which pre-fills every field — name, level, country, region, lat/lng.
// Manual entry exists only as an explicit fallback, since hand-typed geo
// data is where errors get introduced.
//
// Props:
//   apiFetch     — (path, method?, body?) => Promise, same helper App.jsx uses
//   initialValues — optional { display_name, level, country_code, region }
//                   used to pre-fill from GEO_ENTITY_DISCOVERY hints
//   onCreated(entity) — called with the created { id, display_name, ... } row
//   onCancel()
// ---------------------------------------------------------------------------

const LEVELS = [
  ['city',    'Ciudad'],
  ['state',   'Provincia / Estado'],
  ['country', 'País'],
]

const LEVEL_LABEL = Object.fromEntries(LEVELS)

function parseLatLng(text) {
  const m = text.trim().match(/^(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)$/)
  if (!m) return null
  const lat = parseFloat(m[1]), lng = parseFloat(m[2])
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

export default function GeoEntityCreateForm({ apiFetch, initialValues = {}, onCreated, onCancel }) {
  // Lookup (search-first) state
  const [lookupQuery, setLookupQuery]   = useState(initialValues.display_name ?? '')
  const [lookupResults, setLookupResults] = useState(null)  // null = not searched yet
  const [lookupStatus, setLookupStatus] = useState('idle')  // idle | loading | error
  const [pickedIdx, setPickedIdx]       = useState(null)
  const [manualMode, setManualMode]     = useState(false)

  // Entity fields — filled by picking a lookup result, or by hand in manual mode
  const [displayName, setDisplayName]   = useState(initialValues.display_name ?? '')
  const [level, setLevel]               = useState(initialValues.level ?? 'city')
  const [countryCode, setCountryCode]   = useState(initialValues.country_code ?? '')
  const [region, setRegion]             = useState(initialValues.region ?? '')
  const [lat, setLat]                   = useState('')
  const [lng, setLng]                   = useState('')
  const [errors, setErrors]             = useState({})
  const [submitting, setSubmitting]     = useState(false)
  const [submitError, setSubmitError]   = useState(null)

  const showFields = pickedIdx != null || manualMode

  async function handleLookup() {
    const q = lookupQuery.trim()
    if (q.length < 2 || lookupStatus === 'loading') return
    setLookupStatus('loading')
    setPickedIdx(null)
    try {
      const json = await apiFetch(`geo-lookup?q=${encodeURIComponent(q)}`)
      setLookupResults(json.results ?? [])
      setLookupStatus('idle')
    } catch {
      setLookupResults(null)
      setLookupStatus('error')
    }
  }

  function pickResult(r, idx) {
    setDisplayName(r.name)
    setLevel(r.level)
    setCountryCode(r.country_code ?? '')
    setRegion(r.region ?? '')
    setLat(r.lat != null ? String(r.lat) : '')
    setLng(r.lng != null ? String(r.lng) : '')
    setPickedIdx(idx)
    setManualMode(false)
    setErrors({})
    setSubmitError(null)
  }

  function handleLatPaste(e) {
    const text = e.clipboardData.getData('text')
    const parsed = parseLatLng(text)
    if (!parsed) return
    e.preventDefault()
    setLat(String(parsed.lat))
    setLng(String(parsed.lng))
  }

  function validate() {
    const errs = {}
    if (!displayName.trim()) errs.display_name = 'El nombre es obligatorio'
    if (!LEVELS.some(([v]) => v === level)) errs.level = 'Tipo inválido'
    if (countryCode && !/^[a-zA-Z]{2}$/.test(countryCode.trim())) {
      errs.country_code = 'Código de país de 2 letras (ej: ar)'
    }
    const hasLat = lat.trim() !== ''
    const hasLng = lng.trim() !== ''
    if (hasLat !== hasLng) {
      errs.lat = errs.lat ?? 'lat y lng deben proporcionarse juntos, o ninguno'
      errs.lng = errs.lng ?? 'lat y lng deben proporcionarse juntos, o ninguno'
    }
    if (hasLat) {
      const n = Number(lat)
      if (isNaN(n) || n < -90 || n > 90) errs.lat = 'lat debe ser un número entre -90 y 90'
    }
    if (hasLng) {
      const n = Number(lng)
      if (isNaN(n) || n < -180 || n > 180) errs.lng = 'lng debe ser un número entre -180 y 180'
    }
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function handleSubmit() {
    if (submitting) return
    if (!validate()) return

    setSubmitting(true)
    setSubmitError(null)
    try {
      const fields = { display_name: displayName.trim(), level }
      if (countryCode.trim()) fields.country_code = countryCode.trim().toLowerCase()
      if (region.trim())      fields.region = region.trim()
      if (lat.trim() && lng.trim()) {
        fields.lat = Number(lat)
        fields.lng = Number(lng)
      }

      const result = await apiFetch('geo-entities', 'POST', { fields })
      onCreated(result.entity)
    } catch (err) {
      if (err.code === 'duplicate_geo_entity') {
        setSubmitError('Ya existe una entidad activa con el mismo nombre, tipo y país.')
      } else {
        setSubmitError(err.message ?? 'Error al crear la entidad geográfica')
      }
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="rounded border border-gray-200 bg-white p-3" data-testid="geo-entity-create-form">
      <p className="text-xs font-semibold text-gray-700 mb-2">Crear nueva entidad geográfica</p>

      {/* Step 1: look the place up in OpenStreetMap */}
      <div className="mb-2">
        <label className="text-xs text-gray-500 block mb-0.5">Buscar lugar en OpenStreetMap</label>
        <div className="flex gap-2">
          <input
            type="text"
            value={lookupQuery}
            onChange={e => setLookupQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleLookup() } }}
            disabled={submitting}
            placeholder="ej: villa dolores"
            className="flex-1 text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
            data-testid="geo-lookup-input"
          />
          <button
            onClick={handleLookup}
            disabled={submitting || lookupStatus === 'loading' || lookupQuery.trim().length < 2}
            className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
            data-testid="geo-lookup-search"
          >
            {lookupStatus === 'loading' ? 'Buscando…' : 'Buscar'}
          </button>
        </div>
      </div>

      {lookupStatus === 'error' && (
        <p className="text-xs text-red-500 mb-2">
          No se pudo consultar OpenStreetMap. Reintentá, o cargá los datos manualmente.
        </p>
      )}

      {lookupResults != null && lookupResults.length === 0 && lookupStatus === 'idle' && (
        <p className="text-xs text-gray-400 mb-2">
          OpenStreetMap no encontró ese lugar. Revisá la ortografía o cargalo manualmente.
        </p>
      )}

      {/* Step 2: pick the right match */}
      {lookupResults != null && lookupResults.length > 0 && (
        <div className="mb-2 space-y-1" data-testid="geo-lookup-results">
          {lookupResults.map((r, idx) => (
            <button
              key={idx}
              onClick={() => pickResult(r, idx)}
              disabled={submitting}
              className={[
                'w-full text-left rounded border px-2 py-1.5 transition-colors',
                pickedIdx === idx
                  ? 'border-blue-500 bg-blue-50'
                  : 'border-gray-200 hover:border-blue-300',
              ].join(' ')}
            >
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-gray-900">{r.name}</span>
                <span className="text-xs text-gray-400">{LEVEL_LABEL[r.level] ?? r.level}</span>
                {r.country_code && (
                  <span className="text-xs text-gray-400 uppercase ml-auto font-mono">{r.country_code}</span>
                )}
              </div>
              <p className="text-xs text-gray-500 break-words">{r.display_name}</p>
            </button>
          ))}
        </div>
      )}

      {/* Manual fallback entry point — hand-typed geo data is the error-prone
          path, so it stays behind an explicit opt-in */}
      {!showFields && (
        <button
          onClick={() => setManualMode(true)}
          disabled={submitting}
          className="text-xs text-gray-500 hover:text-gray-700 underline mb-2"
          data-testid="geo-manual-mode"
        >
          No está en la lista — cargar manualmente
        </button>
      )}

      {/* Step 3: review (pre-filled from the pick) and create */}
      {showFields && (
        <div className="mt-2 pt-2 border-t border-gray-100">
          {pickedIdx != null && (
            <p className="text-xs text-green-700 bg-green-50 border border-green-200 rounded px-2 py-1.5 mb-2">
              Datos cargados desde OpenStreetMap — revisá y confirmá.
            </p>
          )}

          <div className="mb-2">
            <label className="text-xs text-gray-500 block mb-0.5">Nombre *</label>
            <input
              type="text"
              value={displayName}
              onChange={e => setDisplayName(e.target.value)}
              disabled={submitting}
              className={`w-full text-xs border rounded px-2 py-1.5 focus:outline-none ${errors.display_name ? 'border-red-400 bg-red-50' : 'border-gray-300 focus:border-blue-400'}`}
            />
            {errors.display_name && <p className="text-xs text-red-500 mt-0.5">{errors.display_name}</p>}
          </div>

          <div className="mb-2">
            <label className="text-xs text-gray-500 block mb-0.5">Tipo *</label>
            <select
              value={level}
              onChange={e => setLevel(e.target.value)}
              disabled={submitting}
              className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
            >
              {LEVELS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>

          <div className="flex gap-2 mb-2">
            <div className="flex-1">
              <label className="text-xs text-gray-500 block mb-0.5">País (código, ej: ar)</label>
              <input
                type="text"
                value={countryCode}
                onChange={e => setCountryCode(e.target.value)}
                disabled={submitting}
                maxLength={2}
                className={`w-full text-xs border rounded px-2 py-1.5 focus:outline-none font-mono ${errors.country_code ? 'border-red-400 bg-red-50' : 'border-gray-300 focus:border-blue-400'}`}
              />
              {errors.country_code && <p className="text-xs text-red-500 mt-0.5">{errors.country_code}</p>}
            </div>
            <div className="flex-1">
              <label className="text-xs text-gray-500 block mb-0.5">Región / provincia</label>
              <input
                type="text"
                value={region}
                onChange={e => setRegion(e.target.value)}
                disabled={submitting}
                className="w-full text-xs border border-gray-300 rounded px-2 py-1.5 focus:outline-none focus:border-blue-400"
              />
            </div>
          </div>

          <div className="flex gap-2 mb-3">
            <div className="flex-1">
              <label className="text-xs text-gray-500 block mb-0.5">lat (opcional · pegá "lat, lng" para llenar ambos)</label>
              <input
                type="number"
                step="any"
                value={lat}
                onChange={e => setLat(e.target.value)}
                onPaste={handleLatPaste}
                disabled={submitting}
                className={`w-full text-xs border rounded px-2 py-1.5 focus:outline-none font-mono ${errors.lat ? 'border-red-400 bg-red-50' : 'border-gray-300 focus:border-blue-400'}`}
              />
              {errors.lat && <p className="text-xs text-red-500 mt-0.5">{errors.lat}</p>}
            </div>
            <div className="flex-1">
              <label className="text-xs text-gray-500 block mb-0.5">lng (opcional)</label>
              <input
                type="number"
                step="any"
                value={lng}
                onChange={e => setLng(e.target.value)}
                disabled={submitting}
                className={`w-full text-xs border rounded px-2 py-1.5 focus:outline-none font-mono ${errors.lng ? 'border-red-400 bg-red-50' : 'border-gray-300 focus:border-blue-400'}`}
              />
              {errors.lng && <p className="text-xs text-red-500 mt-0.5">{errors.lng}</p>}
            </div>
          </div>
        </div>
      )}

      {submitError && (
        <div className="mb-2 px-2 py-1.5 bg-red-50 border border-red-200 rounded text-xs text-red-700">
          {submitError}
        </div>
      )}

      <div className="flex gap-2">
        {showFields && (
          <button
            onClick={handleSubmit}
            disabled={submitting}
            className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
          >
            {submitting ? 'Creando…' : 'Crear entidad'}
          </button>
        )}
        <button
          onClick={onCancel}
          disabled={submitting}
          className="text-xs px-3 py-1.5 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}
