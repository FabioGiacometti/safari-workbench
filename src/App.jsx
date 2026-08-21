import { useState, useEffect, useCallback } from 'react'
import { authClient } from './LoginForm.jsx'
import VenueCandidates from './VenueCandidates.jsx'
import VenueCatalog from './VenueCatalog.jsx'
import VenueDiscrepancies from './VenueDiscrepancies.jsx'
import EventCatalog from './EventCatalog.jsx'
import ProviderDetail from './ProviderDetail.jsx'
import GeoEntityCombobox from './GeoEntityCombobox.jsx'
import GeoEntityCreateForm from './GeoEntityCreateForm.jsx'
import RulesScreen from './RulesScreen.jsx'
import Sidebar from './Sidebar.jsx'
import Dashboard from './Dashboard.jsx'
import { parseHash, buildHash, resolveSection, resolveHashForSection, rememberSectionQuery } from './nav-config.js'
import {
  isActionable,
  isNonActionable,
  isDiscovery,
  conflictActionability,
  unmatchedSubtype,
  editorialPriorityScore,
  conflictExplanation,
  conflictBadgeStyle,
  confidenceBand,
  conflictTrustTier,
  rawValuePatternKey,
  emptyStateGuidance,
  computeBatchEligibility,
  stringSimilarity,
  bestCandidateConfidence,
  hasNoTrustedCandidate,
  conflictVerdict,
  COPY,
} from './conflict-meta.js'

// ---------------------------------------------------------------------------
// API helpers
// ---------------------------------------------------------------------------

async function getToken() {
  const { data: { session } } = await authClient.auth.getSession()
  return session?.access_token ?? null
}

async function apiFetch(path, method = 'GET', body = undefined) {
  const token = await getToken()
  const opts = {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }
  const res = await fetch(`/api/admin/${path}`, opts)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) {
    const err = new Error(json.error ?? `HTTP ${res.status}`)
    err.status = res.status
    err.code   = json.error
    throw err
  }
  return json
}

// ---------------------------------------------------------------------------
// Module-level helpers
// ---------------------------------------------------------------------------

function clusterKey(c) { return String(c.id) }

// Groups an already-sorted conflict list by (provider, conflict_type), preserving
// the existing priority-score order within each group. Group order follows the
// order groups first appear in the input (i.e. still priority-driven overall).
function groupConflicts(list) {
  const groups = new Map()
  for (const c of list) {
    const key = rawValuePatternKey(c)
    if (!groups.has(key)) {
      groups.set(key, { key, provider: c.provider ?? '—', conflict_type: c.conflict_type ?? '—', items: [] })
    }
    groups.get(key).items.push(c)
  }
  return [...groups.values()]
}

function statusDotStyle(status, actionability) {
  if (status === 'resolution_failed')          return 'bg-red-500'
  if (status === 'in_review')                  return 'bg-blue-400'
  if (actionability === 'non_actionable')      return 'bg-gray-400'
  if (actionability === 'informational')       return 'bg-gray-300'
  if (actionability === 'discovery')           return 'bg-teal-400'
  return 'bg-yellow-400'
}

// ---------------------------------------------------------------------------
// ClusterItem — left panel row
// ---------------------------------------------------------------------------

const TIER_DOT_COLOR = {
  high:         'bg-green-500',
  medium:       'bg-yellow-500',
  low:          'bg-red-500',
  no_candidate: 'bg-gray-300',
  unknown:      'bg-gray-300',
}

function ClusterItem({ cluster, isSelected, onClick, batchMode, batchSelectable, batchEligible, batchChecked, onToggleBatch }) {
  const actionability = conflictActionability(cluster.conflict_type)
  const conf = cluster.avg_confidence != null
    ? (cluster.avg_confidence * 100).toFixed(0) + '%'
    : '—'
  const subtype = cluster.conflict_type === 'UNMATCHED' ? unmatchedSubtype(cluster) : null
  const tier = conflictTrustTier(cluster)

  return (
    // div[role=button] rather than <button>: the batch-mode checkbox is a
    // descendant, and interactive content inside a <button> is invalid HTML —
    // several browsers render such checkboxes unclickable.
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={e => { if (e.key === 'Enter') onClick() }}
      className={[
        'w-full text-left px-4 py-3 border-b border-gray-200 cursor-pointer',
        'hover:bg-gray-50 transition-colors',
        isSelected ? 'bg-blue-50 border-l-2 border-l-blue-500' : 'border-l-2 border-l-transparent',
        actionability === 'non_actionable' ? 'opacity-60' : '',
      ].join(' ')}
    >
      <div className="flex items-center gap-2 mb-1">
        {batchMode && (
          batchSelectable ? (
            <input
              type="checkbox"
              checked={batchChecked}
              onClick={e => e.stopPropagation()}
              onChange={e => onToggleBatch?.(cluster.id, e.target.checked)}
              title={batchEligible
                ? 'Verificado — el candidato coincide con los eventos'
                : 'Sin verificación automática — se usará el candidato principal; revisá antes de confirmar'}
              className={`flex-shrink-0 ${batchEligible ? '' : 'accent-amber-500'}`}
            />
          ) : (
            <span
              className="w-3 h-3 flex-shrink-0 rounded-sm border border-gray-300 bg-gray-100"
              title="Sin candidato — no se puede resolver en lote"
            />
          )
        )}
        <span
          className={`w-2 h-2 rounded-full flex-shrink-0 ${TIER_DOT_COLOR[tier]}`}
          title={`trust tier: ${tier}`}
        />
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${statusDotStyle(cluster.status, actionability)}`} />
        <span className="text-gray-900 font-semibold truncate">
          {cluster.raw_value
            ? cluster.raw_value
            : <span className="italic text-gray-400 font-normal">(empty)</span>
          }
        </span>
        <span className="ml-auto text-xs text-gray-400 flex-shrink-0">{conf}</span>
      </div>
      <div className="flex items-center gap-2 pl-4 flex-wrap">
        <span className="text-xs text-gray-500">{cluster.provider}</span>
        <span className="text-xs text-gray-300">·</span>
        <span className="text-xs text-gray-500">{cluster.affected_count} events</span>
        {cluster.status === 'resolution_failed' && (
          <span className="text-xs px-1.5 py-0.5 rounded bg-red-100 text-red-700 border border-red-300 font-semibold">
            failed
          </span>
        )}
        {cluster.status === 'in_review' && (
          <span className="text-xs px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-300">
            in review
          </span>
        )}
        {cluster.conflict_type && (
          <span className={`text-xs px-1.5 py-0.5 rounded ${conflictBadgeStyle(cluster.conflict_type)}`}>
            {subtype ?? cluster.conflict_type}
          </span>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Stat
// ---------------------------------------------------------------------------

function Stat({ label, value }) {
  return (
    <div className="bg-white rounded px-3 py-2 border border-gray-200">
      <p className="text-xs text-gray-400 mb-1">{label}</p>
      <p className="text-sm text-gray-900 break-all">{value}</p>
    </div>
  )
}

// ---------------------------------------------------------------------------
// WhySection — explainability panel
// ---------------------------------------------------------------------------

function WhySection({ cluster }) {
  const { reason, detail, signals } = conflictExplanation(cluster)
  const subtype = cluster.conflict_type === 'UNMATCHED' ? unmatchedSubtype(cluster) : null

  return (
    <div className="mb-6 rounded border border-gray-100 bg-white px-4 py-3">
      <h2 className="text-xs text-gray-400 uppercase tracking-widest mb-2.5">Why</h2>
      <div className="space-y-1.5">
        <Row label="reason" value={reason} />
        {subtype && <Row label="subtype" value={subtype} mono />}
        {signals.length > 0 && <Row label="signals" value={signals.join(' · ')} muted />}
      </div>
      {detail && (
        <p className="text-xs text-gray-400 mt-2 border-t border-gray-100 pt-2">{detail}</p>
      )}
    </div>
  )
}

function Row({ label, value, mono, muted }) {
  return (
    <div className="flex gap-2">
      <span className="text-xs text-gray-400 w-14 flex-shrink-0">{label}</span>
      <span className={`text-xs ${mono ? 'font-mono' : ''} ${muted ? 'text-gray-500' : 'text-gray-700'}`}>
        {value}
      </span>
    </div>
  )
}

// ---------------------------------------------------------------------------
// NonActionableNotice — replaces rule-creation UI for system failures
// ---------------------------------------------------------------------------

const NON_ACTIONABLE_NOTICES = {
  EXTRACTION_FAILURE: {
    title: 'Extraction failure',
    body:  'raw_location and venue_hint are both empty. A canonical rule with match_raw_location="" would ' +
           'silently capture all future empty-location events from this provider.',
    hint:  'Fix options: (1) improve the normalizer to recover city from event title, ' +
           '(2) mark as Provider bug if this provider consistently omits location.',
  },
  PROVIDER_PARSER_FAILURE: {
    title: 'Parser failure',
    body:  'The normalizer encountered a structured field it could not parse. This is a code bug, not an editorial conflict.',
    hint:  'Fix by updating the provider normalizer to handle this format.',
  },
  NO_LOCATION_SIGNAL: {
    title: 'No location signal',
    body:  'Location fields are present but carry placeholder content (e.g. "N/A", "—"). No geographic data is available.',
    hint:  'Add the pattern to the normalizer filter list.',
  },
  PROVIDER_NOISE: {
    title: 'Provider noise',
    body:  'raw_location matches a known non-geographic pattern (online, TBD, por confirmar, etc.).',
    hint:  'This is handled automatically by the conflict engine. No rule needed.',
  },
}

function NonActionableNotice({ conflictType }) {
  const n = NON_ACTIONABLE_NOTICES[conflictType] ?? {
    title: 'System failure',
    body:  'This conflict type is not editorially actionable.',
    hint:  '',
  }
  return (
    <div className="mb-6 rounded border border-gray-300 bg-gray-50 px-4 py-3">
      <p className="text-xs font-semibold text-gray-700 mb-1">{n.title}</p>
      <p className="text-xs text-gray-500">{n.body}</p>
      {n.hint && <p className="text-xs text-gray-400 mt-1.5">{n.hint}</p>}
    </div>
  )
}

// ---------------------------------------------------------------------------
// CandidateCard
// ---------------------------------------------------------------------------

function CandidateCard({ candidate, isSelected, onSelect }) {
  const band = confidenceBand(candidate.confidence)
  const bandColor = {
    high:    'border-green-300 bg-green-50',
    medium:  'border-yellow-300 bg-yellow-50',
    low:     'border-red-300 bg-red-50',
    unknown: 'border-gray-200 bg-white',
  }[band.band]
  const labelColor = {
    high:    'text-green-700',
    medium:  'text-yellow-700',
    low:     'text-red-700',
    unknown: 'text-gray-500',
  }[band.band]

  return (
    <button
      data-testid={`candidate-card-${candidate.id}`}
      aria-pressed={isSelected}
      onClick={() => onSelect(isSelected ? null : candidate.id)}
      className={[
        'w-full text-left px-3 py-2.5 rounded border-2 transition-colors',
        isSelected
          ? 'border-blue-500 bg-blue-50'
          : `${bandColor} hover:border-blue-300`,
      ].join(' ')}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-gray-900">{candidate.display_name}</span>
        <span className={`text-xs font-medium ${labelColor}`}>{band.label}</span>
      </div>
      <div className="flex items-center gap-2 mt-0.5">
        <span className="text-xs text-gray-500">{candidate.level}</span>
        {candidate.source && (
          <span className="text-xs text-gray-400">· {candidate.source}</span>
        )}
        <span className="text-xs text-gray-400 ml-auto">{(candidate.confidence * 100).toFixed(0)}%</span>
      </div>
    </button>
  )
}

// ---------------------------------------------------------------------------
// ConflictResolutionPanel
// ---------------------------------------------------------------------------

function ConflictResolutionPanel({
  cluster, candidates, selectedEntityId, setSelectedEntityId,
  scopeGlobal, setScopeGlobal, lowConfAcknowledged, setLowConfAcknowledged,
  opStatus, onCreateRule, apiFetchFn,
}) {
  // A manually created entity (via GeoEntityCreateForm) isn't in `candidates`
  // or GeoEntityCombobox's search results, so lookups by id would otherwise
  // silently fail — track it here so selectedCandidate/GeoEntityCombobox both
  // resolve it correctly once selected.
  const [manualEntity, setManualEntity] = useState(null)
  const lookupPool = manualEntity ? [...candidates, manualEntity] : candidates

  const selectedCandidate = lookupPool.find(c => c.id === selectedEntityId) ?? null
  const isLowConf = selectedCandidate != null && selectedCandidate.confidence < 0.65
  const showNameMismatch = selectedCandidate != null && cluster.raw_value &&
    stringSimilarity(cluster.raw_value, selectedCandidate.display_name) < 0.4
  const canAct = !!selectedEntityId && (!isLowConf || lowConfAcknowledged) && opStatus !== 'loading'

  const primaryLabel = scopeGlobal
    ? COPY.createGlobalRule
    : COPY.confirmAndRemember(cluster.provider)

  return (
    <div className="mb-6" data-testid="conflict-resolution-panel">

      {/* State A: no candidates — search directly */}
      {candidates.length === 0 && (() => {
        const guidance = emptyStateGuidance(cluster)
        const guidanceText = guidance === 'likely_new_place' ? COPY.emptyStateNewPlace
                           : guidance === 'likely_noise'      ? COPY.emptyStateNoise
                           : COPY.noCandidatesDetail
        return (
          <div className="mb-4">
            <p className="text-xs text-gray-500 mb-1 font-semibold">{COPY.noCandidates}</p>
            <p className="text-xs text-gray-400 mb-2">{guidanceText}</p>
            <GeoEntityCombobox
              apiFetch={apiFetchFn}
              candidates={manualEntity ? [manualEntity] : []}
              value={selectedEntityId}
              onChange={setSelectedEntityId}
              disabled={opStatus === 'loading'}
              data-testid="geo-entity-combobox"
            />

            {/* No result for this search — offer to create a new entity.
                Advisory only: both this and the Ignorar action below always
                remain available regardless of the guidance heuristic. */}
            <details className="mt-2" open={guidance === 'likely_new_place'}>
              <summary className="text-xs text-blue-600 cursor-pointer select-none hover:underline">
                {COPY.createNewEntity}
              </summary>
              <div className="mt-2">
                <GeoEntityCreateForm
                  apiFetch={apiFetchFn}
                  initialValues={{ display_name: cluster.raw_value ?? '' }}
                  onCreated={(entity) => { setManualEntity(entity); setSelectedEntityId(entity.id) }}
                  onCancel={() => {}}
                />
              </div>
            </details>

            {guidance === 'likely_noise' && (
              <p className="text-xs text-gray-400 mt-2 italic">
                Si no es un dato geográfico real, usá "{COPY.dismiss}" más abajo en lugar de crear una entidad.
              </p>
            )}
          </div>
        )
      })()}

      {/* State B/C: 1+ candidates */}
      {candidates.length > 0 && (() => {
        const noTrusted = hasNoTrustedCandidate(cluster)
        return (
        <div className="mb-4">
          {noTrusted && (
            <div className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2" data-testid="no-trusted-candidate-banner">
              <p className="text-xs font-semibold text-red-700 mb-1">{COPY.noTrustedCandidate}</p>
              <p className="text-xs text-red-600">{COPY.noTrustedCandidateDetail}</p>
            </div>
          )}

          <p className="text-xs text-gray-400 uppercase tracking-widest mb-2">
            {noTrusted
              ? 'Candidatos débiles (no recomendados)'
              : candidates.length === 1 ? COPY.suggestedCandidate : COPY.multipleCandidates}
          </p>
          <div className={`space-y-2 ${noTrusted ? 'opacity-60' : ''}`} data-testid="candidate-list">
            {candidates.map(c => (
              <CandidateCard
                key={c.id}
                candidate={c}
                isSelected={selectedEntityId === c.id}
                onSelect={setSelectedEntityId}
              />
            ))}
          </div>

          {/* Search for a different entity */}
          <details className="mt-3" open={noTrusted}>
            <summary className="text-xs text-blue-600 cursor-pointer select-none hover:underline">
              {COPY.searchOther}
            </summary>
            <div className="mt-2">
              <GeoEntityCombobox
                apiFetch={apiFetchFn}
                candidates={manualEntity ? [manualEntity] : []}
                value={selectedEntityId}
                onChange={setSelectedEntityId}
                disabled={opStatus === 'loading'}
                data-testid="geo-entity-combobox-alt"
              />
            </div>
          </details>

          {/* No result found here either — offer to create a new entity */}
          <details className="mt-2" open={noTrusted}>
            <summary className="text-xs text-blue-600 cursor-pointer select-none hover:underline">
              {COPY.createNewEntity}
            </summary>
            <div className="mt-2">
              <GeoEntityCreateForm
                apiFetch={apiFetchFn}
                initialValues={{ display_name: cluster.raw_value ?? '' }}
                onCreated={(entity) => { setManualEntity(entity); setSelectedEntityId(entity.id) }}
                onCancel={() => {}}
              />
            </div>
          </details>

          {/* None of these */}
          {selectedEntityId && candidates.every(c => c.id !== selectedEntityId) && (
            <p className="mt-1 text-xs text-gray-400">Usando entidad seleccionada manualmente.</p>
          )}
        </div>
        )
      })()}

      {/* Low-confidence acknowledgment */}
      {isLowConf && !lowConfAcknowledged && (
        <div className="mb-3 rounded border border-red-200 bg-red-50 px-3 py-2" data-testid="low-conf-warning">
          <p className="text-xs text-red-700 mb-2">{COPY.lowConfAck}</p>
          <button
            onClick={() => setLowConfAcknowledged(true)}
            className="text-xs px-2 py-1 rounded border border-red-300 bg-white text-red-700 hover:bg-red-50"
          >
            Entendido — continuar
          </button>
        </div>
      )}

      {/* Name mismatch warning */}
      {showNameMismatch && (
        <div className="mb-3 rounded border border-orange-200 bg-orange-50 px-3 py-2" data-testid="name-mismatch-warning">
          <p className="text-xs text-orange-700">
            {COPY.nameMismatchWarning(cluster.raw_value, selectedCandidate.display_name)}
          </p>
        </div>
      )}

      {/* Consequence summary */}
      {selectedEntityId && (
        <div className="mb-4 rounded border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 space-y-1" data-testid="consequence-summary">
          <p>
            {scopeGlobal
              ? COPY.consequenceGlobal(cluster.raw_value, selectedCandidate?.display_name ?? selectedEntityId)
              : COPY.consequenceProvider(cluster.raw_value, selectedCandidate?.display_name ?? selectedEntityId, cluster.provider)
            }
          </p>
          <p className="text-gray-400">{COPY.consequenceNoRewrite}</p>
        </div>
      )}

      {/* Scope: provider (default) vs global (advanced) */}
      <div className="mb-3">
        <label className="flex items-start gap-2 cursor-pointer mb-2">
          <input
            type="radio"
            name={`scope-${cluster.id}`}
            checked={!scopeGlobal}
            onChange={() => setScopeGlobal(false)}
            className="mt-0.5"
            data-testid="scope-provider"
          />
          <span className="text-xs text-gray-700">
            <span className="font-medium">{COPY.scopeProvider(cluster.provider)}</span>
            <span className="block text-gray-400 mt-0.5">{COPY.scopeProviderDetail(cluster.provider, cluster.raw_value)}</span>
          </span>
        </label>

        <details>
          <summary className="text-xs text-gray-500 cursor-pointer select-none hover:underline ml-1">
            Opciones avanzadas
          </summary>
          <label className="flex items-start gap-2 cursor-pointer mt-2 ml-1" data-testid="scope-global-label">
            <input
              type="radio"
              name={`scope-${cluster.id}`}
              checked={scopeGlobal}
              onChange={() => setScopeGlobal(true)}
              className="mt-0.5"
              data-testid="scope-global"
            />
            <span className="text-xs text-gray-700">
              <span className="font-medium">{COPY.scopeGlobal}</span>
              <span className="block text-gray-400 mt-0.5">{COPY.scopeGlobalDetail(cluster.raw_value)}</span>
            </span>
          </label>
          {scopeGlobal && (
            <p className="mt-1 ml-6 text-xs text-orange-600 font-medium" data-testid="global-scope-warning">
              {COPY.scopeGlobalWarning}
            </p>
          )}
        </details>
      </div>

      {/* Primary action */}
      <button
        data-testid="primary-action"
        onClick={onCreateRule}
        disabled={!canAct}
        className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-sm font-medium rounded transition-colors"
      >
        {opStatus === 'loading' ? COPY.loading : primaryLabel}
      </button>
    </div>
  )
}

// ---------------------------------------------------------------------------
// ClusterDetail — right panel
// ---------------------------------------------------------------------------

function ClusterDetail({ cluster, events, eventsLoading, geoEntities, ruleHistory, ruleHistoryLoading, onAction, onRefreshRuleHistory, apiFetchFn, onNavigateToRule }) {
  const [selectedEntityId, setSelectedEntityId]   = useState(null)
  const [scopeGlobal, setScopeGlobal]             = useState(false)
  const [opStatus, setOpStatus]                   = useState(null)
  const [opMsg, setOpMsg]                         = useState('')
  const [lowConfAcknowledged, setLowConfAcknowledged] = useState(false)
  const [lastRuleId, setLastRuleId]               = useState(null)
  const [discoveryApproved, setDiscoveryApproved] = useState(false)

  useEffect(() => {
    setSelectedEntityId(null)
    setScopeGlobal(false)
    setOpStatus(null)
    setOpMsg('')
    setLowConfAcknowledged(false)
    setLastRuleId(null)
    setDiscoveryApproved(false)
  }, [cluster.id])

  const candidates    = cluster.candidate_entities ?? []
  const actionability = conflictActionability(cluster.conflict_type)
  const canCreateRule = actionability === 'actionable' && !!cluster.raw_value
  const isVenueWithoutGeo = cluster.conflict_type === 'VENUE_WITHOUT_GEO'
  const isGeoDiscovery    = cluster.conflict_type === 'GEO_ENTITY_DISCOVERY'
  const venueCandidate    = isVenueWithoutGeo ? (candidates[0] ?? null) : null
  // Stale state: venue was already resolved (geo_entity_id set on venue) but the pipeline
  // upsert overwrote conflict status back to resolution_failed. Detected when the conflict
  // row carries resolved_geo_entity_id — meaning the RPC ran successfully before — while
  // status is still open/in_review/resolution_failed. The operator should reconcile, not
  // repeat the geographic selection.
  const isVenueGeoAlreadyResolved = isVenueWithoutGeo &&
    !!cluster.resolved_geo_entity_id &&
    ['open', 'in_review', 'resolution_failed'].includes(cluster.status)

  async function handleCreateRule() {
    if (!selectedEntityId || !canCreateRule) return
    const providerScope = scopeGlobal ? '' : cluster.provider
    setOpStatus('loading')
    try {
      const json = await apiFetch(`conflicts/${cluster.id}/resolve-rule`, 'POST', {
        geo_entity_id:  selectedEntityId,
        provider_scope: providerScope,
      })
      // Handler returns { ok, conflict_id, result: { ok, status, rule_id, geo_entity_id } }
      const ruleId = json?.result?.rule_id ?? null
      const scope  = scopeGlobal ? 'global' : 'provider'
      setOpStatus('done')
      setOpMsg(COPY.ruleCreated(ruleId ?? '—', scope, cluster.provider))
      setLastRuleId(ruleId)
      onRefreshRuleHistory()
      setTimeout(() => onAction('refresh'), 1500)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'wrong_conflict_type' ? 'this conflict type does not support rule creation'
             : err.code === 'no_rule_possible'    ? 'conflict has no raw_value'
             : err.code === 'not_found'           ? 'conflict or geo entity not found'
             : err.message)
    }
  }

  async function handleVenueGeoFix() {
    if (!selectedEntityId) return
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/resolve-venue-geo`, 'POST', {
        geo_entity_id: selectedEntityId,
      })
      setOpStatus('done')
      setOpMsg('La entidad geográfica quedó asociada al local.')
      setTimeout(() => onAction('refresh'), 1500)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'venue_not_found' ? 'No se pudo identificar el local desde los datos del conflicto.'
             : err.code === 'not_found'       ? 'No se encontró el conflicto o la entidad geográfica.'
             : err.message)
    }
  }

  async function handleReconcile() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/reconcile`, 'POST', {})
      setOpStatus('done')
      setOpMsg('Conflicto sincronizado. El local ya tenía la entidad geográfica asignada.')
      setTimeout(() => onAction('refresh'), 1500)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'venue_geo_not_yet_set' ? 'El local aún no tiene entidad geográfica asignada. Use la selección manual.'
             : err.code === 'venue_not_found'        ? 'No se pudo identificar el local desde los datos del conflicto.'
             : err.message)
    }
  }

  async function handleDiscoveryApprove() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/resolve-discovery`, 'POST', { action: 'approve' })
      setOpStatus('done')
      setOpMsg('candidate approved — create the geo entity below to complete resolution')
      setDiscoveryApproved(true)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'no_discovery_candidate' ? 'no pending discovery candidate found'
             : err.message)
    }
  }

  async function handleDiscoveryReject() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/resolve-discovery`, 'POST', { action: 'reject' })
      setOpStatus('done')
      setOpMsg('candidate rejected and conflict dismissed')
      setTimeout(() => onAction('refresh'), 1000)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'no_discovery_candidate' ? 'no pending discovery candidate found'
             : err.message)
    }
  }

  async function handleInReview() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/in-review`, 'POST')
      setOpStatus('done')
      setOpMsg('marked in review')
      setTimeout(() => onAction('refresh'), 1000)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.code === 'invalid_transition' ? 'conflict is already in review' : err.message)
    }
  }

  async function handleProviderBug() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/provider-bug`, 'POST')
      setOpStatus('done')
      setOpMsg('marked provider bug')
      setTimeout(() => onAction('refresh'), 1000)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.message)
    }
  }

  async function handleDismiss() {
    setOpStatus('loading')
    try {
      await apiFetch(`conflicts/${cluster.id}/dismiss`, 'POST')
      setOpStatus('done')
      setOpMsg('dismissed')
      setTimeout(() => onAction('refresh'), 1000)
    } catch (err) {
      setOpStatus('error')
      setOpMsg(err.message)
    }
  }

  return (
    <div className="p-6 max-w-2xl">

      {/* Header */}
      <div className="flex items-start gap-3 mb-6">
        <div className="flex-1">
          <div className="flex items-center gap-3 mb-1 flex-wrap">
            <h1 className="text-xl font-bold text-gray-900">
              {cluster.raw_value || <span className="italic text-gray-400 font-normal">(empty raw_value)</span>}
            </h1>
            {cluster.status === 'resolution_failed' && (
              <span className="text-xs px-2 py-0.5 rounded bg-red-100 text-red-700 border border-red-300 font-bold">
                RESOLUTION FAILED
              </span>
            )}
            {cluster.status === 'in_review' && (
              <span className="text-xs px-2 py-0.5 rounded bg-blue-100 text-blue-700 border border-blue-300">
                in review
              </span>
            )}
            {cluster.conflict_type && (
              <span className={`text-xs px-2 py-0.5 rounded ${conflictBadgeStyle(cluster.conflict_type)}`}>
                {cluster.conflict_type === 'UNMATCHED'
                  ? unmatchedSubtype(cluster)
                  : cluster.conflict_type
                }
              </span>
            )}
            {actionability === 'non_actionable' && (
              <span className="text-xs px-2 py-0.5 rounded bg-gray-100 text-gray-500 border border-gray-300">
                non-actionable
              </span>
            )}
          </div>
          <p className="text-sm text-gray-500">
            {cluster.provider} · {cluster.affected_count} affected events · {cluster.resolution_mode}
          </p>
        </div>
      </div>

      {/* Verdict — one synthesized line stating what the screen concluded */}
      <div className="mb-4 rounded border border-blue-100 bg-blue-50 px-3 py-2">
        <p className="text-sm text-blue-900 font-medium">{conflictVerdict(cluster)}</p>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-3 mb-6">
        <Stat label="best candidate match" value={
          bestCandidateConfidence(cluster) != null
            ? (bestCandidateConfidence(cluster) * 100).toFixed(0) + '%'
            : '—'
        } />
        <Stat label="candidates" value={String(cluster.candidate_count ?? 0)} />
        <Stat label="pipeline extraction confidence" value={
          cluster.avg_confidence != null
            ? (cluster.avg_confidence * 100).toFixed(1) + '%'
            : '—'
        } />
      </div>

      {/* Why — always shown */}
      <WhySection cluster={cluster} />

      {/* Non-actionable notice */}
      {isNonActionable(cluster.conflict_type) && (
        <NonActionableNotice conflictType={cluster.conflict_type} />
      )}

      {/* VENUE_WITHOUT_GEO — stale state: venue already resolved, conflict status out of sync */}
      {isVenueWithoutGeo && isVenueGeoAlreadyResolved && (
        <div className="mb-6 rounded border border-green-200 bg-green-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-800 mb-1">
            Este conflicto ya está resuelto en el catálogo
          </h2>
          <p className="text-xs text-gray-600 mb-3">
            El local ya está asociado con{' '}
            <span className="font-medium">{cluster.resolved_geo_entity_id}</span>.
            El estado del conflicto quedó desactualizado por una re-evaluación del pipeline
            y puede sincronizarse sin volver a elegir una ciudad.
          </p>
          {cluster.resolved_by && (
            <p className="text-xs text-gray-400 mb-3">
              Resuelto originalmente por {cluster.resolved_by}
              {cluster.resolved_at ? ` el ${new Date(cluster.resolved_at).toLocaleString('es-AR')}` : ''}.
            </p>
          )}
          <button
            onClick={handleReconcile}
            disabled={opStatus === 'loading' || opStatus === 'done'}
            className="px-3 py-1.5 bg-green-600 hover:bg-green-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs rounded transition-colors"
          >
            {opStatus === 'loading' ? '…' : 'Sincronizar estado del conflicto'}
          </button>
        </div>
      )}

      {/* VENUE_WITHOUT_GEO — normal state: attach geo entity to venue */}
      {isVenueWithoutGeo && !isVenueGeoAlreadyResolved && (
        <div className="mb-6 rounded border border-yellow-200 bg-yellow-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-gray-800 mb-1">
            Local sin ciudad canónica asociada
          </h2>
          <p className="text-xs text-gray-600 mb-3">
            Este local fue identificado, pero todavía no está vinculado a una entidad
            geográfica canónica. Las coordenadas y la ciudad escrita no reemplazan esta
            asociación. Al confirmar, se actualiza el catálogo de locales; los eventos
            existentes no se reescriben directamente, pero las próximas resoluciones del
            sistema usarán la entidad confirmada.
          </p>

          {venueCandidate && (
            <div className="mb-3 text-xs text-gray-700">
              <span className="text-gray-400 mr-1">Local:</span>
              <span className="font-medium">{venueCandidate.display_name}</span>
            </div>
          )}

          <label className="block text-xs text-gray-500 mb-1">
            Buscar ciudad o región
          </label>
          <GeoEntityCombobox
            apiFetch={apiFetchFn}
            candidates={[]}
            value={selectedEntityId}
            onChange={setSelectedEntityId}
            disabled={opStatus === 'loading'}
            data-testid="venue-without-geo-combobox"
          />

          <button
            onClick={handleVenueGeoFix}
            disabled={!selectedEntityId || opStatus === 'loading'}
            className="mt-3 px-3 py-1.5 bg-yellow-600 hover:bg-yellow-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs rounded transition-colors"
          >
            {opStatus === 'loading' ? '…' : 'Confirmar asociación geográfica'}
          </button>
        </div>
      )}

      {/* GEO_ENTITY_DISCOVERY — review and approve/reject proposed entity */}
      {isGeoDiscovery && (
        <div className="mb-6 rounded border border-teal-200 bg-teal-50 px-4 py-3">
          <h2 className="text-xs text-gray-400 uppercase tracking-widest mb-2">Discovery context</h2>
          {cluster.discovery_hints && (
            <div className="space-y-1 mb-3">
              {cluster.discovery_hints.city_name && (
                <Row label="city" value={cluster.discovery_hints.city_name} />
              )}
              {cluster.discovery_hints.state_name && (
                <Row label="state" value={cluster.discovery_hints.state_name} />
              )}
              {cluster.discovery_hints.country_code && (
                <Row label="country"
                  value={`${cluster.discovery_hints.country_code.toUpperCase()} (${Math.round((cluster.discovery_hints.country_confidence ?? 0) * 100)}% confidence)`}
                />
              )}
            </div>
          )}
          <p className="text-xs text-gray-400 mb-3">
            Review the proposed entity. Approve to queue it for geo_entities creation, or reject to dismiss.
          </p>
          <div className="flex gap-2">
            <button
              onClick={handleDiscoveryApprove}
              disabled={opStatus === 'loading'}
              className="px-3 py-1.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-40 text-white text-xs rounded transition-colors"
            >
              {opStatus === 'loading' ? '…' : 'Approve proposal'}
            </button>
            <button
              onClick={handleDiscoveryReject}
              disabled={opStatus === 'loading'}
              className="px-3 py-1.5 bg-white hover:bg-gray-50 disabled:opacity-40 text-gray-600 text-xs rounded border border-gray-300 transition-colors"
            >
              Reject
            </button>
          </div>

          {/* Candidate approved — close the loop by creating the geo_entities row
              directly (previously a dead end: approval only flipped a
              geo_entity_candidates status with no follow-up path). */}
          {discoveryApproved && (
            <div className="mt-3">
              <GeoEntityCreateForm
                apiFetch={apiFetchFn}
                initialValues={{
                  display_name: cluster.discovery_hints?.city_name ?? cluster.raw_value ?? '',
                  country_code: cluster.discovery_hints?.country_code ?? '',
                  region:       cluster.discovery_hints?.state_name ?? '',
                }}
                onCreated={() => {
                  setOpMsg('geo entity created — conflict fully resolved')
                  setTimeout(() => onAction('refresh'), 1000)
                }}
                onCancel={() => setDiscoveryApproved(false)}
              />
            </div>
          )}
        </div>
      )}

      {/* Conflict resolution panel — only for actionable types */}
      {actionability === 'actionable' && canCreateRule && (
        <ConflictResolutionPanel
          cluster={cluster}
          candidates={candidates}
          selectedEntityId={selectedEntityId}
          setSelectedEntityId={setSelectedEntityId}
          scopeGlobal={scopeGlobal}
          setScopeGlobal={setScopeGlobal}
          lowConfAcknowledged={lowConfAcknowledged}
          setLowConfAcknowledged={setLowConfAcknowledged}
          opStatus={opStatus}
          onCreateRule={handleCreateRule}
          apiFetchFn={apiFetchFn}
        />
      )}

      {/* Sample events */}
      <div className="mb-6">
        <h2 className="text-xs text-gray-400 uppercase tracking-widest mb-3">Sample events</h2>
        {eventsLoading ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : events.length === 0 ? (
          <p className="text-sm text-gray-400">No sample events found.</p>
        ) : (
          <div className="space-y-2">
            {events.map((e, i) => (
              <div key={i} className="bg-white rounded px-3 py-2 border border-gray-200">
                <p className="text-sm text-gray-900">{e.title}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {e.venue_name}
                  {e.city ? <span className="text-gray-400"> · {e.city}</span> : null}
                  <span className="text-gray-300"> · conf {((e.geo_confidence ?? 0) * 100).toFixed(0)}%</span>
                  <span className="text-gray-300"> · {e.geo_source}</span>
                </p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Secondary actions */}
      <div className="border-t border-gray-200 pt-4 mb-6">
        <div className="flex gap-2 flex-wrap">
          <button
            data-testid="action-in-review"
            onClick={handleInReview}
            disabled={opStatus === 'loading' || cluster.status === 'in_review'}
            className="px-3 py-1.5 bg-white hover:bg-blue-50 disabled:opacity-40 text-blue-600 text-xs rounded border border-blue-300 transition-colors"
          >
            {COPY.markInReview}
          </button>
          <button
            data-testid="action-provider-bug"
            onClick={handleProviderBug}
            disabled={opStatus === 'loading'}
            className="px-3 py-1.5 bg-white hover:bg-gray-50 disabled:opacity-40 text-gray-600 text-xs rounded border border-gray-300 transition-colors"
          >
            {COPY.providerBug}
          </button>
          <button
            data-testid="action-dismiss"
            onClick={handleDismiss}
            disabled={opStatus === 'loading'}
            className="px-3 py-1.5 bg-white hover:bg-gray-50 disabled:opacity-40 text-gray-600 text-xs rounded border border-gray-300 transition-colors"
          >
            {COPY.dismiss}
          </button>
        </div>

        {opMsg && (
          <p className={`mt-2 text-xs ${opStatus === 'error' ? 'text-red-600' : 'text-gray-500'}`} data-testid="op-message">
            {opMsg}
          </p>
        )}
        {lastRuleId && onNavigateToRule && (
          <button
            onClick={() => onNavigateToRule(lastRuleId)}
            className="mt-1 text-xs text-blue-600 underline hover:text-blue-800"
            data-testid="view-rule-link"
          >
            Ver regla #{lastRuleId} →
          </button>
        )}
      </div>

      {/* Rule history */}
      <div className="border-t border-gray-200 pt-4">
        <h2 className="text-xs text-gray-400 uppercase tracking-widest mb-3">Rule history</h2>
        {ruleHistoryLoading ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : ruleHistory.length === 0 ? (
          <p className="text-sm text-gray-400">
            No rules for "{cluster.raw_value || '(empty)'}".
          </p>
        ) : (
          <div className="space-y-2">
            {ruleHistory.map(r => (
              <div key={r.id} className="bg-white rounded px-3 py-2 border border-gray-200">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono text-gray-700">{r.geo_entity_id ?? '—'}</span>
                  <span className="text-xs text-gray-400">
                    {r.match_provider === '' ? 'global' : `provider=${r.match_provider}`}
                  </span>
                  <span className="text-xs text-gray-300">·</span>
                  <span className="text-xs text-gray-400">{r.type}</span>
                  <span className="ml-auto text-xs text-gray-300">
                    {r.created_at ? new Date(r.created_at).toLocaleDateString() : '—'}
                  </span>
                </div>
                {r.notes && <p className="text-xs text-gray-400 mt-0.5 italic">{r.notes}</p>}
              </div>
            ))}
          </div>
        )}
      </div>

    </div>
  )
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function App({ session, onSignOut }) {
  // Navigation state is seeded from the URL hash on first render so a
  // refresh (or a pasted/bookmarked link) restores the same section — see
  // src/nav-config.js for the parse/serialize contract. Invalid or missing
  // hashes resolve to the Dashboard.
  const initialNav = parseHash(typeof window !== 'undefined' ? window.location.hash : '')
  const [activeSection, setActiveSectionState]     = useState(initialNav.section)
  const [eventCatalogState, setEventCatalogState]   = useState(initialNav.eventCatalog)
  const [eventCatalogVenueLabel, setEventCatalogVenueLabel] = useState(null)
  // Nav-state loop — Venue Catalog and Canonical Rules are now URL-controlled
  // the same way Events already was, so their state can be remembered/
  // restored across sidebar navigation (see nav-config.js's
  // resolveHashForSection/rememberSectionQuery).
  const [venueCatalogState, setVenueCatalogState]   = useState(initialNav.venueCatalog)
  const [rulesScreenState, setRulesScreenState]     = useState(initialNav.rulesScreen)
  // Loop 2 (entity navigation) — the minimal Provider destination's whole
  // state is just the selected provider key.
  const [providerRouteState, setProviderRouteState] = useState(initialNav.providerRoute)
  const [collapsed, setCollapsed]                   = useState(false)
  const [conflicts, setConflicts]                   = useState([])
  const [selected, setSelected]                     = useState(null)
  const [sampleEvents, setSampleEvents]             = useState([])
  const [geoEntities, setGeoEntities]               = useState([])
  const [ruleHistory, setRuleHistory]               = useState([])
  const [loading, setLoading]                       = useState(true)
  const [refreshing, setRefreshing]                 = useState(false)
  const [eventsLoading, setEventsLoading]           = useState(false)
  const [ruleHistoryLoading, setRuleHistoryLoading] = useState(false)
  const [error, setError]                           = useState(null)
  const [trustFilter, setTrustFilter]               = useState('all')
  const [groupByPattern, setGroupByPattern]         = useState(false)
  const [batchMode, setBatchMode]                   = useState(false)
  const [batchEligibility, setBatchEligibility]     = useState(new Map()) // conflict.id -> {eligible, signals}
  const [batchSelectedIds, setBatchSelectedIds]     = useState(new Set())
  const [batchOpStatus, setBatchOpStatus]           = useState(new Map()) // conflict.id -> 'pending'|'ok'|'error'
  const [batchRunning, setBatchRunning]             = useState(false)
  const [batchSummary, setBatchSummary]             = useState(null)

  // Derived counts for header
  const actionableCount    = conflicts.filter(c => isActionable(c.conflict_type)).length
  const discoveryCount     = conflicts.filter(c => isDiscovery(c.conflict_type)).length
  const nonActionableCount = conflicts.filter(c => isNonActionable(c.conflict_type)).length

  // Trust-tier filter — derived, not stored, so it never drifts from `conflicts`
  const visibleConflicts = trustFilter === 'all'
    ? conflicts
    : conflicts.filter(c => conflictTrustTier(c) === trustFilter)

  const tierCounts = {
    high:         conflicts.filter(c => conflictTrustTier(c) === 'high').length,
    medium:       conflicts.filter(c => conflictTrustTier(c) === 'medium').length,
    low:          conflicts.filter(c => conflictTrustTier(c) === 'low').length,
    no_candidate: conflicts.filter(c => conflictTrustTier(c) === 'no_candidate').length,
  }

  // Batch mode: compute eligibility for the currently-visible high-tier rows
  // only (bounded — a handful of conflicts, not all of `conflicts`). Fetches
  // each conflict's sample events since the plausibility guard needs the
  // event's own `city`/`venue_name`, which isn't in the list row.
  const toggleBatchMode = useCallback(async () => {
    if (batchMode) {
      setBatchMode(false)
      setBatchSelectedIds(new Set())
      setBatchSummary(null)
      return
    }
    const highTierRows = conflicts.filter(c => conflictTrustTier(c) === 'high')
    setBatchMode(true)
    setBatchSummary(null)
    const results = await Promise.all(highTierRows.map(async c => {
      try {
        const res = await apiFetch(`conflicts/${c.id}/events`)
        const elig = computeBatchEligibility(c, res.events ?? [])
        return [c.id, elig]
      } catch {
        return [c.id, { eligible: false, signals: {} }]
      }
    }))
    const map = new Map(results)
    setBatchEligibility(map)
    // Pre-check every eligible row.
    setBatchSelectedIds(new Set(results.filter(([, e]) => e.eligible).map(([id]) => id)))
  }, [batchMode, conflicts])

  const toggleBatchSelection = useCallback((id, checked) => {
    setBatchSelectedIds(prev => {
      const next = new Set(prev)
      if (checked) next.add(id); else next.delete(id)
      return next
    })
  }, [])

  // Any visible row with at least one candidate can be batch-resolved (to its
  // top candidate). Rows failing the automatic plausibility check remain
  // checkable — the guard only controls pre-checking and flags them amber —
  // so the operator can still batch-accept after their own review.
  const batchSelectableIds = visibleConflicts
    .filter(c => (c.candidate_entities?.length ?? 0) > 0)
    .map(c => c.id)
  const allBatchSelected = batchSelectableIds.length > 0 &&
    batchSelectableIds.every(id => batchSelectedIds.has(id))
  const unverifiedSelectedCount = [...batchSelectedIds]
    .filter(id => !(batchEligibility.get(id)?.eligible)).length

  const toggleSelectAll = useCallback((checked) => {
    setBatchSelectedIds(checked ? new Set(batchSelectableIds) : new Set())
  }, [batchSelectableIds.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps


  useEffect(() => {
    Promise.all([
      apiFetch('conflicts'),
      apiFetch('geo-entities'),
    ]).then(([conflictsRes, entitiesRes]) => {
      const rows = conflictsRes.rows ?? []
      const sorted = [...rows].sort((a, b) => editorialPriorityScore(b) - editorialPriorityScore(a))
      setConflicts(sorted)
      setGeoEntities(entitiesRes.entities ?? [])
      setLoading(false)
    }).catch(err => {
      setError(err.message)
      setLoading(false)
    })
  }, [])

  // Deselect if a filter change hides the currently-selected conflict —
  // mirrors the same "if selected item disappears, deselect" pattern used
  // in refreshClusters below.
  useEffect(() => {
    if (selected && !visibleConflicts.some(c => c.id === selected.id)) {
      setSelected(null)
    }
  }, [trustFilter]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selected?.id) { setSampleEvents([]); return }
    setEventsLoading(true)
    apiFetch(`conflicts/${selected.id}/events`)
      .then(res => {
        setSampleEvents(res.events ?? [])
        setEventsLoading(false)
      })
      .catch(() => {
        setSampleEvents([])
        setEventsLoading(false)
      })
  }, [selected?.id])

  const loadRuleHistory = useCallback(async (conflictId) => {
    if (conflictId === undefined || conflictId === null) { setRuleHistory([]); return }
    setRuleHistoryLoading(true)
    try {
      const res = await apiFetch(`conflicts/${conflictId}/rules`)
      setRuleHistory(res.rules ?? [])
    } catch {
      setRuleHistory([])
    }
    setRuleHistoryLoading(false)
  }, [])

  useEffect(() => {
    if (selected) loadRuleHistory(selected.id)
    else setRuleHistory([])
  }, [selected?.id, loadRuleHistory])

  const refreshClusters = useCallback(async () => {
    setRefreshing(true)
    try {
      const res = await apiFetch('conflicts')
      const rows = res.rows ?? []
      const sorted = [...rows].sort((a, b) => editorialPriorityScore(b) - editorialPriorityScore(a))
      setConflicts(sorted)
      if (selected) {
        const still = sorted.find(c => c.id === selected.id)
        if (!still) setSelected(null)
      }
    } catch (err) {
      console.error('refresh failed:', err.message)
    }
    setRefreshing(false)
  }, [selected])

  // Bounded-concurrency loop over the existing single-conflict resolve-rule
  // endpoint — reuses all its validation/locking/audit logic per row rather
  // than a new batch RPC. Provider-scoped only for this first cut (no global
  // option in batch mode).
  const handleBatchAccept = useCallback(async () => {
    const ids = [...batchSelectedIds]
    if (ids.length === 0) return
    setBatchRunning(true)
    setBatchSummary(null)
    const statusMap = new Map(ids.map(id => [id, 'pending']))
    setBatchOpStatus(new Map(statusMap))

    const CHUNK = 3
    const failures = []
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK)
      await Promise.all(chunk.map(async id => {
        const cluster = conflicts.find(c => c.id === id)
        const candidate = cluster?.candidate_entities?.[0]
        if (!cluster || !candidate) {
          statusMap.set(id, 'error')
          failures.push({ id, message: 'missing conflict or candidate' })
          setBatchOpStatus(new Map(statusMap))
          return
        }
        try {
          await apiFetch(`conflicts/${id}/resolve-rule`, 'POST', {
            geo_entity_id:  candidate.id,
            provider_scope: cluster.provider,
          })
          statusMap.set(id, 'ok')
        } catch (err) {
          statusMap.set(id, 'error')
          failures.push({ id, raw_value: cluster.raw_value, message: err.message })
        }
        setBatchOpStatus(new Map(statusMap))
      }))
    }

    const okCount = [...statusMap.values()].filter(s => s === 'ok').length
    setBatchSummary({ ok: okCount, fail: failures.length, failures })
    // Drop resolved rows from the selection so the count doesn't go stale —
    // only failures stay selected for retry.
    setBatchSelectedIds(prev => {
      const next = new Set(prev)
      for (const [id, s] of statusMap) if (s === 'ok') next.delete(id)
      return next
    })
    setBatchRunning(false)
    refreshClusters()
  }, [batchSelectedIds, conflicts, refreshClusters])

  const handleAction = useCallback((type) => {
    if (type === 'refresh') refreshClusters()
  }, [refreshClusters])

  const navigate = useCallback((dir) => {
    if (!visibleConflicts.length) return
    const idx = selected ? visibleConflicts.findIndex(c => c.id === selected.id) : -1
    const next = visibleConflicts[Math.max(0, Math.min(visibleConflicts.length - 1, idx + dir))]
    if (next) setSelected(next)
  }, [visibleConflicts, selected])

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); navigate(1) }
      if (e.key === 'ArrowUp')   { e.preventDefault(); navigate(-1) }
      if (e.key === 'Escape')    setSelected(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  // Navigate to a section, optionally carrying a rule id (only meaningful
  // for 'reglas') or Event-catalog filter state (only meaningful for
  // 'crear-evento'). Pushes a new history entry via the URL hash so browser
  // back/forward move between sections, and a refresh restores the section.
  //
  // Nav-state loop: when called with NO explicit ruleId/sectionState (the
  // sidebar's and Dashboard's plain onNavigate(id) case), this is a bare
  // "go to this section" navigation with no explicit intent about filters —
  // exactly the case where remembered state (if any) should be restored.
  // Any caller that DOES pass explicit ruleId/sectionState (e.g.
  // onNavigateToRule, or a future explicit deep link) is expressing real
  // intent, which always wins over anything remembered — see
  // resolveHashForSection's deep-link-precedence contract.
  const goToSection = useCallback((sectionId, ruleId = null, sectionState = null) => {
    const resolved = resolveSection(sectionId)
    const hasExplicitState = ruleId != null || sectionState != null
    const hash = hasExplicitState
      ? buildHash(resolved, ruleId, sectionState)
      : resolveHashForSection(resolved, '')

    setActiveSectionState(resolved)
    const parsed = parseHash(hash)
    if (resolved === 'reglas') setRulesScreenState(parsed.rulesScreen)
    if (resolved === 'crear-evento') setEventCatalogState(parsed.eventCatalog)
    if (resolved === 'venues-catalog') setVenueCatalogState(parsed.venueCatalog)

    if (window.location.hash !== hash) {
      window.location.hash = hash
    }
  }, [])

  // Update Event-catalog filter/selection state without leaving the section —
  // used by EventCatalog for filter changes, pagination-adjacent state, and
  // event selection. Merges into the existing eventCatalog state (partial
  // patch) so callers only pass the keys that changed, then pushes the
  // resulting full state to the URL so refresh/back-forward restore it, and
  // remembers it for sidebar-navigation restoration (nav-state loop).
  const updateEventCatalog = useCallback((patch) => {
    setEventCatalogState(prev => {
      const next = { ...prev, ...patch }
      const hash = buildHash('crear-evento', null, next)
      if (window.location.hash !== hash) {
        window.location.hash = hash
      }
      rememberSectionQuery('crear-evento', hash.split('?')[1] ?? '')
      return next
    })
  }, [])

  // Same pattern as updateEventCatalog, for Venue Catalog (nav-state loop —
  // VenueCatalog.jsx previously owned this as local-only state).
  const updateVenueCatalog = useCallback((patch) => {
    setVenueCatalogState(prev => {
      const next = { ...prev, ...patch }
      const hash = buildHash('venues-catalog', null, next)
      if (window.location.hash !== hash) {
        window.location.hash = hash
      }
      rememberSectionQuery('venues-catalog', hash.split('?')[1] ?? '')
      return next
    })
  }, [])

  // Same pattern, for Canonical Rules (nav-state loop — RulesScreen.jsx
  // previously owned q/provider/scope/status/page as local-only state, with
  // only the selected rule id ever reaching the URL).
  const updateRulesScreen = useCallback((patch) => {
    setRulesScreenState(prev => {
      const next = { ...prev, ...patch }
      const hash = buildHash('reglas', null, next)
      if (window.location.hash !== hash) {
        window.location.hash = hash
      }
      rememberSectionQuery('reglas', hash.split('?')[1] ?? '')
      return next
    })
  }, [])

  // Loop 2 (entity navigation) — the minimal Provider destination has no
  // filters of its own; only the selected key ever changes.
  const updateProviderRoute = useCallback((patch) => {
    setProviderRouteState(prev => {
      const next = { ...prev, ...patch }
      const hash = buildHash('provider', null, next)
      if (window.location.hash !== hash) {
        window.location.hash = hash
      }
      return next
    })
  }, [])

  // navigateToEntity — Loop 2's one small addition to the Loop 1A
  // navigation contract: "go to this section, selecting exactly this
  // entity, while KEEPING whatever collection state that section already
  // has" (search/provider/page, etc.) — the "do not erase collection state
  // simply because an entity detail was opened" requirement. This is why it
  // is NOT simply `goToSection(section, null, {[key]: id})`: that call would
  // pass sectionState explicitly and so bypass resolveHashForSection
  // entirely, resetting every OTHER filter on that section back to its
  // default. Instead this merges the entity-selection patch onto whichever
  // of eventCatalogState/venueCatalogState/providerRouteState is currently
  // live in memory — the same "patch merges onto existing state" contract
  // updateEventCatalog/updateVenueCatalog already use for ordinary filter
  // changes, just reused for a cross-section jump. Not a generic entity
  // registry: it is a 3-branch if/else naming the exact three destinations
  // this loop defines, nothing dynamic.
  const navigateToEntity = useCallback((section, entityId) => {
    const resolved = resolveSection(section)
    setActiveSectionState(resolved)
    if (resolved === 'crear-evento')   { updateEventCatalog({ event: entityId }); return }
    if (resolved === 'venues-catalog') { updateVenueCatalog({ venue: entityId }); return }
    if (resolved === 'provider')       { updateProviderRoute({ key: entityId }); return }
  }, [updateEventCatalog, updateVenueCatalog, updateProviderRoute])

  // Provider → Events (Loop 2 §E/H). Reuses the Event Catalog's EXISTING
  // provider filter — no Provider-specific event list. Deliberately goes
  // through goToSection's explicit-sectionState path (builds fresh from
  // EVENT_CATALOG_PARAM_DEFAULTS), not updateEventCatalog/navigateToEntity
  // (which merge onto whatever Events last had) — this is a full filter
  // change reflecting explicit operator intent ("show me THIS provider's
  // events"), not a "resume where I left off" navigation, so stale
  // search/status/date filters from an unrelated earlier session should not
  // silently narrow the results.
  const viewProviderEvents = useCallback((providerKey) => {
    goToSection('crear-evento', null, { provider: providerKey, origin: 'provider' })
  }, [goToSection])

  // Keep state in sync with back/forward navigation and any direct hash edits.
  //
  // Also remembers the resulting state for restorable sections (Loop 2 fix —
  // this was a real gap predating this loop: updateEventCatalog/
  // updateVenueCatalog/updateRulesScreen already call rememberSectionQuery
  // on every IN-APP filter change, but state that arrives via a direct hash
  // edit — a pasted deep link, a bookmark, browser Back/Forward landing on a
  // filtered URL, or Loop 2's own navigateToEntity/goToSection assigning
  // window.location.hash directly — only ever went through THIS listener,
  // which never remembered anything. Discovered via Playwright: opening a
  // filtered Events URL directly, then round-tripping through the sidebar,
  // failed to restore those filters. Remembering here too closes that gap
  // for every path that changes the hash, not just the in-app-filter-change
  // path.
  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHash(window.location.hash)
      setActiveSectionState(parsed.section)
      const queryString = window.location.hash.split('?')[1] ?? ''
      if (parsed.section === 'reglas') { setRulesScreenState(parsed.rulesScreen); rememberSectionQuery('reglas', queryString) }
      if (parsed.section === 'crear-evento') { setEventCatalogState(parsed.eventCatalog); rememberSectionQuery('crear-evento', queryString) }
      if (parsed.section === 'venues-catalog') { setVenueCatalogState(parsed.venueCatalog); rememberSectionQuery('venues-catalog', queryString) }
      if (parsed.section === 'provider') setProviderRouteState(parsed.providerRoute)
    }
    window.addEventListener('hashchange', onHashChange)
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  // Ensure the address bar reflects the initial section even if the page was
  // loaded with no hash at all (first-ever visit), so refresh/back-forward
  // behave consistently from the very first navigation onward.
  useEffect(() => {
    const stateForSection = activeSection === 'reglas' ? rulesScreenState
      : activeSection === 'crear-evento' ? eventCatalogState
      : activeSection === 'venues-catalog' ? venueCatalogState
      : activeSection === 'provider' ? providerRouteState
      : null
    const expected = buildHash(activeSection, null, stateForSection)
    if (!window.location.hash) {
      window.history.replaceState(null, '', expected)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Resolve the venue filter's display name for the Event catalog toolbar
  // chip, whenever the venue filter changes. Best-effort — a failed lookup
  // just falls back to showing no label (the id is still applied server-side).
  useEffect(() => {
    const venueId = eventCatalogState.venue
    if (!venueId) { setEventCatalogVenueLabel(null); return }
    let cancelled = false
    apiFetch(`venues/${venueId}`)
      .then(r => { if (!cancelled) setEventCatalogVenueLabel(r.venue?.canonical_name ?? venueId) })
      .catch(() => { if (!cancelled) setEventCatalogVenueLabel(venueId) })
    return () => { cancelled = true }
  }, [eventCatalogState.venue])

  const shellProps = {
    activeSection,
    onNavigate: (id) => goToSection(id),
    session,
    onSignOut,
    collapsed,
    onToggleCollapsed: () => setCollapsed(v => !v),
  }

  if (loading) return (
    <AppShell {...shellProps}>
      <div className="h-full flex items-center justify-center text-gray-400 text-sm">
        loading conflicts…
      </div>
    </AppShell>
  )

  if (error) return (
    <AppShell {...shellProps}>
      <div className="h-full flex items-center justify-center text-red-600 text-sm">
        error: {error}
      </div>
    </AppShell>
  )

  // Non-conflicts sections render full-height within the shared shell
  if (activeSection === 'dashboard') {
    return (
      <AppShell {...shellProps}>
        <Dashboard apiFetch={apiFetch} onNavigate={goToSection} />
      </AppShell>
    )
  }

  if (activeSection === 'venues' || activeSection === 'venues-catalog' || activeSection === 'discrepancies' || activeSection === 'crear-evento' || activeSection === 'reglas' || activeSection === 'provider') {
    return (
      <AppShell {...shellProps}>
        {activeSection === 'venues'          && <VenueCandidates />}
        {activeSection === 'venues-catalog'  && (
          <VenueCatalog
            filters={venueCatalogState}
            onFiltersChange={updateVenueCatalog}
            onNavigateToEvent={(eventId) => navigateToEntity('crear-evento', eventId)}
          />
        )}
        {activeSection === 'discrepancies'   && <VenueDiscrepancies />}
        {activeSection === 'reglas'          && (
          <RulesScreen
            apiFetch={apiFetch}
            filters={rulesScreenState}
            onFiltersChange={updateRulesScreen}
          />
        )}
        {activeSection === 'crear-evento'    && (
          <EventCatalog
            filters={eventCatalogState}
            onFiltersChange={updateEventCatalog}
            venueLabel={eventCatalogVenueLabel}
            onNavigateToVenue={(venueId) => navigateToEntity('venues-catalog', venueId)}
            onNavigateToProvider={(providerKey) => navigateToEntity('provider', providerKey)}
          />
        )}
        {activeSection === 'provider'        && (
          <ProviderDetail
            providerKey={providerRouteState.key}
            onBack={() => window.history.back()}
            onViewEvents={viewProviderEvents}
          />
        )}
      </AppShell>
    )
  }

  return (
    <AppShell {...shellProps}>
      <div className="flex-1 flex overflow-hidden h-full">

      {/* LEFT: conflict list */}
      <div className="w-72 flex flex-col border-r border-gray-200 overflow-hidden flex-shrink-0 bg-white">
        <div className="px-4 py-3 border-b border-gray-200 text-xs text-gray-500 flex items-center gap-2">
          <span className="text-gray-900 font-semibold">Conflict Queue</span>
          <span
            className="ml-auto bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full text-xs"
            title={`${actionableCount} actionable, ${discoveryCount} discovery, ${nonActionableCount} non-actionable`}
          >
            {actionableCount}
          </span>
          {discoveryCount > 0 && (
            <span className="bg-teal-50 text-teal-600 px-2 py-0.5 rounded-full text-xs" title="discovery">
              +{discoveryCount} discovery
            </span>
          )}
          {nonActionableCount > 0 && (
            <span className="bg-gray-100 text-gray-400 px-2 py-0.5 rounded-full text-xs" title="non-actionable">
              +{nonActionableCount}
            </span>
          )}
          <button
            onClick={refreshClusters}
            disabled={refreshing}
            title="Refresh conflict queue"
            className="ml-1 text-gray-400 hover:text-gray-700 disabled:opacity-40 transition-colors text-base leading-none"
          >
            {refreshing ? '…' : '↻'}
          </button>
        </div>

        {/* Trust-tier filter pills */}
        <div className="px-3 py-2 border-b border-gray-200 flex flex-wrap gap-1">
          {[
            ['all',          COPY.filterAll,         conflicts.length],
            ['high',         COPY.filterHighConf,    tierCounts.high],
            ['medium',       COPY.filterMediumConf,  tierCounts.medium],
            ['low',          COPY.filterLowConf,     tierCounts.low],
            ['no_candidate', COPY.filterNoCandidate, tierCounts.no_candidate],
          ].map(([key, label, count]) => (
            <button
              key={key}
              onClick={() => setTrustFilter(key)}
              className={[
                'text-xs px-2 py-0.5 rounded-full border',
                trustFilter === key
                  ? 'bg-gray-900 text-white border-gray-900'
                  : 'text-gray-500 border-gray-300 hover:border-gray-400',
              ].join(' ')}
            >
              {label} ({count})
            </button>
          ))}
          <button
            onClick={() => setGroupByPattern(v => !v)}
            className={[
              trustFilter === 'high' ? '' : 'ml-auto',
              'text-xs px-2 py-0.5 rounded-full border',
              groupByPattern
                ? 'bg-gray-900 text-white border-gray-900'
                : 'text-gray-500 border-gray-300 hover:border-gray-400',
            ].join(' ')}
            title={COPY.groupToggle}
          >
            {COPY.groupToggle}
          </button>
          {trustFilter === 'high' && (
            <button
              onClick={toggleBatchMode}
              className={[
                'ml-auto text-xs px-2 py-0.5 rounded-full border',
                batchMode
                  ? 'bg-blue-600 text-white border-blue-600'
                  : 'text-blue-600 border-blue-300 hover:border-blue-400',
              ].join(' ')}
            >
              {batchMode ? COPY.batchModeOff : COPY.batchModeToggle}
            </button>
          )}
        </div>

        {/* Batch confirm bar */}
        {batchMode && (
          <div className="px-3 py-2 border-b border-gray-200 bg-blue-50">
            <label className="flex items-center gap-2 mb-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={allBatchSelected}
                onChange={e => toggleSelectAll(e.target.checked)}
                disabled={batchRunning || batchSelectableIds.length === 0}
                data-testid="batch-select-all"
              />
              <span className="text-xs text-blue-700 font-medium">
                {COPY.batchSelectAll(batchSelectableIds.length)}
              </span>
            </label>
            <p className="text-xs text-blue-700 mb-1.5">
              {COPY.batchSelected(batchSelectedIds.size)}
            </p>
            {unverifiedSelectedCount > 0 && (
              <p className="text-xs text-amber-700 mb-1.5" data-testid="batch-unverified-warning">
                {COPY.batchUnverified(unverifiedSelectedCount)}
              </p>
            )}
            {batchSummary && (
              <p className={`text-xs mb-1.5 ${batchSummary.fail > 0 ? 'text-orange-700' : 'text-green-700'}`}>
                {COPY.batchResult(batchSummary.ok, batchSummary.fail)}
                {batchSummary.failures.length > 0 && (
                  <span className="block mt-1 text-gray-500">
                    {batchSummary.failures.map(f => `"${f.raw_value ?? f.id}": ${f.message}`).join(' · ')}
                  </span>
                )}
              </p>
            )}
            <button
              onClick={handleBatchAccept}
              disabled={batchSelectedIds.size === 0 || batchRunning}
              className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded hover:bg-blue-700 disabled:opacity-40"
            >
              {batchRunning ? COPY.batchConfirming : COPY.batchConfirm(batchSelectedIds.size)}
            </button>
          </div>
        )}

        <div className="flex-1 overflow-y-auto">
          {visibleConflicts.length === 0 ? (
            <div className="px-4 py-6 text-xs text-gray-400 text-center">
              No open conflicts.
            </div>
          ) : groupByPattern ? (
            groupConflicts(visibleConflicts).map(group => (
              <div key={group.key}>
                <div className="px-4 py-1.5 bg-gray-50 border-b border-gray-200 text-xs text-gray-500 font-medium sticky top-0">
                  {COPY.groupHeader(group.provider, group.conflict_type, group.items.length)}
                </div>
                {group.items.map(c => (
                  <ClusterItem
                    key={clusterKey(c)}
                    cluster={c}
                    isSelected={selected?.id === c.id}
                    onClick={() => setSelected(c)}
                    batchMode={batchMode}
                    batchSelectable={(c.candidate_entities?.length ?? 0) > 0}
                    batchEligible={batchEligibility.get(c.id)?.eligible ?? false}
                    batchChecked={batchSelectedIds.has(c.id)}
                    onToggleBatch={toggleBatchSelection}
                  />
                ))}
              </div>
            ))
          ) : visibleConflicts.map(c => (
            <ClusterItem
              key={clusterKey(c)}
              cluster={c}
              isSelected={selected?.id === c.id}
              onClick={() => setSelected(c)}
              batchMode={batchMode}
              batchSelectable={(c.candidate_entities?.length ?? 0) > 0}
              batchEligible={batchEligibility.get(c.id)?.eligible ?? false}
              batchChecked={batchSelectedIds.has(c.id)}
              onToggleBatch={toggleBatchSelection}
            />
          ))}
        </div>
        <div className="px-4 py-2 border-t border-gray-200 text-xs text-gray-400">
          ↑↓ navigate · esc deselect
        </div>
      </div>

      {/* RIGHT: detail */}
      <div className="flex-1 overflow-y-auto bg-gray-50">
        {selected
          ? <ClusterDetail
              cluster={selected}
              events={sampleEvents}
              eventsLoading={eventsLoading}
              geoEntities={geoEntities}
              ruleHistory={ruleHistory}
              ruleHistoryLoading={ruleHistoryLoading}
              onAction={handleAction}
              apiFetchFn={apiFetch}
              onRefreshRuleHistory={() => loadRuleHistory(selected.id)}
              onNavigateToRule={(ruleId) => goToSection('reglas', ruleId)}
            />
          : (
            <div className="h-full flex items-center justify-center text-gray-400 text-sm">
              select a conflict to review
            </div>
          )
        }
      </div>

      </div>  {/* flex-1 flex overflow-hidden */}
    </AppShell>
  )
}

// ---------------------------------------------------------------------------
// AppShell — persistent sidebar + content area. Hosts every section's
// content (full-panel screens and the two-panel Conflict Queue alike)
// without forcing a shared internal layout — each section still controls
// its own content-area composition.
// ---------------------------------------------------------------------------

function AppShell({ activeSection, onNavigate, session, onSignOut, collapsed, onToggleCollapsed, children }) {
  return (
    <div className="h-screen flex overflow-hidden text-sm">
      <Sidebar
        activeSection={activeSection}
        onNavigate={onNavigate}
        session={session}
        onSignOut={onSignOut}
        collapsed={collapsed}
        onToggleCollapsed={onToggleCollapsed}
      />
      <div className="flex-1 flex flex-col overflow-hidden">
        {children}
      </div>
    </div>
  )
}

