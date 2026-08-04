// ---------------------------------------------------------------------------
// Navigation configuration — single source of truth for the Workbench sidebar.
//
// Every section keeps its EXISTING internal identifier (e.g. 'venues' for
// Venue Candidates, 'crear-evento' for Events) to avoid unnecessary churn in
// anything that might reference these strings (tests, deep links, muscle
// memory). Only labels are renamed per the target Spanish IA — identifiers
// are left alone unless there was already a strong reason to change them.
//
// This module is intentionally free of React/DOM so it can be unit-tested
// with plain `node --test` (no JSDOM in this repo).
// ---------------------------------------------------------------------------

export const DEFAULT_SECTION = 'dashboard'

// Flat list of every valid leaf section id, in sidebar order. Parent group
// headers ('venues-group', 'data-quality-group') are NOT section ids — they
// are not navigable/addressable on their own, only their children are.
export const SECTIONS = [
  { id: 'dashboard',      label: 'Inicio',                  group: null,           topLevel: true },
  { id: 'crear-evento',   label: 'Eventos',                 group: null,           topLevel: true },
  { id: 'venues-catalog', label: 'Catálogo',                group: 'venues',       topLevel: false },
  { id: 'venues',         label: 'Candidatos y duplicados', group: 'venues',       topLevel: false },
  { id: 'discrepancies',  label: 'Discrepancias',           group: 'venues',       topLevel: false },
  { id: 'conflicts',      label: 'Conflictos',              group: 'data-quality', topLevel: false },
  { id: 'reglas',         label: 'Reglas canónicas',        group: 'data-quality', topLevel: false },
]

// Group headers, in sidebar order. 'items' lists member section ids in
// display order (must match SECTIONS above).
export const GROUPS = [
  { id: 'venues',       label: 'Venues',          items: ['venues-catalog', 'venues', 'discrepancies'] },
  { id: 'data-quality', label: 'Calidad de datos', items: ['conflicts', 'reglas'] },
]

const SECTION_IDS = new Set(SECTIONS.map(s => s.id))

export function isValidSection(id) {
  return typeof id === 'string' && SECTION_IDS.has(id)
}

// Given any candidate section id (e.g. parsed from a URL, possibly stale,
// malformed, or absent), return a known-valid section id — falling back to
// the Dashboard per the "invalid section values fall back safely" spec.
export function resolveSection(candidate) {
  return isValidSection(candidate) ? candidate : DEFAULT_SECTION
}

export function sectionMeta(id) {
  return SECTIONS.find(s => s.id === id) ?? null
}

export function groupMeta(id) {
  return GROUPS.find(g => g.id === id) ?? null
}

// ---------------------------------------------------------------------------
// URL serialization — hash-based (`#/section[?query]`), chosen so the
// mechanism is entirely client-side and needs no vite.config.js / vercel.json
// SPA-rewrite changes: a hard refresh always re-serves index.html regardless
// of hash, and the hash itself is never sent to the server.
//
// Format: "#/<sectionId>" or "#/<sectionId>?<queryString>".
//
// Two query contracts exist today, each scoped to its own section so they
// never collide:
//   - 'reglas'       → ?rule=<ruleId>                         (canonical-rule deep link, pre-existing)
//   - 'crear-evento' → ?venue=&origin=&search=&event=&temporal=&date_from=&date_to=  (Event catalog state, Loop 2)
// Every other section ignores query params entirely.
// ---------------------------------------------------------------------------

// Event-catalog query keys recognized on the 'crear-evento' section, and
// their defaults. A param is omitted from the built hash when it equals its
// default — keeps URLs short and stable for the common case.
const EVENT_CATALOG_PARAM_DEFAULTS = {
  venue:    null,   // venue_id filter (deep link from Venue detail)
  origin:   'all',  // 'all' | 'manual' | 'provider'
  search:   '',     // title search
  event:    null,   // selected event id (detail panel)
  temporal: 'upcoming', // 'all' | 'upcoming' | 'past'
  date_from: '',    // 'YYYY-MM-DD'
  date_to:   '',    // 'YYYY-MM-DD'
}

const VALID_ORIGIN_VALUES   = new Set(['all', 'manual', 'provider'])
const VALID_TEMPORAL_VALUES = new Set(['all', 'upcoming', 'past'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function sanitizeEventCatalogParams(params) {
  const venue    = params.get('venue') || null
  const event    = params.get('event') || null
  const search   = params.get('search') || ''
  const rawOrigin   = params.get('origin')
  const rawTemporal = params.get('temporal')
  const rawDateFrom = params.get('date_from') || ''
  const rawDateTo   = params.get('date_to') || ''

  return {
    venue,
    event,
    search,
    origin:   VALID_ORIGIN_VALUES.has(rawOrigin) ? rawOrigin : EVENT_CATALOG_PARAM_DEFAULTS.origin,
    temporal: VALID_TEMPORAL_VALUES.has(rawTemporal) ? rawTemporal : EVENT_CATALOG_PARAM_DEFAULTS.temporal,
    date_from: DATE_RE.test(rawDateFrom) ? rawDateFrom : '',
    date_to:   DATE_RE.test(rawDateTo)   ? rawDateTo   : '',
  }
}

// Parses a raw location.hash string (e.g. "#/reglas?rule=42", "#/crear-evento?venue=abc",
// "", "#/", "#foo") into { section, ruleId, eventCatalog }. Never throws — always
// returns a valid section id (falls back to DEFAULT_SECTION) so callers don't
// need their own guarding. `eventCatalog` is always a fully-populated object
// (defaults applied) regardless of section, so callers can read it
// unconditionally; it is only meaningful when section === 'crear-evento'.
export function parseHash(hash) {
  const raw = (hash ?? '').replace(/^#/, '')
  // Accept both "/section" and "section" (defensive — in case a leading
  // slash is lost/added by a browser or manual URL edit).
  const withoutSlash = raw.startsWith('/') ? raw.slice(1) : raw

  if (!withoutSlash) {
    return { section: DEFAULT_SECTION, ruleId: null, eventCatalog: { ...EVENT_CATALOG_PARAM_DEFAULTS } }
  }

  const [pathPart, queryPart] = withoutSlash.split('?')
  const section = resolveSection(pathPart)

  let ruleId = null
  const params = new URLSearchParams(queryPart ?? '')
  if (queryPart) {
    const r = params.get('rule')
    if (r) ruleId = r
  }

  const eventCatalog = sanitizeEventCatalogParams(params)

  return { section, ruleId, eventCatalog }
}

// Serializes back into a hash string, e.g. "#/reglas?rule=42" or
// "#/crear-evento?venue=abc&origin=manual". Always includes a leading slash.
//
// Signature kept backward compatible: buildHash(section, ruleId) still works
// exactly as before for every non-'crear-evento' caller (including all
// existing 'reglas' deep links). A third, optional `eventCatalog` param
// carries Event-catalog state and is only serialized when section is
// 'crear-evento' — passing it for any other section is a no-op.
export function buildHash(section, ruleId, eventCatalog) {
  const safeSection = resolveSection(section)
  const base = `#/${safeSection}`

  if (safeSection === 'reglas' && ruleId != null && ruleId !== '') {
    return `${base}?rule=${encodeURIComponent(ruleId)}`
  }

  if (safeSection === 'crear-evento' && eventCatalog) {
    const merged = { ...EVENT_CATALOG_PARAM_DEFAULTS, ...eventCatalog }
    const params = new URLSearchParams()
    for (const [key, defaultValue] of Object.entries(EVENT_CATALOG_PARAM_DEFAULTS)) {
      const value = merged[key]
      if (value == null || value === '' || value === defaultValue) continue
      params.set(key, value)
    }
    const qs = params.toString()
    return qs ? `${base}?${qs}` : base
  }

  return base
}
