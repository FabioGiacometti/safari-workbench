-- Migration: 20260712_create_manual_merge_candidate.sql
-- Adds operator-proposed venue merges: a `manual` candidate_type and the
-- create_manual_merge_candidate() RPC.
--
-- Why:
--   The null_city generator (Safari: pipeline/generate-venue-candidates.js) only
--   proposes same-name + <200m + one-city-NULL pairs. Duplicates outside that
--   class (city-string variants, name variants, bad geocodes) can only be
--   resolved by a human picking the correct keep. This RPC lets an operator
--   create a venue_merge_candidates row by hand; it then rides the existing,
--   unchanged review_venue_merge_candidate → workbench_merge_venue_candidate
--   → workbench_rollback_venue_merge machinery.
--
-- Changes:
--   • Widen venue_merge_candidates_candidate_type_check to allow 'manual'
--     (verified 2026-07-12 via pg_get_constraintdef: the CHECK previously
--     allowed 'null_city', 'same_coords', 'fuzzy_name' — all three are preserved).
--   • create_manual_merge_candidate(p_venue_id_keep, p_venue_id_drop, p_actor,
--     p_override_reason) — service-role-only RPC that validates both venues are
--     active, guards against an existing pair (either orientation, ANY status,
--     because a UNIQUE index enforces one row per unordered pair regardless of
--     status), inserts a pending 'manual' candidate, and audits.
--
-- NOTE: index `venue_merge_candidates_pair_unique` on
--   (LEAST(keep,drop), GREATEST(keep,drop)) means a pair that was ever proposed
--   (even if rejected/rolled_back) cannot get a second row. The RPC surfaces
--   this as a clean `duplicate_candidate` error rather than a raw 23505. The
--   p_override_reason arg is accepted for signature-parity with other create
--   RPCs and recorded in the audit note, but it cannot bypass the unique index.
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.create_manual_merge_candidate(uuid, uuid, text, text);
--   ALTER TABLE venue_merge_candidates DROP CONSTRAINT IF EXISTS venue_merge_candidates_candidate_type_check;
--   ALTER TABLE venue_merge_candidates ADD  CONSTRAINT venue_merge_candidates_candidate_type_check
--     CHECK (candidate_type = ANY (ARRAY['null_city','same_coords','fuzzy_name']));

-- ─── Widen candidate_type CHECK ───────────────────────────────────────────────
-- Additive only: the three existing machine types stay valid, 'manual' is added.

ALTER TABLE venue_merge_candidates
  DROP CONSTRAINT IF EXISTS venue_merge_candidates_candidate_type_check;

ALTER TABLE venue_merge_candidates
  ADD  CONSTRAINT venue_merge_candidates_candidate_type_check
  CHECK (candidate_type = ANY (ARRAY['null_city', 'same_coords', 'fuzzy_name', 'manual']));

-- ─── RPC ─────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.create_manual_merge_candidate(
  p_venue_id_keep   uuid,
  p_venue_id_drop   uuid,
  p_actor           text,
  p_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_keep_name  text;
  v_keep_city  text;
  v_keep_merged uuid;
  v_drop_name  text;
  v_drop_city  text;
  v_drop_merged uuid;
  v_existing_status text;
  v_new_id     uuid;
BEGIN
  -- ── 1. Actor + basic argument validation ─────────────────────────────────
  IF p_actor IS NULL OR trim(p_actor) = '' THEN
    RAISE EXCEPTION 'invalid_actor::actor (operator email) is required';
  END IF;

  IF p_venue_id_keep IS NULL OR p_venue_id_drop IS NULL THEN
    RAISE EXCEPTION 'required:venue_id::both venue_id_keep and venue_id_drop are required';
  END IF;

  IF p_venue_id_keep = p_venue_id_drop THEN
    RAISE EXCEPTION 'invalid_value:venue_id::keep and drop must be different venues';
  END IF;

  -- ── 2. Both venues must exist and be active (not already merged) ──────────
  SELECT canonical_name, city, merged_into
    INTO v_keep_name, v_keep_city, v_keep_merged
    FROM venues WHERE id = p_venue_id_keep;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found:venue_id_keep::keep venue does not exist';
  END IF;
  IF v_keep_merged IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_status:venue_id_keep::keep venue is already merged';
  END IF;

  SELECT canonical_name, city, merged_into
    INTO v_drop_name, v_drop_city, v_drop_merged
    FROM venues WHERE id = p_venue_id_drop;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found:venue_id_drop::drop venue does not exist';
  END IF;
  IF v_drop_merged IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_status:venue_id_drop::drop venue is already merged';
  END IF;

  -- ── 3. Duplicate-pair guard (either orientation, ANY status) ─────────────
  -- The venue_merge_candidates_pair_unique index enforces one row per unordered
  -- pair regardless of status, so we check ALL statuses (not just live ones) and
  -- fail cleanly here rather than letting the INSERT raise a raw 23505. There is
  -- no override: the unique index cannot be bypassed. If the existing row is
  -- rejected/rolled_back, the operator must restore/re-review that row instead
  -- of proposing a new one.
  SELECT status INTO v_existing_status
  FROM venue_merge_candidates
  WHERE (
      (venue_id_keep = p_venue_id_keep AND venue_id_drop = p_venue_id_drop) OR
      (venue_id_keep = p_venue_id_drop AND venue_id_drop = p_venue_id_keep)
    )
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'duplicate_candidate::a merge candidate for this pair already exists (status: %); review that candidate instead of proposing a new one', v_existing_status;
  END IF;

  -- ── 4. INSERT the manual candidate ───────────────────────────────────────
  INSERT INTO venue_merge_candidates (
    candidate_type,
    venue_id_keep,
    venue_id_drop,
    confidence,
    status
  )
  VALUES (
    'manual',
    p_venue_id_keep,
    p_venue_id_drop,
    1.0,
    'pending'
  )
  RETURNING id INTO v_new_id;

  -- ── 5. Audit record ──────────────────────────────────────────────────────
  INSERT INTO editorial_actions (actor, action_type, entity_type, entity_id, after_state, notes)
  VALUES (
    p_actor,
    'merge_candidate_manually_proposed',
    'venue_merge_candidate',
    v_new_id::text,
    jsonb_build_object(
      'candidate_id',  v_new_id,
      'candidate_type','manual',
      'venue_id_keep', p_venue_id_keep,
      'keep_name',     v_keep_name,
      'keep_city',     v_keep_city,
      'venue_id_drop', p_venue_id_drop,
      'drop_name',     v_drop_name,
      'drop_city',     v_drop_city
    ),
    CASE
      WHEN p_override_reason IS NOT NULL AND trim(p_override_reason) != ''
      THEN 'override_reason: ' || trim(p_override_reason)
      ELSE NULL
    END
  );

  -- ── 6. Return ────────────────────────────────────────────────────────────
  RETURN jsonb_build_object(
    'ok',           TRUE,
    'candidate_id', v_new_id
  );

EXCEPTION
  WHEN OTHERS THEN RAISE;
END;
$$;

-- ─── Permissions ─────────────────────────────────────────────────────────────

REVOKE ALL     ON FUNCTION public.create_manual_merge_candidate(uuid, uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.create_manual_merge_candidate(uuid, uuid, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.create_manual_merge_candidate(uuid, uuid, text, text) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.create_manual_merge_candidate(uuid, uuid, text, text) TO service_role;

-- ─── Verification (run in a transaction and ROLLBACK to test without persisting) ──
-- BEGIN;
-- SELECT create_manual_merge_candidate(
--   '<keep-uuid>'::uuid, '<drop-uuid>'::uuid, 'test@example.com', null);
-- SELECT id, candidate_type, status, venue_id_keep, venue_id_drop
--   FROM venue_merge_candidates ORDER BY created_at DESC LIMIT 1;
-- SELECT actor, action_type, entity_id FROM editorial_actions ORDER BY created_at DESC LIMIT 1;
-- ROLLBACK;
