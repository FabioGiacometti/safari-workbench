// Workbench-side conflict classification, scoring, and explainability.
// Does NOT import from the pipeline — this module is loaded in the browser bundle.
// Mirrors ConflictType strings from pipeline/lib/conflict/conflict-types.js.

// ---------------------------------------------------------------------------
// Actionability classification
// ---------------------------------------------------------------------------

// NON_ACTIONABLE: system/normalizer failure — a canonical_rule cannot fix the root cause.
export const NON_ACTIONABLE_TYPES = new Set([
  'EXTRACTION_FAILURE',
  'PROVIDER_PARSER_FAILURE',
  'NO_LOCATION_SIGNAL',
  'PROVIDER_NOISE',
])

// ACTIONABLE: genuine editorial ambiguity — a canonical_rule resolves it.
// ORPHAN_CITY: city auto-matched by provider geo but no canonical rule exists yet.
// Resolving creates a provider-scoped rule confirming the existing auto_match candidate.
export const ACTIONABLE_TYPES = new Set([
  'UNMATCHED',
  'GEO_AMBIGUOUS',
  'VENUE_GEO_MISMATCH',
  'LOW_CONFIDENCE_GEO',
  'ORPHAN_CITY',
])

// DISCOVERY: geo entity does not exist yet — requires entity creation, not a rule.
export const DISCOVERY_TYPES = new Set([
  'GEO_ENTITY_DISCOVERY',
])

// Everything not in either set is INFORMATIONAL (observe, no rule creation).

export function isActionable(type)    { return ACTIONABLE_TYPES.has(type) }
export function isNonActionable(type) { return NON_ACTIONABLE_TYPES.has(type) }
export function isDiscovery(type)     { return DISCOVERY_TYPES.has(type) }

export function conflictActionability(type) {
  if (NON_ACTIONABLE_TYPES.has(type)) return 'non_actionable'
  if (ACTIONABLE_TYPES.has(type))     return 'actionable'
  if (DISCOVERY_TYPES.has(type))      return 'discovery'
  return 'informational'
}

// ---------------------------------------------------------------------------
// UNMATCHED subtype — purely internal classification, no DB column needed
// ---------------------------------------------------------------------------

export function unmatchedSubtype(cluster) {
  if (!cluster.raw_value)                return 'UNMATCHED_COUNTRY'
  if (cluster.entity_type === 'venue')   return 'UNMATCHED_VENUE'
  return 'UNMATCHED_CITY'
}

// ---------------------------------------------------------------------------
// Empty-state guidance — distinguishes "probably a real place we don't have
// yet" from "probably provider noise" when a conflict has zero candidates.
// Conservative and advisory only: never gates or hides either action
// (search/create vs. dismiss). Actual noise filtering already happens
// upstream in the pipeline (see PROVIDER_NOISE's NOISE_PATTERNS) — a row
// reaching the operator as UNMATCHED has already survived that filter, so
// this is a soft hint, not a re-implementation of that filter.
// ---------------------------------------------------------------------------

const NOISE_LIKE_VALUES = new Set([
  'n/a', 'na', 'tbd', 'tba', 'unknown', 'none', 'null', '-', '--', 'online',
])

export function emptyStateGuidance(cluster) {
  if ((cluster.candidate_count ?? 0) !== 0) return 'unclear'

  const raw = (cluster.raw_value ?? '').trim()
  if (!raw) return 'unclear'

  const lower = raw.toLowerCase()
  if (NOISE_LIKE_VALUES.has(lower) || raw.length <= 2 || /^\d+$/.test(raw)) {
    return 'likely_noise'
  }

  if (unmatchedSubtype(cluster) === 'UNMATCHED_VENUE') return 'likely_new_place'
  if (/^[a-zà-ÿ0-9' ]+$/i.test(raw) && raw.includes(' ') && raw[0] === raw[0].toLowerCase()) {
    // Multi-word, lowercase-as-sent (typical of a real place name a provider
    // sent verbatim) with no obviously-noise markers.
    return 'likely_new_place'
  }

  return 'unclear'
}

// ---------------------------------------------------------------------------
// Editorial priority score — deterministic, client-side only
//
// Formula: affected_count × recencyWeight × severityWeight × statusBoost
// Higher = surface first.
// NON_ACTIONABLE types score -1 so they sink to the bottom.
// ---------------------------------------------------------------------------

const SEVERITY_WEIGHTS = {
  VENUE_GEO_MISMATCH:  1.5,
  UNMATCHED:           1.2,
  GEO_AMBIGUOUS:       1.2,
  ORPHAN_CITY:         1.0,
  LOW_CONFIDENCE_GEO:  0.8,
  VENUE_WITHOUT_GEO:   0.5,
}

export function editorialPriorityScore(cluster) {
  if (NON_ACTIONABLE_TYPES.has(cluster.conflict_type)) return -1

  const daysAgo = cluster.last_seen
    ? Math.max(0, (Date.now() - new Date(cluster.last_seen).getTime()) / 86_400_000)
    : 90
  // Full weight for last 7 days; linear decay to 0.2 by day 90.
  const recencyWeight = daysAgo <= 7
    ? 1.0
    : Math.max(0.2, 1 - (daysAgo - 7) / 83)

  const severityWeight = SEVERITY_WEIGHTS[cluster.conflict_type] ?? 1.0
  const statusBoost    = cluster.status === 'resolution_failed' ? 2.5 : 1.0

  return cluster.affected_count * recencyWeight * severityWeight * statusBoost
}

// ---------------------------------------------------------------------------
// Conflict explanation — "Why does this conflict exist?"
// ---------------------------------------------------------------------------

function fmtConf(cluster) {
  return cluster.avg_confidence != null
    ? (cluster.avg_confidence * 100).toFixed(0) + '%'
    : null
}

export function conflictExplanation(cluster) {
  const type = cluster.conflict_type
  const conf = fmtConf(cluster)
  const sub  = type === 'UNMATCHED' ? unmatchedSubtype(cluster) : null

  switch (type) {
    case 'VENUE_GEO_MISMATCH':
      return {
        reason:  'Venue geo entity contradicts text-based geo resolution',
        detail:  'Stage 3 (venue cache) and Stage 2 (text match) resolved to different geo entities. ' +
                 'The pipeline cannot choose automatically — a canonical rule pins the correct entity.',
        signals: [
          conf ? `avg confidence: ${conf}` : null,
          `${cluster.candidate_count ?? 0} candidates`,
          `resolution: ${cluster.resolution_mode}`,
        ].filter(Boolean),
      }

    case 'UNMATCHED': {
      const reasons = {
        UNMATCHED_CITY:    'City/location string found in provider data but matched no geo entity',
        UNMATCHED_VENUE:   'Venue name found but matched no geo entity in the registry',
        UNMATCHED_COUNTRY: 'No location signal in any field (should have been EXTRACTION_FAILURE)',
      }
      return {
        reason:  reasons[sub] ?? 'No geo or venue candidates found',
        detail:  'Create a canonical rule mapping this raw_location value to the correct geo entity. ' +
                 'On the next pipeline run, matching events will resolve via manual_override.',
        signals: [
          '0 geo/venue candidates',
          `resolution: ${cluster.resolution_mode}`,
          conf ? `confidence: ${conf}` : null,
        ].filter(Boolean),
      }
    }

    case 'GEO_AMBIGUOUS': {
      const best = bestCandidateConfidence(cluster)
      const bestPct = best != null ? (best * 100).toFixed(0) + '%' : null
      return {
        reason:  'Multiple geo candidates, none dominant',
        detail:  bestPct
          ? `El mejor candidato solo alcanza ${bestPct} de coincidencia con ${cluster.candidate_count ?? 0} candidatos. ` +
            'Seleccioná la entidad correcta o creá una si ninguna es correcta.'
          : `${cluster.candidate_count ?? 0} candidatos, sin coincidencia dominante. Seleccioná la entidad correcta.`,
        signals: [
          `${cluster.candidate_count ?? 0} candidates`,
          bestPct ? `best candidate match: ${bestPct}` : null,
          conf ? `pipeline extraction confidence: ${conf}` : null,
        ].filter(Boolean),
      }
    }

    case 'LOW_CONFIDENCE_GEO':
      return {
        reason:  'Single geo candidate but confidence too low to trust',
        detail:  `Confidence ${conf ?? '—'} is below the acceptance threshold. The match may be wrong. ` +
                 'Confirm the candidate or override with a rule.',
        signals: [
          conf ? `confidence: ${conf}` : null,
          '1 candidate',
        ].filter(Boolean),
      }

    case 'VENUE_WITHOUT_GEO':
      return {
        reason:  'Venue matched but has no geo entity link',
        detail:  'A venue was found in the cache but it has no geo_entity_id. ' +
                 'The venue match cannot be used for geo disambiguation. Fix by adding geo_entity_id to the venue cache entry.',
        signals: ['venue matched (no geo link)', conf ? `confidence: ${conf}` : null].filter(Boolean),
      }

    case 'GEO_ENTITY_DISCOVERY': {
      const hints = cluster.discovery_hints ?? {}
      const where = [hints.city_name, hints.state_name, hints.country_code?.toUpperCase()]
        .filter(Boolean).join(', ')
      const confPct = hints.country_confidence != null
        ? ` (country confidence: ${(hints.country_confidence * 100).toFixed(0)}%)`
        : ''
      return {
        reason:  `No geo entity found for "${cluster.raw_value}" — entity creation needed`,
        detail:  `This city does not exist in the geo registry yet. Review the proposed entity${confPct} and approve to add it, or reject if it is noise or a duplicate.`,
        signals: [
          where ? `location context: ${where}` : null,
          hints.discovery_confidence != null
            ? `discovery confidence: ${(hints.discovery_confidence * 100).toFixed(0)}%`
            : null,
        ].filter(Boolean),
      }
    }

    case 'ORPHAN_CITY': {
      const cand = cluster.candidate_entities?.[0]
      return {
        reason:  'City auto-matched by provider but not confirmed by a canonical rule',
        detail:  'The pipeline resolved this location via provider-supplied geo data (geo_source=provider). ' +
                 'Creating a canonical rule pins the match editorially and prevents future ambiguity if the provider data changes.',
        signals: [
          cand ? `suggested: ${cand.display_name} (${(cand.confidence * 100).toFixed(0)}%)` : null,
          conf ? `confidence: ${conf}` : null,
          `provider: ${cluster.provider}`,
        ].filter(Boolean),
      }
    }

    case 'EXTRACTION_FAILURE':
      return {
        reason:  'Provider/normalizer sent no location data',
        detail:  'raw_location and venue_hint are both empty. ' +
                 'A canonical rule with match_raw_location="" would silently capture all future empty-location events.',
        signals: ['raw_location: (empty)', 'venue_hint: (empty)', 'no lat/lng hints'],
      }

    case 'PROVIDER_PARSER_FAILURE':
      return {
        reason:  'Normalizer failed to parse a structured provider field',
        detail:  'A location field was present but in an unrecognised format. Fix the normalizer to handle this pattern.',
        signals: [conf ? `confidence: ${conf}` : null, `provider: ${cluster.provider}`].filter(Boolean),
      }

    case 'NO_LOCATION_SIGNAL':
      return {
        reason:  'Location fields present but carry no geographic signal',
        detail:  'Fields like "N/A", "—", or similar placeholders were found. These should be filtered by the normalizer.',
        signals: [conf ? `confidence: ${conf}` : null].filter(Boolean),
      }

    case 'PROVIDER_NOISE':
      return {
        reason:  'raw_location matches a known non-geographic noise pattern',
        detail:  'Strings like "online", "TBD", "por confirmar" are not geographic. Matched by NOISE_PATTERNS in the conflict engine.',
        signals: [`raw_value: "${cluster.raw_value}"`],
      }

    default:
      return {
        reason:  type ?? 'Unknown conflict type',
        detail:  '',
        signals: [conf ? `confidence: ${conf}` : null, `resolution: ${cluster.resolution_mode}`].filter(Boolean),
      }
  }
}

// ---------------------------------------------------------------------------
// Levenshtein similarity — rough name-mismatch detection.
// Moved here from App.jsx so computeBatchEligibility (below) can reuse it
// without a circular import.
// ---------------------------------------------------------------------------

export function stringSimilarity(a, b) {
  const s = a.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  const t = b.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '')
  if (s === t) return 1
  const m = s.length, n = t.length
  if (m === 0 || n === 0) return 0
  const dp = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = s[i-1] === t[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1])
  return 1 - dp[m][n] / Math.max(m, n)
}

// ---------------------------------------------------------------------------
// Confidence bands
// ---------------------------------------------------------------------------

export function confidenceBand(score) {
  if (score == null) return { band: 'unknown', label: 'Sin dato', color: 'gray' }
  if (score >= 0.85) return { band: 'high',   label: 'Alta confianza', color: 'green' }
  if (score >= 0.65) return { band: 'medium', label: 'Confianza media — revisar', color: 'yellow' }
  return               { band: 'low',    label: 'Confianza baja — verificar manualmente', color: 'red' }
}

// Trust tier for triage — distinguishes "zero candidates" (needs manual search
// or a new geo entity) from a genuinely low-confidence single candidate, since
// they require different operator actions.
export function conflictTrustTier(cluster) {
  if ((cluster.candidate_count ?? 0) === 0) return 'no_candidate'
  return confidenceBand(cluster.avg_confidence).band
}

// avg_confidence (pipeline extraction confidence) and candidate.confidence
// (per-candidate match score) are different numbers that are easy to conflate
// in the UI — a cluster can show "90%" at the top while its best candidate is
// a 40% string-similarity guess. This returns the top candidate's own score,
// which is what should drive any "is this trustworthy" decision on-screen.
export function bestCandidateConfidence(cluster) {
  const candidates = cluster.candidate_entities ?? []
  if (candidates.length === 0) return null
  return candidates.reduce((max, c) => (c.confidence > max ? c.confidence : max), candidates[0].confidence)
}

// A candidate list can be non-empty yet still functionally be a "no good
// answer" case — e.g. 3 candidates topping out at 40%. Below this floor, the
// candidates are treated as fallback noise rather than real options: the UI
// demotes them and promotes search/create, same as the true zero-candidate
// empty state.
const NO_TRUSTED_CANDIDATE_FLOOR = 0.5

export function hasNoTrustedCandidate(cluster) {
  const best = bestCandidateConfidence(cluster)
  return best != null && best < NO_TRUSTED_CANDIDATE_FLOOR
}

// One synthesized, human verdict per conflict — what the screen concluded,
// not just the raw signals. Shown as the headline; raw signals stay available
// underneath for operators who want to check the reasoning.
export function conflictVerdict(cluster) {
  const count = cluster.candidate_count ?? 0
  const best = bestCandidateConfidence(cluster)

  if (count === 0) {
    return 'Sin candidatos — probablemente falta la entidad en el registro. Buscá o creá una nueva.'
  }
  if (hasNoTrustedCandidate(cluster)) {
    const bestPct = best != null ? (best * 100).toFixed(0) + '%' : '—'
    return `${count} candidato${count === 1 ? '' : 's'}, ninguno supera ${bestPct} — probablemente ninguno es correcto. Buscá o creá la entidad correcta.`
  }
  if (count === 1 && best != null && best >= 0.85) {
    return 'Un candidato con alta confianza — revisá y confirmá.'
  }
  if (count === 1) {
    const bestPct = best != null ? (best * 100).toFixed(0) + '%' : '—'
    return `Un candidato con confianza ${bestPct} — verificá antes de confirmar.`
  }
  const bestPct = best != null ? (best * 100).toFixed(0) + '%' : '—'
  return `${count} candidatos, el mejor con ${bestPct} — elegí el correcto o buscá otro.`
}

// Grouping key for surfacing same-class conflicts together (e.g. the
// edenentradas UNMATCHED Argentine-venue cluster). Deliberately coarse —
// (provider, conflict_type) is the only signal reliably available client-side;
// no fuzzy geographic/string clustering is attempted here.
export function rawValuePatternKey(cluster) {
  return `${cluster.provider ?? '—'}::${cluster.conflict_type ?? '—'}`
}

// ---------------------------------------------------------------------------
// Batch-accept eligibility — a conservative pre-filter, not an auto-accept
// oracle. Confidence score alone is proven insufficient: real conflicts like
// campbelltown→Cape Town (0.71 confidence) and isernhagen→Vancouver (0.85)
// are string-similarity false positives thousands of km from the actual
// place. A conflict is only eligible when ALL of:
//   1. avg_confidence >= 0.85 (existing "high" trust tier)
//   2. exactly 1 candidate (no ambiguity)
//   3. the top candidate's name matches at least one sample event's own
//      `city` field (stringSimilarity >= threshold) — proves the pipeline's
//      candidate agrees with what's already live on the event, not just
//      with itself
//   4. no venue-name contradiction — if a sample event's venue_name itself
//      names a place that conflicts with the candidate (the "Arena Randers"
//      → "Aarhus C" case), exclude it even if (1)-(3) all pass
// Conflicts passing all four are pre-checked in the batch UI but remain
// individually deselectable, and the confirm screen shows exactly which
// signals passed — this reduces the safe bucket to fast visual confirmation,
// not zero-touch automation.
// ---------------------------------------------------------------------------

const CITY_MATCH_THRESHOLD = 0.7
const VENUE_CONTRADICTION_THRESHOLD = 0.35

export function computeBatchEligibility(cluster, sampleEvents) {
  const signals = {
    highConfidence: false,
    singleCandidate: false,
    cityMatch: false,
    noVenueContradiction: true,
  }

  const candidates = cluster.candidate_entities ?? []
  signals.singleCandidate = candidates.length === 1

  const topCandidate = candidates[0] ?? null

  // Use the CANDIDATE's own confidence, not cluster.avg_confidence — those
  // are different numbers. avg_confidence reflects the pipeline's confidence
  // that it found *a* location signal at all; candidate.confidence reflects
  // how confident the geo-matching step is in THIS specific place. Real data
  // proved the difference matters: isernhagen→Vancouver and campbelltown→
  // Cape Town both carry avg_confidence 0.9 (would incorrectly pass a
  // cluster-level check) while their candidate.confidence is only 0.845 and
  // 0.707 respectively — string-similarity false positives that a
  // candidate-level threshold correctly excludes.
  signals.highConfidence = topCandidate != null && topCandidate.confidence >= 0.85
  const events = sampleEvents ?? []

  if (topCandidate) {
    const eventsWithCity = events.filter(e => e.city)
    signals.cityMatch = eventsWithCity.some(
      e => stringSimilarity(topCandidate.display_name, e.city) >= CITY_MATCH_THRESHOLD
    )

    // Venue-name contradiction: if a sample event's venue_name literally
    // embeds the raw_value (proving the venue is genuinely tied to that raw
    // location — e.g. "Arena Randers" embeds "randers"), the candidate should
    // resemble that venue name too. If it doesn't, the candidate likely
    // resolved to the wrong place even though it matches the event's `city`
    // (which may itself already carry the same error, as in the Randers
    // case where city was also mis-set to "Aarhus C"). Absence of a venue
    // name embedding raw_value is not itself suspicious — we only flag when
    // we have this specific positive signal of contradiction.
    const rawCore = (cluster.raw_value ?? '').trim().toLowerCase()
    if (rawCore) {
      const venuesNamingRawValue = events.filter(
        e => e.venue_name && e.venue_name.toLowerCase().includes(rawCore)
      )
      if (venuesNamingRawValue.length > 0) {
        signals.noVenueContradiction = venuesNamingRawValue.some(
          e => stringSimilarity(e.venue_name, topCandidate.display_name) >= VENUE_CONTRADICTION_THRESHOLD
        )
      }
    }
  }

  const eligible = signals.highConfidence && signals.singleCandidate && signals.cityMatch && signals.noVenueContradiction
  return { eligible, signals }
}

// ---------------------------------------------------------------------------
// Spanish UI copy — single source of truth for conflict resolution panel
// ---------------------------------------------------------------------------

export const COPY = {
  reportedValue:        'Valor reportado',
  systemInterpretation: 'Interpretación del sistema',
  noCandidates:         'Sin coincidencias sugeridas',
  noCandidatesDetail:   'El sistema no encontró una ciudad o región suficientemente confiable para este valor. Busque manualmente la entidad correcta.',
  emptyStateNewPlace:   'Es posible que este local o ciudad todavía no exista en el registro. Buscá para confirmar; si no aparece, podés crearlo.',
  emptyStateNoise:      'Es posible que este valor no sea un dato geográfico real. Si no encontrás una coincidencia, considerá Ignorar en lugar de crear una entidad nueva.',
  suggestedCandidate:   'Candidato sugerido',
  multipleCandidates:   'Candidatos disponibles',
  noTrustedCandidate:   'Ningún candidato es confiable',
  noTrustedCandidateDetail: 'Los candidatos abajo son sugerencias débiles del sistema (coincidencia de texto), no confirmaciones. Es probable que la entidad correcta todavía no exista en el registro — buscá o creala antes de elegir una de estas.',
  searchOther:          'Buscar otra entidad',
  createNewEntity:      'No lo encuentro — crear nueva entidad',
  noneOfThese:          'Ninguna de estas opciones',
  scopeProvider:        (provider) => `Recordar para futuros eventos de ${provider}`,
  scopeProviderDetail:  (provider, raw) => `Cuando ${provider} vuelva a enviar "${raw}", el sistema usará esta entidad automáticamente.`,
  scopeGlobal:          'Aplicar a todos los proveedores',
  scopeGlobalDetail:    (raw) => `Cualquier proveedor que envíe "${raw}" usará esta entidad. Usar solo cuando el valor sea inequívoco.`,
  scopeGlobalWarning:   'Esta regla global afecta a todos los proveedores. Aplicar solo si el valor es inequívoco para cualquier fuente.',
  lowConfAck:           'Esta coincidencia tiene baja confianza. Verificar que la entidad sugerida sea correcta antes de continuar.',
  nameMismatchWarning:  (raw, name) => `El valor reportado "${raw}" y el candidato "${name}" son muy diferentes. Verificar que correspondan a la misma ubicación.`,
  // Primary action labels — reflect that a persistent rule is always created
  confirmAndRemember:   (provider) => `Confirmar y recordar para ${provider}`,
  createGlobalRule:     'Crear regla para todos los proveedores',
  // Consequence summary — shown before the operator commits
  consequenceProvider:  (raw, name, provider) => `Vas a asociar "${raw}" con ${name}. Esta regla se aplicará cuando ${provider} vuelva a enviar este valor.`,
  consequenceGlobal:    (raw, name) => `Vas a asociar "${raw}" con ${name} para cualquier proveedor que envíe este valor.`,
  consequenceNoRewrite: 'Los eventos existentes no se reescriben. Los próximos ingresos del pipeline usarán esta asociación.',
  // Success copy — states conflict closed, rule persisted, rule ID, no rewrite
  ruleCreated: (ruleId, scope, provider) => {
    const scopeDesc = scope === 'global'
      ? 'para todos los proveedores'
      : `para ${provider}`
    return `Conflicto cerrado. Regla persistente creada ${scopeDesc} (id: ${ruleId}). Los eventos existentes no se reescriben.`
  },
  markInReview:  'Marcar en revisión',
  providerBug:   'Error del proveedor',
  dismiss:       'Ignorar',
  loading:       '…',
  errorGeneric:  'Ocurrió un error. Intentar de nuevo.',

  // Trust-tier filter pills (triage)
  filterAll:         'Todos',
  filterHighConf:    'Alta confianza',
  filterMediumConf:  'Confianza media',
  filterLowConf:     'Confianza baja',
  filterNoCandidate: 'Sin candidato',

  // Grouping toggle + header
  groupToggle: 'Agrupar por proveedor y tipo',
  groupHeader: (provider, type, count) => `${provider} · ${type} · ${count} conflicto${count === 1 ? '' : 's'}`,

  // Batch accept (A2)
  batchModeToggle:     'Modo lote',
  batchModeOff:        'Salir del modo lote',
  batchRequiresReview: 'Requiere revisión individual',
  batchSelected:       (n) => `${n} seleccionado${n === 1 ? '' : 's'}`,
  batchSelectAll:      (n) => `Seleccionar todo (${n})`,
  batchUnverified:     (n) => `${n} seleccionado${n === 1 ? '' : 's'} sin verificación automática — revisá antes de confirmar (se usará el candidato principal).`,
  batchConfirm:        (n) => `Confirmar lote (${n})`,
  batchConfirming:     'Procesando lote…',
  batchSignalCity:     'coincide con la ciudad del evento',
  batchSignalNoVenueConflict: 'sin contradicción con el nombre del local',
  batchResult:         (ok, failN) => failN === 0
    ? `${ok} de ${ok} conflictos resueltos.`
    : `${ok} de ${ok + failN} conflictos resueltos. ${failN} fallaron — ver detalle abajo.`,
}

// ---------------------------------------------------------------------------
// Badge styling — duplicated here so App.jsx imports from one place
// ---------------------------------------------------------------------------

export function conflictBadgeStyle(type) {
  switch (type) {
    case 'VENUE_GEO_MISMATCH':     return 'bg-orange-100 text-orange-700 border border-orange-300'
    case 'VENUE_WITHOUT_GEO':      return 'bg-yellow-100 text-yellow-700 border border-yellow-300'
    case 'UNMATCHED':              return 'bg-red-100 text-red-700 border border-red-300'
    case 'GEO_AMBIGUOUS':          return 'bg-purple-100 text-purple-700 border border-purple-300'
    case 'LOW_CONFIDENCE_GEO':     return 'bg-blue-100 text-blue-700 border border-blue-300'
    case 'ORPHAN_CITY':             return 'bg-indigo-100 text-indigo-700 border border-indigo-300'
    case 'GEO_ENTITY_DISCOVERY':    return 'bg-teal-100 text-teal-700 border border-teal-300'
    case 'EXTRACTION_FAILURE':
    case 'PROVIDER_PARSER_FAILURE':
    case 'NO_LOCATION_SIGNAL':
    case 'PROVIDER_NOISE':         return 'bg-gray-200 text-gray-600 border border-gray-400'
    default:                       return 'bg-gray-100 text-gray-500 border border-gray-300'
  }
}
