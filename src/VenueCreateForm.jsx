import { useState } from 'react'
import { authClient } from './LoginForm.jsx'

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

// Fields supported by create_manual_venue. geo_entity_id is intentionally
// omitted — no existing safe picker is wired into venue authoring yet.
const REQUIRED_FIELDS = ['canonical_name']
const OPTIONAL_FIELDS = [
  'aliases', 'city', 'region', 'lat', 'lng', 'address', 'image_url',
  'description', 'social_links', 'category', 'capacity', 'accessibility',
]
const ALL_FIELDS = [...REQUIRED_FIELDS, ...OPTIONAL_FIELDS]

const JSON_FIELDS    = new Set(['social_links'])
const ARRAY_FIELDS   = new Set(['aliases'])
const NUMERIC_FIELDS = new Set(['lat', 'lng', 'capacity'])

const FIELD_GROUPS = [
  { label: 'Identidad',  fields: ['canonical_name', 'aliases', 'address', 'image_url'] },
  { label: 'Ubicación',  fields: ['city', 'region', 'lat', 'lng'] },
  { label: 'Editorial',  fields: ['description', 'category', 'capacity', 'accessibility', 'social_links'] },
]

// ---------------------------------------------------------------------------
// Value parsing / validation — mirrors VenueEditForm conventions
// ---------------------------------------------------------------------------

function parseFieldValue(field, raw) {
  if (raw === '' || raw === null || raw === undefined) return undefined
  if (NUMERIC_FIELDS.has(field)) {
    const n = Number(raw)
    return isNaN(n) ? raw : n
  }
  if (JSON_FIELDS.has(field)) {
    try { return JSON.parse(raw) }
    catch { return raw } // keep raw string so validation catches it
  }
  if (ARRAY_FIELDS.has(field)) {
    const arr = raw.split(',').map(s => s.trim()).filter(Boolean)
    return arr.length ? arr : undefined
  }
  return raw
}

function validateField(field, value) {
  if (value === undefined) return null
  if (JSON_FIELDS.has(field)) {
    try { if (typeof value === 'string') JSON.parse(value) }
    catch { return `${field} debe ser JSON válido` }
  }
  if (field === 'lat') {
    const n = Number(value)
    if (isNaN(n) || n < -90 || n > 90) return 'lat debe ser un número entre -90 y 90'
  }
  if (field === 'lng') {
    const n = Number(value)
    if (isNaN(n) || n < -180 || n > 180) return 'lng debe ser un número entre -180 y 180'
  }
  if (field === 'capacity') {
    const n = Number(value)
    if (isNaN(n) || n < 0 || !Number.isInteger(n)) return 'capacity debe ser un entero positivo'
  }
  return null
}

// Parses "lat, lng" from a Google Maps copy-paste like "-31.444490, -64.195631"
function parseLatLng(text) {
  const m = text.trim().match(/^(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)$/)
  if (!m) return null
  const lat = parseFloat(m[1]), lng = parseFloat(m[2])
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null
  return { lat, lng }
}

// Builds the payload `fields` object: only touched fields, no JSON nulls.
function buildFields(formValues) {
  const fields = {}
  for (const field of ALL_FIELDS) {
    const parsed = parseFieldValue(field, formValues[field])
    if (parsed !== undefined) fields[field] = parsed
  }
  return fields
}

// ---------------------------------------------------------------------------
// createVenue — POSTs to /api/admin/venues
// ---------------------------------------------------------------------------

export async function createVenue(formValues, overrideReason) {
  const fields = buildFields(formValues)

  const hasLat = fields.lat !== undefined
  const hasLng = fields.lng !== undefined
  if (hasLat !== hasLng) {
    throw new Error('lat y lng deben proporcionarse juntos, o ninguno')
  }

  const body = { fields }
  if (overrideReason) body.override_reason = overrideReason

  const result = await adminFetch('/venues', { method: 'POST', body: JSON.stringify(body) })
  return result
}

// ---------------------------------------------------------------------------
// Field input components
// ---------------------------------------------------------------------------

function FieldInput({ field, value, onChange, onLatLngPaste, error }) {
  const isTextarea = ['description', 'social_links', 'accessibility'].includes(field)
  const isArray    = ARRAY_FIELDS.has(field)
  const isNumeric  = NUMERIC_FIELDS.has(field)

  const cls = [
    'w-full text-xs border rounded px-2 py-1.5 focus:outline-none font-mono',
    error ? 'border-red-400 bg-red-50' : 'border-gray-300 focus:border-blue-400',
  ].join(' ')

  function handlePaste(e) {
    if (field !== 'lat' || !onLatLngPaste) return
    const text = e.clipboardData.getData('text')
    const parsed = parseLatLng(text)
    if (!parsed) return
    e.preventDefault()
    onLatLngPaste(parsed.lat, parsed.lng)
  }

  if (isTextarea) {
    return (
      <textarea
        value={value}
        onChange={e => onChange(e.target.value)}
        rows={field === 'description' ? 4 : 3}
        className={cls}
        placeholder={field === 'social_links' ? '{"instagram":"..."}' : ''}
      />
    )
  }

  return (
    <input
      type={isNumeric ? 'number' : 'text'}
      value={value}
      onChange={e => onChange(e.target.value)}
      onPaste={field === 'lat' ? handlePaste : undefined}
      step={isNumeric && field !== 'capacity' ? 'any' : undefined}
      className={cls}
      placeholder={field === 'lat' ? 'lat  o pegar "-31.44, -64.19"' : isArray ? 'alias1, alias2, alias3' : undefined}
    />
  )
}

function FieldRow({ field, value, onChange, onLatLngPaste, error, required }) {
  return (
    <div className="mb-3">
      <div className="flex items-center gap-2 mb-0.5">
        <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide">
          {field}{required && <span className="text-red-500"> *</span>}
        </label>
        {field === 'lat' && (
          <span className="text-[10px] text-gray-400">· pegá "lat, lng" para llenar ambos</span>
        )}
      </div>
      <FieldInput field={field} value={value} onChange={onChange} onLatLngPaste={onLatLngPaste} error={error} />
      {error && <p className="text-[10px] text-red-500 mt-0.5">{error}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// DuplicatePrompt — shown on 409 duplicate_venue
// ---------------------------------------------------------------------------

function DuplicatePrompt({ conflictVenue, overrideReason, onOverrideReasonChange, onConfirm, onCancel, submitting }) {
  return (
    <div className="border border-orange-200 bg-orange-50 rounded p-3 mb-4">
      <p className="text-[11px] font-semibold text-orange-700 mb-1">
        Ya existe un venue con el mismo nombre normalizado y ciudad.
      </p>
      <p className="text-[10px] text-orange-600 mb-2">
        Si estás seguro de que se trata de un venue distinto, indicá un motivo para forzar la creación.
      </p>
      {conflictVenue && (
        <div className="text-[10px] text-orange-700 mb-2 font-mono bg-white/60 rounded px-2 py-1">
          {conflictVenue.canonical_name} · {conflictVenue.city ?? 'sin ciudad'}
        </div>
      )}
      <textarea
        value={overrideReason}
        onChange={e => onOverrideReasonChange(e.target.value)}
        placeholder="Motivo para crear de todos modos…"
        rows={2}
        className="w-full text-xs border border-orange-300 rounded px-2 py-1.5 focus:outline-none focus:border-orange-500 mb-2"
      />
      <div className="flex gap-2">
        <button
          onClick={onConfirm}
          disabled={submitting || !overrideReason.trim()}
          className="text-[10px] px-3 py-1.5 bg-orange-600 text-white rounded hover:bg-orange-700 disabled:opacity-40"
        >
          {submitting ? 'Creando…' : 'Crear de todos modos'}
        </button>
        <button
          onClick={onCancel}
          disabled={submitting}
          className="text-[10px] px-3 py-1.5 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// VenueCreateForm — main component
// ---------------------------------------------------------------------------

export default function VenueCreateForm({ onCreated, onCancel }) {
  const [formValues, setFormValues] = useState({})
  const [errors, setErrors]         = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState(null)

  const [duplicate, setDuplicate]   = useState(null) // { conflictVenue } | null
  const [overrideReason, setOverrideReason] = useState('')

  function setField(field, value) {
    setFormValues(prev => ({ ...prev, [field]: value }))
    if (errors[field]) setErrors(prev => ({ ...prev, [field]: null }))
    setSubmitError(null)
  }

  function validate() {
    const errs = {}
    if (!formValues.canonical_name?.trim()) {
      errs.canonical_name = 'canonical_name es obligatorio'
    }
    for (const field of OPTIONAL_FIELDS) {
      const parsed = parseFieldValue(field, formValues[field])
      const err = validateField(field, parsed)
      if (err) errs[field] = err
    }
    const hasLat = formValues.lat?.toString().trim() !== '' && formValues.lat !== undefined
    const hasLng = formValues.lng?.toString().trim() !== '' && formValues.lng !== undefined
    if (hasLat !== hasLng) {
      errs.lat = errs.lat ?? 'lat y lng deben proporcionarse juntos, o ninguno'
      errs.lng = errs.lng ?? 'lat y lng deben proporcionarse juntos, o ninguno'
    }
    setErrors(errs)
    return Object.keys(errs).length === 0
  }

  async function submit(reason) {
    setSubmitting(true)
    setSubmitError(null)
    try {
      const result = await createVenue(formValues, reason)

      if (result.status === 201 && result.ok) {
        onCreated(result)
        return
      }

      if (result.status === 409 && result.error === 'duplicate_venue') {
        setDuplicate({ conflictVenue: result.venue ?? result.conflict_venue ?? null })
        return
      }

      if (result.status === 401 || result.status === 403) {
        setSubmitError('Sesión inválida o sin permisos. Volvé a iniciar sesión.')
        return
      }

      setSubmitError(result.error ?? result.message ?? `Error al crear (HTTP ${result.status})`)
    } catch (err) {
      setSubmitError(err.message ?? 'Error de red al crear el venue')
    } finally {
      setSubmitting(false)
    }
  }

  async function handleSubmit() {
    if (submitting) return
    if (!validate()) return
    setDuplicate(null)
    setOverrideReason('')
    await submit(null)
  }

  async function handleOverrideConfirm() {
    if (submitting || !overrideReason.trim()) return
    await submit(overrideReason.trim())
  }

  function handleDuplicateCancel() {
    setDuplicate(null)
    setOverrideReason('')
  }

  return (
    <div className="p-5 text-xs overflow-y-auto h-full">
      <div className="flex items-center justify-between mb-4">
        <h2 className="font-bold text-gray-900 text-sm">Nuevo venue</h2>
      </div>

      {duplicate && (
        <DuplicatePrompt
          conflictVenue={duplicate.conflictVenue}
          overrideReason={overrideReason}
          onOverrideReasonChange={setOverrideReason}
          onConfirm={handleOverrideConfirm}
          onCancel={handleDuplicateCancel}
          submitting={submitting}
        />
      )}

      {FIELD_GROUPS.map(group => (
        <div key={group.label} className="mb-5">
          <p className="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-2 border-b border-gray-100 pb-1">
            {group.label}
          </p>
          {group.fields.map(field => (
            <FieldRow
              key={field}
              field={field}
              value={formValues[field] ?? ''}
              required={REQUIRED_FIELDS.includes(field)}
              onChange={v => setField(field, v)}
              onLatLngPaste={(lat, lng) => {
                setField('lat', String(lat))
                setField('lng', String(lng))
              }}
              error={errors[field]}
            />
          ))}
        </div>
      ))}

      {submitError && (
        <div className="mb-3 px-3 py-2 bg-red-50 border border-red-200 rounded text-[10px] text-red-700">
          {submitError}
        </div>
      )}

      <div className="flex gap-2 pt-2 border-t border-gray-100">
        <button
          onClick={handleSubmit}
          disabled={submitting || !!duplicate}
          className="text-[10px] px-4 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
        >
          {submitting && !duplicate ? 'Creando…' : 'Crear venue'}
        </button>
        <button
          onClick={onCancel}
          disabled={submitting}
          className="text-[10px] px-3 py-1.5 border border-gray-300 rounded hover:border-gray-400 disabled:opacity-40"
        >
          Cancelar
        </button>
      </div>
    </div>
  )
}
