import { notFound, badRequest } from './errors.js'
import * as events from './handlers/events.js'
import * as venues from './handlers/venues.js'
import * as genres from './handlers/genres.js'
import * as discrepancies from './handlers/discrepancies.js'
import * as candidates from './handlers/candidates.js'
import * as conflicts from './handlers/conflicts.js'
import * as rules from './handlers/rules.js'

/**
 * Dispatches to the correct handler based on path segments and HTTP method.
 * pathSegments comes from req.query._path split on '/'.
 *
 * Routes:
 *   GET    []                                         → events.list
 *   POST   []                                         → events.create  (body = event fields)
 *   GET    ['facets']                                 → events.facets  (Loop 2.1 — provider/status facets)
 *   GET    ['events', 'facets']                       → events.facets  (same, explicit /events sub-path)
 *   GET    [id]                                       → events.get
 *   PATCH  [id]                                       → events.update
 *   POST   [id, 'publish']                            → events.publish
 *   POST   [id, 'cancel']                             → events.cancel
 *   GET    [id, 'audit']                              → events.audit
 *   POST   [id, 'hide']                               → events.hide    (Loop 1 — manual AND provider events)
 *   POST   [id, 'unhide']                             → events.unhide  (Loop 1 — manual AND provider events)
 *   GET    ['venues']                                 → venues.list
 *   POST   ['venues']                                 → venues.create
 *   GET    ['venues', 'search']                       → venues.search
 *   GET    ['venues', 'duplicates']                    → venues.duplicates (dup-group scan)
 *   GET    ['venues', venueId, 'discrepancies']       → discrepancies.listForVenue
 *   GET    ['venues', id]  (id is UUID)               → venues.detail
 *   PATCH  ['venues', id]  (id is UUID)               → venues.update
 *   GET    ['discrepancies']                          → discrepancies.list
 *   POST   ['discrepancies', id, 'resolve']           → discrepancies.resolve
 *   GET    ['venue-candidates']                       → candidates.list
 *   POST   ['venue-candidates']                       → candidates.create (manual merge proposal)
 *   POST   ['venue-candidates', id, 'approve']        → candidates.approve
 *   POST   ['venue-candidates', id, 'reject']         → candidates.reject
 *   POST   ['venue-candidates', id, 'restore-pending']→ candidates.restorePending
 *   POST   ['venue-candidates', id, 'merge']          → candidates.merge
 *   POST   ['venue-candidates', id, 'rollback']       → candidates.rollback
 *   GET    ['conflicts']                              → conflicts.list
 *   GET    ['conflicts', id, 'events']                → conflicts.events
 *   GET    ['conflicts', id, 'rules']                 → conflicts.rules
 *   GET    ['geo-entities']                           → conflicts.geoEntities
 *   POST   ['geo-entities']                           → conflicts.createGeoEntity
 *   GET    ['geo-lookup']                             → conflicts.geoLookup (Nominatim proxy)
 *   POST   ['conflicts', id, 'in-review']             → conflicts.inReview
 *   POST   ['conflicts', id, 'dismiss']               → conflicts.dismiss
 *   POST   ['conflicts', id, 'provider-bug']          → conflicts.providerBug
 *   POST   ['conflicts', id, 'resolve-rule']          → conflicts.resolveRule
 *   POST   ['conflicts', id, 'resolve-venue-geo']     → conflicts.resolveVenueGeo
 *   POST   ['conflicts', id, 'resolve-discovery']     → conflicts.resolveDiscovery
 *   POST   ['conflicts', id, 'reconcile']             → conflicts.reconcileVenueGeo
 *   GET    ['genres']                                 → genres.list
 *   GET    ['venues', venueId, 'genres']              → genres.getForVenue
 *   PUT    ['venues', venueId, 'genres']              → genres.setForVenue
 *   GET    ['rules']                                  → rules.list
 *   GET    ['rules', id]                              → rules.detail
 *   POST   ['rules', id, 'disable']                   → rules.disable
 *   POST   ['rules', id, 'enable']                    → rules.enable
 *   POST   ['rules', id, 'correct']                   → rules.correct
 */
export async function route(req, res, user, pathSegments) {
  const [seg0, seg1, seg2, seg3] = pathSegments
  const { method } = req

  // UUID pattern — used to distinguish /venues/:id from /venues/search
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  // /api/admin/venue-candidates          — GET: list; POST: propose manual merge
  if (seg0 === 'venue-candidates' && !seg1) {
    if (method === 'GET')  return candidates.list(req, res, user)
    if (method === 'POST') return candidates.create(req, res, user)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/venue-candidates/:id/approve|reject|restore-pending|merge|rollback
  if (seg0 === 'venue-candidates' && seg1 && seg2 && !seg3) {
    if (method !== 'POST') return badRequest(res, 'method_not_allowed')
    if (seg2 === 'approve')         return candidates.approve(req, res, user, seg1)
    if (seg2 === 'reject')          return candidates.reject(req, res, user, seg1)
    if (seg2 === 'restore-pending') return candidates.restorePending(req, res, user, seg1)
    if (seg2 === 'merge')           return candidates.merge(req, res, user, seg1)
    if (seg2 === 'rollback')        return candidates.rollback(req, res, user, seg1)
    return notFound(res)
  }

  // /api/admin/rules
  if (seg0 === 'rules' && !seg1) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return rules.list(req, res, user)
  }

  // /api/admin/rules/:id
  if (seg0 === 'rules' && seg1 && !seg2) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return rules.detail(req, res, user, seg1)
  }

  // /api/admin/rules/:id/disable|enable|correct
  if (seg0 === 'rules' && seg1 && seg2 && !seg3) {
    if (method !== 'POST') return badRequest(res, 'method_not_allowed')
    if (seg2 === 'disable') return rules.disable(req, res, user, seg1)
    if (seg2 === 'enable')  return rules.enable(req, res, user, seg1)
    if (seg2 === 'correct') return rules.correct(req, res, user, seg1)
    return notFound(res)
  }

  // /api/admin/genres
  if (seg0 === 'genres' && !seg1) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return genres.list(req, res, user)
  }

  // /api/admin/geo-entities          — GET: full list or ?q= search; POST: create new entity
  // /api/admin/geo-entities/search   — explicit search sub-path
  if (seg0 === 'geo-entities' && !seg1) {
    if (method === 'GET')  return conflicts.geoEntities(req, res, user)
    if (method === 'POST') return conflicts.createGeoEntity(req, res, user)
    return badRequest(res, 'method_not_allowed')
  }
  if (seg0 === 'geo-entities' && seg1 === 'search' && !seg2) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return conflicts.geoEntitySearch(req, res, user)
  }

  // /api/admin/geo-lookup?q=  — external place lookup (Nominatim proxy)
  if (seg0 === 'geo-lookup' && !seg1) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return conflicts.geoLookup(req, res, user)
  }

  // /api/admin/conflicts  (list)
  if (seg0 === 'conflicts' && !seg1) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return conflicts.list(req, res, user)
  }

  // /api/admin/conflicts/:id/events|rules
  if (seg0 === 'conflicts' && seg1 && seg2 && !seg3) {
    if (method === 'GET') {
      if (seg2 === 'events') return conflicts.events(req, res, user, seg1)
      if (seg2 === 'rules')  return conflicts.rules(req, res, user, seg1)
      return notFound(res)
    }
    if (method === 'POST') {
      if (seg2 === 'in-review')          return conflicts.inReview(req, res, user, seg1)
      if (seg2 === 'dismiss')            return conflicts.dismiss(req, res, user, seg1)
      if (seg2 === 'provider-bug')       return conflicts.providerBug(req, res, user, seg1)
      if (seg2 === 'resolve-rule')       return conflicts.resolveRule(req, res, user, seg1)
      if (seg2 === 'resolve-venue-geo')  return conflicts.resolveVenueGeo(req, res, user, seg1)
      if (seg2 === 'resolve-discovery')  return conflicts.resolveDiscovery(req, res, user, seg1)
      if (seg2 === 'reconcile')          return conflicts.reconcileVenueGeo(req, res, user, seg1)
      return notFound(res)
    }
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/discrepancies
  if (seg0 === 'discrepancies' && !seg1) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return discrepancies.list(req, res, user)
  }

  // /api/admin/discrepancies/:id/resolve
  if (seg0 === 'discrepancies' && seg1 && seg2 === 'resolve' && !seg3) {
    if (method !== 'POST') return badRequest(res, 'method_not_allowed')
    return discrepancies.resolve(req, res, user, seg1)
  }

  // /api/admin/venues  (list / create)
  if (seg0 === 'venues' && !seg1) {
    if (method === 'GET')  return venues.list(req, res, user)
    if (method === 'POST') return venues.create(req, res, user)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/venues/search
  if (seg0 === 'venues' && seg1 === 'search' && !seg2) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return venues.search(req, res, user)
  }

  // /api/admin/venues/duplicates
  if (seg0 === 'venues' && seg1 === 'duplicates' && !seg2) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return venues.duplicates(req, res, user)
  }

  // /api/admin/venues/:venueId/discrepancies
  if (seg0 === 'venues' && seg1 && seg2 === 'discrepancies' && !seg3) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return discrepancies.listForVenue(req, res, user, seg1)
  }

  // /api/admin/venues/:venueId/genres
  if (seg0 === 'venues' && seg1 && seg2 === 'genres' && !seg3) {
    if (method === 'GET') return genres.getForVenue(req, res, user, seg1)
    if (method === 'PUT') return genres.setForVenue(req, res, user, seg1)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/venues/:id  (detail / update)
  if (seg0 === 'venues' && seg1 && !seg2 && UUID_RE.test(seg1)) {
    if (method === 'GET')   return venues.detail(req, res, user, seg1)
    if (method === 'PATCH') return venues.update(req, res, user, seg1)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin  (event list + create)
  if (!seg0) {
    if (method === 'GET')  return events.list(req, res, user)
    if (method === 'POST') return events.create(req, res, user)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/events  — kept for explicit /events sub-path
  if (seg0 === 'events' && !seg1) {
    if (method === 'GET')  return events.list(req, res, user)
    if (method === 'POST') return events.create(req, res, user)
    return badRequest(res, 'method_not_allowed')
  }

  // /api/admin/events/facets  and  /api/admin/facets — read-only provider/status
  // facet metadata for the unified catalog (Loop 2.1). Must be checked before
  // the generic id/action dispatch below, or "facets" would be misread as an
  // event id under the /api/admin/:id shorthand.
  if ((seg0 === 'events' && seg1 === 'facets' && !seg2) || (seg0 === 'facets' && !seg1)) {
    if (method !== 'GET') return badRequest(res, 'method_not_allowed')
    return events.facets(req, res, user)
  }

  // /api/admin/events/:id  or  /api/admin/:id
  const id = (seg0 === 'events' && seg1) ? seg1 : (seg0 !== 'venues' ? seg0 : null)
  const action = (seg0 === 'events' && seg1) ? seg2 : (seg0 !== 'venues' ? seg1 : null)

  if (!id) return notFound(res)

  if (!action) {
    if (method === 'GET')   return events.get(req, res, user, id)
    if (method === 'PATCH') return events.update(req, res, user, id)
    return badRequest(res, 'method_not_allowed')
  }

  if (action === 'publish' && method === 'POST') return events.publish(req, res, user, id)
  if (action === 'cancel'  && method === 'POST') return events.cancel(req, res, user, id)
  if (action === 'audit'   && method === 'GET')  return events.audit(req, res, user, id)
  if (action === 'hide'    && method === 'POST') return events.hide(req, res, user, id)
  if (action === 'unhide'  && method === 'POST') return events.unhide(req, res, user, id)

  return notFound(res)
}
