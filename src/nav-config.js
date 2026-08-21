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
// 'provider' (Loop 2 — entity navigation) is a DESTINATION, not a browsable
// collection: it has no `group` and is never rendered in the sidebar (see
// Sidebar.jsx — it only ever iterates SECTIONS entries that belong to a
// group, or the explicit topLevel list). It exists purely so Event →
// Provider has one deterministic URL to land on, same grammar as every
// other section (`#/provider?key=<providerKey>`).
export const SECTIONS = [
  { id: 'dashboard',      label: 'Inicio',                  group: null,           topLevel: true },
  { id: 'crear-evento',   label: 'Eventos',                 group: null,           topLevel: true },
  { id: 'venues-catalog', label: 'Catálogo',                group: 'venues',       topLevel: false },
  { id: 'venues',         label: 'Candidatos y duplicados', group: 'venues',       topLevel: false },
  { id: 'discrepancies',  label: 'Discrepancias',           group: 'venues',       topLevel: false },
  { id: 'conflicts',      label: 'Conflictos',              group: 'data-quality', topLevel: false },
  { id: 'reglas',         label: 'Reglas canónicas',        group: 'data-quality', topLevel: false },
  { id: 'provider',       label: 'Proveedor',               group: null,           topLevel: false },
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
//   - 'crear-evento' → ?venue=&origin=&provider=&status=&visibility=&search=&event=&temporal=&date_from=&date_to=&sort=
//     (Event catalog state — venue/origin/search/event/temporal/date_from/date_to from Loop 2;
//     provider/status/sort added in Loop 2.1 — see the corrective report for why they were
//     missing from Loop 2's URL contract; visibility added in Loop 1 (Event
//     Administration) for the hide/unhide filter.)
// Every other section ignores query params entirely.
//
// Parameter serialization order in buildHash() is fixed by
// EVENT_CATALOG_PARAM_DEFAULTS's key order (Object.entries iterates
// insertion order for string keys) — deterministic, not alphabetical or
// input-order-dependent, so the same filter state always serializes to the
// exact same query string byte-for-byte.
// ---------------------------------------------------------------------------

// Event-catalog query keys recognized on the 'crear-evento' section, and
// their defaults. A param is omitted from the built hash when it equals its
// default — keeps URLs short and stable for the common case. Key order here
// IS the serialization order (see buildHash below).
const EVENT_CATALOG_PARAM_DEFAULTS = {
  venue:    null,   // venue_id filter (deep link from Venue detail)
  origin:   'all',  // 'all' | 'manual' | 'provider'
  provider: null,   // specific provider slug (e.g. 'ticketmaster') — Loop 2.1
  status:   null,   // 'draft' | 'published' | 'cancelled' | 'none' — Loop 2.1
  visibility: 'all', // 'all' | 'visible' | 'hidden' — Loop 1 (Event Administration)
  search:   '',     // title search
  event:    null,   // selected event id (detail panel)
  temporal: 'upcoming', // 'all' | 'upcoming' | 'past'
  date_from: '',    // 'YYYY-MM-DD'
  date_to:   '',    // 'YYYY-MM-DD'
  sort:     'date_asc', // 'date_asc' | 'date_desc' — Loop 2.1
}

// Loop 1A (nav-state loop) — venues-catalog query keys, same param-contract
// shape as EVENT_CATALOG_PARAM_DEFAULTS above. VenueCatalog.jsx previously
// owned this state as local-only useState (lost on unmount/section switch);
// promoting it to the URL is what makes both reload-restore AND the
// sessionStorage sidebar-restore mechanism below work, by the exact same
// "URL is canonical, sessionStorage remembers the last one" contract Events
// already established.
const VENUE_CATALOG_PARAM_DEFAULTS = {
  search:  '',        // canonical_name search
  city:    '',        // city filter
  status:  'active',  // 'active' | 'merged' | 'all'
  noCity:  false,      // "sin ciudad" toggle
  drift:   false,      // "drift" toggle (client-side filter)
  order:   'events',   // 'events' | 'name' | 'city' — mirrors venues.js's VALID_ORDER
  venue:   null,       // selected venue id (detail panel)
  page:    0,          // offset = page * PAGE_SIZE
}

// Loop 1A (nav-state loop) — canonical-rules query keys. RulesScreen.jsx
// previously took only a single `initialRuleId` prop with everything else
// (q/provider/scope/status/page) as local state — same promotion as venues.
const RULES_PARAM_DEFAULTS = {
  q:        '',        // reported-value search
  provider: '',        // provider filter (free text, same as rules.js)
  scope:    '',        // '' | 'provider' | 'global'
  status:   'active',  // '' | 'active' | 'disabled'
  page:     0,
  rule:     null,       // selected rule id (detail panel) — was the old sole `?rule=` contract
}

// Loop 2 (entity navigation) — the minimal Provider destination's ENTIRE
// state: which provider key is being viewed. No filters/search/pagination —
// this section has no collection of its own (see EventCatalog's existing
// provider filter, which the "Ver eventos" action on this destination reuses
// instead of duplicating a provider-scoped list).
const PROVIDER_PARAM_DEFAULTS = {
  key: null, // provider key, e.g. 'ticketmaster' — see events.js's discoverProviderFacets for the authoritative value set
}

const VALID_ORIGIN_VALUES     = new Set(['all', 'manual', 'provider'])
const VALID_TEMPORAL_VALUES   = new Set(['all', 'upcoming', 'past'])
// Loop 1A — mirrors events.js's VALID_SORT (one asc/desc pair per sortable
// table column). Kept as a literal list rather than importing from the
// server handler — this module must stay React/Node-server-free so it can
// run under plain `node --test` with no bundler.
const VALID_SORT_VALUES = new Set([
  'date_asc', 'date_desc',
  'venue_asc', 'venue_desc',
  'city_asc', 'city_desc',
  'provider_asc', 'provider_desc',
  'price_asc', 'price_desc',
  'status_asc', 'status_desc',
])
const VALID_STATUS_VALUES     = new Set(['draft', 'published', 'cancelled', 'none'])
const VALID_VISIBILITY_VALUES = new Set(['all', 'visible', 'hidden'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Provider is intentionally NOT validated against a fixed enum here — the
// set of real providers is backend/pipeline-owned (see events.js facets) and
// nav-config.js must not hardcode it. Any non-empty string is accepted as a
// syntactically valid provider filter value; the backend is the sole
// authority on whether it actually matches anything (an unknown provider
// simply yields zero results, exactly like an unknown search term would —
// never a parse error).
function sanitizeProviderParam(raw) {
  const trimmed = (raw ?? '').trim()
  return trimmed ? trimmed.slice(0, 50) : null
}

// ---------------------------------------------------------------------------
// Multi-value dimension encoding (UX loop 3 — filter chips).
//
// Several dimensions (title search, provider, status, city) can now hold
// MULTIPLE criteria that combine with OR within the dimension (search terms
// combine with AND instead — see events.js's applySharedFilters, which is
// the actual authority on that semantic; this module only encodes/decodes
// the list). Wire format is a single comma-joined query param value (e.g.
// `provider=alpogo,autoentrada`) — chosen over repeated params (`provider=a&
// provider=b`) only because it round-trips through sessionStorage's plain
// string storage without any extra (de)serialization step, and over JSON
// because §18 explicitly forbids opaque JSON URL state. Every existing
// single-value caller/URL keeps working unchanged (a lone value has no comma
// to split on). Empty/whitespace-only entries are dropped; order is
// preserved but not meaningful.
export function encodeMultiValue(values) {
  return (values ?? []).map(v => String(v).trim()).filter(Boolean).join(',')
}

export function decodeMultiValue(raw, maxItems = 20, maxLen = 50) {
  if (!raw) return []
  const seen = new Set()
  const out = []
  for (const part of raw.split(',')) {
    const v = part.trim().slice(0, maxLen)
    if (!v || seen.has(v)) continue
    seen.add(v)
    out.push(v)
    if (out.length >= maxItems) break
  }
  return out
}

function sanitizeEventCatalogParams(params) {
  const venue    = params.get('venue') || null
  const event    = params.get('event') || null
  const rawOrigin   = params.get('origin')
  const rawTemporal = params.get('temporal')
  const rawSort     = params.get('sort')
  const rawStatus     = params.get('status')
  const rawProvider   = params.get('provider')
  const rawVisibility = params.get('visibility')
  const rawDateFrom = params.get('date_from') || ''
  const rawDateTo   = params.get('date_to') || ''

  return {
    venue,
    event,
    // search/provider/status are now comma-joined MULTI-value strings (see
    // encodeMultiValue/decodeMultiValue above) — kept as a single string
    // here (not an array) so this object still serializes byte-identically
    // through serializeParams' generic String(value) path with no special
    // casing there; each consumer (EventCatalog.jsx) decodes it into a list
    // via decodeMultiValue when building chips.
    search:   decodeMultiValue(params.get('search'), 10, 100).join(','),
    origin:   VALID_ORIGIN_VALUES.has(rawOrigin) ? rawOrigin : EVENT_CATALOG_PARAM_DEFAULTS.origin,
    provider: decodeMultiValue(rawProvider).join(',') || null,
    status:   decodeMultiValue(rawStatus).filter(s => VALID_STATUS_VALUES.has(s)).join(',') || null,
    visibility: VALID_VISIBILITY_VALUES.has(rawVisibility) ? rawVisibility : EVENT_CATALOG_PARAM_DEFAULTS.visibility,
    temporal: VALID_TEMPORAL_VALUES.has(rawTemporal) ? rawTemporal : EVENT_CATALOG_PARAM_DEFAULTS.temporal,
    date_from: DATE_RE.test(rawDateFrom) ? rawDateFrom : '',
    date_to:   DATE_RE.test(rawDateTo)   ? rawDateTo   : '',
    sort:     VALID_SORT_VALUES.has(rawSort) ? rawSort : EVENT_CATALOG_PARAM_DEFAULTS.sort,
  }
}

const VALID_VENUE_STATUS_VALUES = new Set(['active', 'merged', 'all'])
const VALID_VENUE_ORDER_VALUES  = new Set(['events', 'name', 'city'])

// Non-negative integer page param, shared by venues-catalog and reglas.
// Never throws, never negative, never NaN — falls back to 0.
function sanitizePageParam(raw) {
  const n = parseInt(raw ?? '0', 10)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

function sanitizeVenueCatalogParams(params) {
  const rawStatus = params.get('status')
  const rawOrder  = params.get('order')
  return {
    // search/city are multi-value (OR within dimension) — see
    // encodeMultiValue/decodeMultiValue's comment on EventCatalog's search.
    search: decodeMultiValue(params.get('search'), 10, 100).join(','),
    city:   decodeMultiValue(params.get('city'), 10, 100).join(','),
    status: VALID_VENUE_STATUS_VALUES.has(rawStatus) ? rawStatus : VENUE_CATALOG_PARAM_DEFAULTS.status,
    noCity: params.get('noCity') === '1',
    drift:  params.get('drift') === '1',
    order:  VALID_VENUE_ORDER_VALUES.has(rawOrder) ? rawOrder : VENUE_CATALOG_PARAM_DEFAULTS.order,
    venue:  params.get('venue') || null,
    page:   sanitizePageParam(params.get('page')),
  }
}

const VALID_RULES_SCOPE_VALUES  = new Set(['', 'provider', 'global'])
const VALID_RULES_STATUS_VALUES = new Set(['', 'active', 'disabled'])

function sanitizeRulesParams(params) {
  const rawScope  = params.get('scope')
  const rawStatus = params.get('status')
  return {
    q:        params.get('q') || '',
    provider: params.get('provider') || '',
    scope:    VALID_RULES_SCOPE_VALUES.has(rawScope) ? rawScope : RULES_PARAM_DEFAULTS.scope,
    // 'status' has a non-empty default ('active'), unlike scope — an absent
    // param must resolve to that default, not to ''. A rawStatus of '' means
    // the URL explicitly requested "todos" and must be honored as-is.
    status:   rawStatus === null ? RULES_PARAM_DEFAULTS.status : (VALID_RULES_STATUS_VALUES.has(rawStatus) ? rawStatus : RULES_PARAM_DEFAULTS.status),
    page:     sanitizePageParam(params.get('page')),
    rule:     params.get('rule') || null,
  }
}

// Provider key sanitizer — mirrors sanitizeProviderParam's "backend/
// pipeline-owned vocabulary, don't hardcode it" stance above: any non-empty
// string up to 50 chars round-trips as-is, same trust boundary the Event
// Catalog's own provider filter already applies. An empty/missing key
// yields null (no provider selected) rather than a parse error.
function sanitizeProviderRouteParams(params) {
  return { key: sanitizeProviderParam(params.get('key')) }
}

// Generic param-object → query-string serializer shared by the three
// per-section state contracts below. Omits a key when its value equals the
// section's own default (keeps URLs short/stable) OR is null/undefined
// (meaning "not set"), and coerces booleans/numbers to the '1'/string wire
// format the sanitizers above parse back. Order of emission is the defaults
// object's own key order.
//
// Deliberately does NOT special-case '' as "always omit" — for most keys
// '' IS the default (search/city/q/provider/scope) so it's already caught
// by the value===defaultValue check above. But reglas's `status` key has a
// NON-empty default ('active'), where '' is a distinct, meaningful explicit
// value ("todos" — see sanitizeRulesParams' status handling) that must
// round-trip through the URL, not be silently dropped back to the default.
function serializeParams(state, defaults) {
  const merged = { ...defaults, ...state }
  const params = new URLSearchParams()
  for (const [key, defaultValue] of Object.entries(defaults)) {
    const value = merged[key]
    if (value == null || value === defaultValue) continue
    params.set(key, typeof value === 'boolean' ? (value ? '1' : '0') : String(value))
  }
  return params
}

// Parses a raw location.hash string (e.g. "#/reglas?rule=42",
// "#/crear-evento?venue=abc", "#/venues-catalog?search=foo", "", "#/", "#foo")
// into { section, ruleId, eventCatalog, venueCatalog, rulesScreen }. Never
// throws — always returns a valid section id (falls back to DEFAULT_SECTION)
// so callers don't need their own guarding. eventCatalog/venueCatalog/
// rulesScreen are always fully-populated objects (defaults applied)
// regardless of section, so callers can read them unconditionally; each is
// only meaningful when `section` is its own owning section.
//
// `ruleId` is kept as a top-level field (mirrors rulesScreen.rule) purely for
// backward compatibility with the pre-existing single-value 'reglas' deep
// link contract (`?rule=<id>`, predating this loop's fuller rulesScreen
// state) — every NEW caller should read rulesScreen.rule instead.
export function parseHash(hash) {
  const raw = (hash ?? '').replace(/^#/, '')
  // Accept both "/section" and "section" (defensive — in case a leading
  // slash is lost/added by a browser or manual URL edit).
  const withoutSlash = raw.startsWith('/') ? raw.slice(1) : raw

  if (!withoutSlash) {
    return {
      section: DEFAULT_SECTION,
      ruleId: null,
      eventCatalog: { ...EVENT_CATALOG_PARAM_DEFAULTS },
      venueCatalog: { ...VENUE_CATALOG_PARAM_DEFAULTS },
      rulesScreen: { ...RULES_PARAM_DEFAULTS },
      providerRoute: { ...PROVIDER_PARAM_DEFAULTS },
    }
  }

  const [pathPart, queryPart] = withoutSlash.split('?')
  const section = resolveSection(pathPart)
  const params = new URLSearchParams(queryPart ?? '')

  const eventCatalog  = sanitizeEventCatalogParams(params)
  const venueCatalog  = sanitizeVenueCatalogParams(params)
  const rulesScreen   = sanitizeRulesParams(params)
  const providerRoute = sanitizeProviderRouteParams(params)

  return { section, ruleId: rulesScreen.rule, eventCatalog, venueCatalog, rulesScreen, providerRoute }
}

// Serializes back into a hash string, e.g. "#/reglas?rule=42" or
// "#/crear-evento?venue=abc&origin=manual" or "#/venues-catalog?search=foo".
// Always includes a leading slash.
//
// Signature kept backward compatible: buildHash(section, ruleId) still works
// exactly as before for every existing 'reglas' deep-link caller (ruleId is
// internally folded into the fuller rulesScreen contract). A third,
// section-owned state object — eventCatalog for 'crear-evento', venueCatalog
// for 'venues-catalog', or a { ...rulesScreen-shaped } object for 'reglas' —
// is serialized when passed AND the section owns it; passing it for a
// non-owning section is a no-op.
export function buildHash(section, ruleId, sectionState) {
  const safeSection = resolveSection(section)
  const base = `#/${safeSection}`

  if (safeSection === 'reglas') {
    // sectionState (when given) is the fuller rulesScreen contract and takes
    // priority; the legacy ruleId positional arg is folded in only as its
    // `rule` key so old two-arg call sites keep working unchanged.
    const state = sectionState ? { ...sectionState } : (ruleId != null && ruleId !== '' ? { rule: ruleId } : null)
    if (state) {
      if (ruleId != null && ruleId !== '' && state.rule == null) state.rule = ruleId
      const qs = serializeParams(state, RULES_PARAM_DEFAULTS).toString()
      return qs ? `${base}?${qs}` : base
    }
    return base
  }

  if (safeSection === 'crear-evento' && sectionState) {
    const qs = serializeParams(sectionState, EVENT_CATALOG_PARAM_DEFAULTS).toString()
    return qs ? `${base}?${qs}` : base
  }

  if (safeSection === 'venues-catalog' && sectionState) {
    const qs = serializeParams(sectionState, VENUE_CATALOG_PARAM_DEFAULTS).toString()
    return qs ? `${base}?${qs}` : base
  }

  if (safeSection === 'provider' && sectionState) {
    const qs = serializeParams(sectionState, PROVIDER_PARAM_DEFAULTS).toString()
    return qs ? `${base}?${qs}` : base
  }

  return base
}

// ---------------------------------------------------------------------------
// Maps each section to the query key that holds its single "currently
// selected/open entity" (as opposed to a filter). Used by both
// buildEntityHash below (build a link to one specific entity) and
// resolveHashForSection further down (strip a stale selection when
// restoring REMEMBERED state on a bare sidebar click — see that function's
// comment for why). 'reglas' → 'rule' is included for completeness/
// consistency even though no current caller uses buildEntityHash('reglas',
// …) yet (RulesScreen's own selection goes through updateRulesScreen
// instead) — resolveHashForSection needs it regardless.
const ENTITY_SELECTION_KEY = {
  'crear-evento':   'event',
  'venues-catalog': 'venue',
  provider:         'key',
  reglas:           'rule',
}

// buildEntityHash — Loop 2 (entity navigation). A tiny convenience wrapper
// around buildHash for the one repeated, error-prone shape entity links
// actually need: "go to this section, selecting exactly this one entity,
// nothing else." Justified now (not earlier) because three call sites need
// it identically: Venue→Event, Event→Venue, Event/Provider-destination→
// Provider — each previously would have had to hand-write
// `buildHash(section, null, {[key]: id})` with the entity-key name
// (event/venue/key) memorized per section. NOT a generic entity registry —
// it has no knowledge of entity TYPES beyond this fixed mapping, and callers
// that need to preserve collection state alongside the selection (the Loop
// 1A "don't erase filters" requirement) still merge onto their own live
// state themselves (see App.jsx's navigateToEntity) rather than this helper
// reaching into other components' state.

export function buildEntityHash(section, entityId) {
  const safeSection = resolveSection(section)
  const selectionKey = ENTITY_SELECTION_KEY[safeSection]
  if (!selectionKey || entityId == null || entityId === '') return `#/${safeSection}`
  return buildHash(safeSection, null, { [selectionKey]: entityId })
}

// ---------------------------------------------------------------------------
// Sidebar navigation-state memory (nav-state loop) — sessionStorage only.
//
// Contract:
//   URL/hash        = canonical state for the CURRENT destination (unchanged
//                      from before this loop — parseHash/buildHash above).
//   sessionStorage   = last-known query string PER destination during the
//                      browser SESSION (cleared on tab close, per-tab, never
//                      synced to an account — not a saved-view feature).
//
// Restoration only happens when the sidebar is clicked into a section with
// NO explicit query string already present in the destination hash — an
// explicit deep link always wins and is never overwritten by a remembered
// state (see rememberedHashFor's caller in App.jsx's goToSection). On
// reload, the current URL is used as-is; this module is never consulted
// during the initial parseHash(window.location.hash) call.
//
// Deliberately NOT stored: which record is selected/open (event/venue/rule
// ids in the query ARE part of the remembered querystring today, same as
// every other filter key — but the actual "you're inside a detail panel"
// UI mode is not separately tracked here; it simply falls out of whichever
// query string was remembered, same as any other param).
//
// This is intentionally a single, tiny, section-id-keyed key/value store —
// not a generic app-state serialization framework. Only the section ids
// that actually own persisted query state need to call this.
const NAV_STATE_STORAGE_PREFIX = 'workbench:navstate:'

function storageAvailable() {
  try {
    return typeof window !== 'undefined' && !!window.sessionStorage
  } catch {
    return false // sessionStorage access can throw in locked-down contexts (privacy mode, iframes)
  }
}

// Remembers the given hash query string (e.g. "search=camilo&visibility=hidden")
// for `sectionId`. Called after every state-changing update on a section that
// owns persisted query state — mirrors the existing "push to URL on every
// filter change" calls already made for crear-evento.
export function rememberSectionQuery(sectionId, queryString) {
  if (!storageAvailable()) return
  try {
    window.sessionStorage.setItem(NAV_STATE_STORAGE_PREFIX + sectionId, queryString ?? '')
  } catch {
    // Storage full/unavailable — remembering state is a convenience, never
    // a hard requirement, so failures here are silently swallowed.
  }
}

// Returns the remembered query string for `sectionId`, or null if none was
// ever recorded this session. Callers combine this with the section's own
// PARAM_DEFAULTS + sanitize function to turn it back into real state, the
// same way parseHash does for a real URL query string.
export function recallSectionQuery(sectionId) {
  if (!storageAvailable()) return null
  try {
    const v = window.sessionStorage.getItem(NAV_STATE_STORAGE_PREFIX + sectionId)
    return v === null ? null : v
  } catch {
    return null
  }
}

// Sections whose query-string IS the state a sidebar click should restore.
// 'reglas' deliberately uses its fuller rulesScreen contract here (not just
// the legacy single ?rule= deep link) — sidebar restoration always operates
// on the full per-section state object.
const RESTORABLE_SECTIONS = new Set(['crear-evento', 'venues-catalog', 'reglas'])

// The actual restoration decision (nav-state loop §A/§J): given a sidebar
// navigation to `sectionId` with no explicit query string supplied by the
// caller, resolve the hash to navigate to — recalling last-known state for
// that section if any was remembered this session, otherwise the section's
// bare defaults. An explicit `explicitQueryString` (non-empty) always wins
// and is returned as-is, NEVER overwritten by a remembered state — this is
// the deep-link-precedence guarantee.
//
// Loop 2 correction: the remembered query string can carry BOTH filters
// (search/status/order/…) AND a selected-entity id (event=/venue=/rule=) —
// they share one query string, and Loop 2 now remembers state from every
// hash change (including opening one specific entity directly), not just
// in-app filter edits. A bare sidebar click restoring straight back into
// whichever entity happened to be open last is wrong — per the nav-state
// contract, "selected/open entity" is NOT list state and must not survive
// a fresh section entry (found live via Playwright: Venue A open → sidebar
// "Catálogo" → silently reopened Venue A instead of showing the list). Only
// the entity-selection key (ENTITY_SELECTION_KEY) is stripped here; every
// other remembered filter still restores normally.
export function resolveHashForSection(sectionId, explicitQueryString) {
  const safeSection = resolveSection(sectionId)
  const base = `#/${safeSection}`

  if (explicitQueryString) return `${base}?${explicitQueryString}`
  if (!RESTORABLE_SECTIONS.has(safeSection)) return base

  const recalled = recallSectionQuery(safeSection)
  if (!recalled) return base

  const selectionKey = ENTITY_SELECTION_KEY[safeSection]
  if (!selectionKey) return `${base}?${recalled}`

  const params = new URLSearchParams(recalled)
  params.delete(selectionKey)
  const qs = params.toString()
  return qs ? `${base}?${qs}` : base
}
