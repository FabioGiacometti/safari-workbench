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
// URL serialization — hash-based (`#/section[?rule=ID]`), chosen so the
// mechanism is entirely client-side and needs no vite.config.js / vercel.json
// SPA-rewrite changes: a hard refresh always re-serves index.html regardless
// of hash, and the hash itself is never sent to the server.
//
// Format: "#/<sectionId>" or "#/<sectionId>?rule=<ruleId>" (only 'reglas'
// section uses the query extension today, for the canonical-rule deep link).
// ---------------------------------------------------------------------------

// Parses a raw location.hash string (e.g. "#/reglas?rule=42", "", "#/", "#foo")
// into { section, ruleId }. Never throws — always returns a valid section id
// (falls back to DEFAULT_SECTION) so callers don't need their own guarding.
export function parseHash(hash) {
  const raw = (hash ?? '').replace(/^#/, '')
  // Accept both "/section" and "section" (defensive — in case a leading
  // slash is lost/added by a browser or manual URL edit).
  const withoutSlash = raw.startsWith('/') ? raw.slice(1) : raw

  if (!withoutSlash) return { section: DEFAULT_SECTION, ruleId: null }

  const [pathPart, queryPart] = withoutSlash.split('?')
  const section = resolveSection(pathPart)

  let ruleId = null
  if (queryPart) {
    const params = new URLSearchParams(queryPart)
    const r = params.get('rule')
    if (r) ruleId = r
  }

  return { section, ruleId }
}

// Serializes { section, ruleId } back into a hash string, e.g. "#/reglas?rule=42".
// Always includes a leading slash for consistency/readability.
export function buildHash(section, ruleId) {
  const safeSection = resolveSection(section)
  const base = `#/${safeSection}`
  if (safeSection === 'reglas' && ruleId != null && ruleId !== '') {
    return `${base}?rule=${encodeURIComponent(ruleId)}`
  }
  return base
}
