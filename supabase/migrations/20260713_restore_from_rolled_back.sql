-- Migration: 20260713_restore_from_rolled_back.sql
--
-- Allows restore_pending to transition a candidate from 'rolled_back' back to
-- 'pending', in addition to the existing 'approved'/'rejected' sources.
--
-- Why: the duplicate-pair guard in create_manual_merge_candidate blocks
-- proposing a new candidate for a pair that already has ANY candidate row
-- (any status, either orientation). A rolled_back candidate therefore
-- permanently blocks that pair from ever being merged again — the operator
-- can neither re-propose (duplicate_candidate) nor restore (the transition
-- was forbidden). This surfaced live cleaning up the CC Bula centroid tangle:
-- after rolling back a legitimate merge to untangle it from bad ones, the
-- legitimate pair could not be re-merged at all.
--
-- This is a surgical CREATE OR REPLACE of review_venue_merge_candidate. The
-- ONLY change vs. 20260627_venue_candidate_rpcs.sql is the restore_pending
-- guard: 'approved','rejected' → 'approved','rejected','rolled_back'.
-- Everything else (approve/reject transitions, audit, grants, signature) is
-- byte-identical.
--
-- Restore of merge/rollback state integrity: restoring a rolled_back
-- candidate to pending only changes the candidate row's status. The rollback
-- already fully reverted the venues/events/genres/rule, so a restored
-- candidate is a clean pending proposal again — approving+merging it re-runs
-- merge_venue_pair from scratch (which re-guards on merged_into etc.). No
-- venue/event state is touched by this transition.
--
-- Rollback of this migration: re-apply 20260627_venue_candidate_rpcs.sql
-- (its review_venue_merge_candidate has the narrower guard).

CREATE OR REPLACE FUNCTION public.review_venue_merge_candidate(
  p_candidate_id uuid,
  p_action       text,   -- 'approve' | 'reject' | 'restore_pending'
  p_reason       text,   -- required for 'reject'; ignored otherwise
  p_actor        text    -- verified operator email from server session
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  cand       venue_merge_candidates%ROWTYPE;
  new_status text;
  ea_action  text;
BEGIN
  -- ── Input validation ───────────────────────────────────────────────────────
  IF p_actor IS NULL OR trim(p_actor) = '' THEN
    RAISE EXCEPTION 'invalid_actor::actor must not be empty';
  END IF;

  IF p_action NOT IN ('approve', 'reject', 'restore_pending') THEN
    RAISE EXCEPTION 'invalid_action::allowed: approve, reject, restore_pending';
  END IF;

  IF p_action = 'reject' AND (p_reason IS NULL OR trim(p_reason) = '') THEN
    RAISE EXCEPTION 'missing_reason::rejection reason is required';
  END IF;

  -- ── Lock candidate row ─────────────────────────────────────────────────────
  SELECT * INTO cand
  FROM venue_merge_candidates
  WHERE id = p_candidate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found::candidate not found: %', p_candidate_id;
  END IF;

  -- ── Transition table ───────────────────────────────────────────────────────
  IF p_action = 'approve' THEN
    IF cand.status != 'pending' THEN
      RAISE EXCEPTION 'invalid_transition::approve requires pending (current: %)', cand.status;
    END IF;
    new_status := 'approved';
    ea_action  := 'candidate_approved';

  ELSIF p_action = 'reject' THEN
    IF cand.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'invalid_transition::reject requires pending or approved (current: %)', cand.status;
    END IF;
    new_status := 'rejected';
    ea_action  := 'candidate_rejected';

  ELSIF p_action = 'restore_pending' THEN
    -- CHANGED: rolled_back added as a valid source (was: approved, rejected).
    -- A rolled_back candidate is otherwise permanently un-reusable because the
    -- duplicate-pair guard blocks re-proposing the same pair.
    IF cand.status NOT IN ('approved', 'rejected', 'rolled_back') THEN
      RAISE EXCEPTION 'invalid_transition::restore_pending requires approved, rejected, or rolled_back (current: %)', cand.status;
    END IF;
    new_status := 'pending';
    ea_action  := 'candidate_restored_pending';
  END IF;

  -- ── Apply state change ─────────────────────────────────────────────────────
  UPDATE venue_merge_candidates
  SET
    status           = new_status,
    rejection_reason = CASE
                         WHEN p_action = 'reject'          THEN p_reason
                         WHEN p_action = 'restore_pending' THEN NULL
                         ELSE rejection_reason
                       END
  WHERE id = p_candidate_id;

  -- ── Atomic audit entry ─────────────────────────────────────────────────────
  INSERT INTO editorial_actions
    (actor, action_type, entity_type, entity_id, before_state, after_state, notes)
  VALUES (
    p_actor,
    ea_action,
    'venue_merge_candidate',
    p_candidate_id::text,
    jsonb_build_object('status', cand.status, 'rejection_reason', cand.rejection_reason),
    jsonb_build_object(
      'status', new_status,
      'rejection_reason', CASE WHEN p_action = 'reject' THEN p_reason ELSE NULL END
    ),
    CASE WHEN p_action = 'reject' THEN p_reason ELSE NULL END
  );

  -- ── Return authoritative state ─────────────────────────────────────────────
  RETURN jsonb_build_object(
    'ok',               true,
    'candidate_id',     p_candidate_id,
    'action',           p_action,
    'previous_status',  cand.status,
    'new_status',       new_status
  );
END;
$$;

REVOKE ALL  ON FUNCTION public.review_venue_merge_candidate(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_venue_merge_candidate(uuid, text, text, text) TO service_role;

-- ---------------------------------------------------------------------------
-- Verification (run after applying):
--
-- -- Restore a rolled_back candidate (e.g. ebab0173 CC Bula pair):
-- SELECT review_venue_merge_candidate(
--   'ebab0173-104e-4205-a0f4-28a817f76646', 'restore_pending', NULL,
--   '<operator-email>');
-- -- Expect: {ok:true, previous_status:'rolled_back', new_status:'pending'}
-- SELECT status FROM venue_merge_candidates WHERE id='ebab0173-104e-4205-a0f4-28a817f76646';
-- -- Expect: pending
-- ---------------------------------------------------------------------------
