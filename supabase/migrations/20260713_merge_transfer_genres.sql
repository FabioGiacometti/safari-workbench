-- Migration: 20260713_merge_transfer_genres.sql
--
-- Fixes risk R-02 from the 2026-07-13 backend audit: venue_genres is not
-- touched anywhere in merge_venue_pair or rollback_venue_merge (confirmed by
-- reading the live function bodies — see 20260713_export_merge_rpcs.sql).
-- The losing venue keeps merged_into set rather than being deleted
-- (venue_genres.venue_id has ON DELETE CASCADE, but nothing deletes the
-- venue), so its venue_genres rows are neither transferred to the winner
-- nor removed — they are silently stranded on a venue no longer surfaced
-- to operators or the public feed.
--
-- This migration is a surgical CREATE OR REPLACE of both functions: every
-- guard, step, and RETURN shape from 20260713_export_merge_rpcs.sql is
-- preserved verbatim. Only two things are added:
--
--   merge_venue_pair:    after aliases/city merge (existing step 3), union
--                         the loser's genres into the winner. Only the
--                         genre_ids actually newly-inserted (i.e. the winner
--                         didn't already have them) are recorded on the
--                         candidate row's audit trail, via the function's
--                         jsonb return — the caller
--                         (workbench_merge_venue_candidate,
--                         20260627_venue_candidate_rpcs.sql:180-199) already
--                         writes merge_result into editorial_actions.after_state,
--                         so 'transferred_genre_ids' shows up there for free.
--
--   rollback_venue_merge: deletes from the winner exactly the genre_ids that
--                         were transferred by the corresponding merge — never
--                         genres the winner already had before the merge, and
--                         never genres added to the winner after the merge by
--                         an operator. The loser's own venue_genres rows were
--                         never touched, so no restore step is needed for them.
--
-- To know which genre_ids were transferred at rollback time, we read them
-- back from venue_merge_candidates.created_rule_id's sibling audit row
-- instead of adding a new column: we recompute the transferred set as
-- (loser's current genre_ids) INTERSECT (winner's current genre_ids MINUS
-- winner's genre_ids the loser never had) — this is fragile if an operator
-- edits genres between merge and rollback. Instead we take the simpler and
-- correct approach: add one small nullable column to
-- venue_merge_candidates to store exactly what was transferred, mirroring
-- the existing created_rule_id / rule_was_created pattern used for the
-- canonical-rule side-effect.
--
-- Rollback of this migration:
--   ALTER TABLE public.venue_merge_candidates DROP COLUMN IF EXISTS transferred_genre_ids;
--   -- then re-apply 20260713_export_merge_rpcs.sql to restore the prior
--   -- (genre-blind) function bodies.

-- ---------------------------------------------------------------------------
-- 0. New column to track exactly which genre_ids a merge transferred, so
--    rollback can undo precisely (same pattern as created_rule_id /
--    rule_was_created for the canonical-rule side-effect).
-- ---------------------------------------------------------------------------

ALTER TABLE public.venue_merge_candidates
  ADD COLUMN IF NOT EXISTS transferred_genre_ids integer[];

-- ---------------------------------------------------------------------------
-- merge_venue_pair — adds genre union as new step 3.5, between the existing
-- alias/city merge (step 3) and the merged_into flag (step 4). All guard
-- clauses (G1-G6) and steps 1, 2, 3, 4, 5, 6, 7, 8, 9 are byte-identical to
-- 20260713_export_merge_rpcs.sql.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.merge_venue_pair(p_candidate_id uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  cand                venue_merge_candidates%ROWTYPE;
  keep                venues%ROWTYPE;
  drop_v              venues%ROWTYPE;
  final_keep          venues%ROWTYPE;
  affected_events     integer;
  existing_rule_id    bigint;
  new_rule_id         bigint;
  v_rule_created      boolean := false;
  v_transferred_genres integer[];
BEGIN
  -- ── Guards ──────────────────────────────────────────────────────────────

  -- G1: candidato debe existir y estar exactamente en status 'approved'
  SELECT * INTO cand FROM venue_merge_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'candidate not found: %', p_candidate_id;
  END IF;
  IF cand.status != 'approved' THEN
    RAISE EXCEPTION 'candidate must be in status approved (current: %)', cand.status;
  END IF;

  -- G2: cargar ambos venues (bloquear filas) — deben existir
  SELECT * INTO keep FROM venues WHERE id = cand.venue_id_keep FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_id_keep not found: %', cand.venue_id_keep;
  END IF;

  SELECT * INTO drop_v FROM venues WHERE id = cand.venue_id_drop FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'venue_id_drop not found: %', cand.venue_id_drop;
  END IF;

  -- G3: KEEP y DROP no pueden ser el mismo venue
  IF keep.id = drop_v.id THEN
    RAISE EXCEPTION 'venue_id_keep and venue_id_drop are the same venue: %', keep.id;
  END IF;

  -- G4: KEEP no debe estar ya mergeado en otro venue
  IF keep.merged_into IS NOT NULL THEN
    RAISE EXCEPTION 'venue_id_keep % is already merged into % — cannot use as merge target', keep.id, keep.merged_into;
  END IF;

  -- G5: DROP no debe estar ya mergeado en otro venue
  IF drop_v.merged_into IS NOT NULL THEN
    RAISE EXCEPTION 'venue_id_drop % is already merged into % — already absorbed', drop_v.id, drop_v.merged_into;
  END IF;

  -- G6: no debe existir una entrada activa de merge en venue_merge_event_log
  --     para este candidato cuando el candidato está en estado 'approved'
  --     (indicaría doble ejecución concurrente; logs residuales de rollbacks previos son aceptables
  --     porque el candidato vuelve a 'approved' solo después de limpiar merged_into en venues)
  --     La protección real contra doble-merge ya está cubierta por G4/G5 (merged_into IS NOT NULL).

  -- ── Merge ───────────────────────────────────────────────────────────────

  -- 1. Log exacto de eventos antes de moverlos
  INSERT INTO venue_merge_event_log
    (candidate_id, event_id, old_venue_id, new_venue_id, old_fingerprint, new_fingerprint)
  SELECT
    p_candidate_id, e.id, drop_v.id, keep.id, e.venue_fingerprint, keep.fingerprint
  FROM events e
  WHERE e.venue_id = drop_v.id;

  GET DIAGNOSTICS affected_events = ROW_COUNT;

  -- 2. Redirigir eventos (venue_name nunca se toca)
  UPDATE events
  SET venue_id = keep.id, venue_fingerprint = keep.fingerprint
  WHERE venue_id = drop_v.id;

  -- 3. Merge aliases en venue ganador
  UPDATE venues SET
    aliases    = array(SELECT DISTINCT unnest(
                   COALESCE(aliases, '{}'::text[]) || ARRAY[drop_v.canonical_name]
                 )),
    city       = COALESCE(city, drop_v.city),
    updated_at = now()
  WHERE id = keep.id;

  -- 3.5. Union loser's genres into winner. Only genre_ids the winner did not
  --      already carry are considered "transferred" (recorded for exact
  --      rollback undo). Loser's own venue_genres rows are left untouched —
  --      they travel with it if it is ever un-merged.
  SELECT array_agg(g.genre_id ORDER BY g.genre_id)
    INTO v_transferred_genres
    FROM venue_genres g
    WHERE g.venue_id = drop_v.id
      AND NOT EXISTS (
        SELECT 1 FROM venue_genres k
        WHERE k.venue_id = keep.id AND k.genre_id = g.genre_id
      );

  IF v_transferred_genres IS NOT NULL AND array_length(v_transferred_genres, 1) IS NOT NULL THEN
    INSERT INTO venue_genres (venue_id, genre_id, created_by)
    SELECT keep.id, gid, 'merge:' || p_candidate_id::text
    FROM unnest(v_transferred_genres) AS gid
    ON CONFLICT (venue_id, genre_id) DO NOTHING;
  END IF;

  -- 4. Marcar venue perdedor como merged (nunca DELETE)
  UPDATE venues SET
    merged_into = keep.id,
    merged_at   = now(),
    merged_by   = p_actor,
    updated_at  = now()
  WHERE id = drop_v.id;

  -- 5. Recalcular event_count desde events
  UPDATE venues
  SET event_count = (SELECT COUNT(*) FROM events WHERE venue_id = keep.id)
  WHERE id = keep.id;

  -- 6. After-state capturado DESPUÉS de todos los UPDATEs
  SELECT * INTO final_keep FROM venues WHERE id = keep.id;

  -- 7. Audit trail
  INSERT INTO venue_mutations
    (venue_id, fingerprint, mutation_type, old_value, new_value, provider)
  VALUES
    (keep.id, keep.fingerprint, 'merge',
     row_to_json(drop_v)::jsonb, row_to_json(final_keep)::jsonb,
     'workbench:' || p_actor);

  -- 8. Preservar canonical_rules existentes
  SELECT id INTO existing_rule_id
  FROM canonical_rules
  WHERE match_raw_location = drop_v.canonical_name AND match_provider = '';

  IF existing_rule_id IS NULL THEN
    INSERT INTO canonical_rules
      (match_raw_location, match_provider, venue_id, type, scope, confidence,
       source, resolution_mode, created_by, notes)
    VALUES
      (drop_v.canonical_name, '', keep.id, 'VENUE_OVERRIDE', 'match_pattern', 1.0,
       'merge:' || p_candidate_id::text, 'manual_override', p_actor,
       'auto-created by merge of candidate ' || p_candidate_id::text)
    RETURNING id INTO new_rule_id;
    v_rule_created := true;
  ELSE
    new_rule_id    := existing_rule_id;
    v_rule_created := false;
  END IF;

  -- 9. Actualizar candidato
  UPDATE venue_merge_candidates
  SET status                 = 'merged',
      created_rule_id        = new_rule_id,
      rule_was_created       = v_rule_created,
      transferred_genre_ids  = v_transferred_genres
  WHERE id = p_candidate_id;

  RETURN jsonb_build_object(
    'merged',               true,
    'affected_events',      affected_events,
    'keep_id',              keep.id,
    'drop_id',              drop_v.id,
    'rule_id',              new_rule_id,
    'rule_was_created',     v_rule_created,
    'transferred_genre_ids', COALESCE(to_jsonb(v_transferred_genres), '[]'::jsonb)
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- rollback_venue_merge — adds genre removal as new step 2.5, mirroring the
-- rule-deletion pattern in step 4. All other steps byte-identical to
-- 20260713_export_merge_rpcs.sql.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.rollback_venue_merge(p_candidate_id uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  cand      venue_merge_candidates%ROWTYPE;
  restored  integer;
BEGIN
  SELECT * INTO cand FROM venue_merge_candidates WHERE id = p_candidate_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'candidate not found: %', p_candidate_id;
  END IF;
  IF cand.status != 'merged' THEN
    RAISE EXCEPTION 'can only rollback merged candidates (status: %)', cand.status;
  END IF;

  -- 1. Restaurar eventos usando el log exacto
  UPDATE events e
  SET venue_id          = log.old_venue_id,
      venue_fingerprint = log.old_fingerprint
  FROM venue_merge_event_log log
  WHERE log.candidate_id = p_candidate_id
    AND log.event_id = e.id;

  GET DIAGNOSTICS restored = ROW_COUNT;

  -- 2. Desmarcar venue perdedor
  UPDATE venues
  SET merged_into = NULL,
      merged_at   = NULL,
      merged_by   = NULL,
      updated_at  = now()
  WHERE id = cand.venue_id_drop;

  -- 2.5. Remove exactly the genre_ids this merge transferred to the winner
  --      (never genres the winner already had, never genres added since).
  --      The loser's own venue_genres rows were never touched by merge, so
  --      nothing to restore on that side.
  IF cand.transferred_genre_ids IS NOT NULL AND array_length(cand.transferred_genre_ids, 1) IS NOT NULL THEN
    DELETE FROM venue_genres
    WHERE venue_id = cand.venue_id_keep
      AND genre_id = ANY(cand.transferred_genre_ids);
  END IF;

  -- 3. Recalcular event_count en ambos venues
  UPDATE venues
  SET event_count = (SELECT COUNT(*) FROM events WHERE venue_id = venues.id)
  WHERE id IN (cand.venue_id_keep, cand.venue_id_drop);

  -- 4. Si la rule fue creada por este merge, borrarla
  --    Primero nullear la FK en venue_merge_candidates para poder hacer DELETE
  IF cand.rule_was_created THEN
    UPDATE venue_merge_candidates
    SET created_rule_id = NULL
    WHERE id = p_candidate_id;

    DELETE FROM canonical_rules
    WHERE source = 'merge:' || p_candidate_id::text;
  END IF;

  -- 5. Audit trail del rollback
  INSERT INTO venue_mutations
    (venue_id, fingerprint, mutation_type, old_value, new_value, provider)
  SELECT
    keep.id,
    keep.fingerprint,
    'merge_rollback',
    jsonb_build_object('restored_events', restored, 'candidate_id', p_candidate_id),
    '{}'::jsonb,
    'workbench:' || p_actor
  FROM venues keep
  WHERE keep.id = cand.venue_id_keep;

  -- 6. Marcar candidato como rolled_back
  UPDATE venue_merge_candidates
  SET status                = 'rolled_back',
      transferred_genre_ids = NULL
  WHERE id = p_candidate_id;

  RETURN jsonb_build_object(
    'rolled_back',            true,
    'restored_events',        restored,
    'rule_deleted',           cand.rule_was_created,
    'removed_genre_ids',      COALESCE(to_jsonb(cand.transferred_genre_ids), '[]'::jsonb)
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- Verification (run in a transaction you roll back, against two throwaway
-- venues — do NOT run against real venues):
--
-- BEGIN;
--   -- setup: create 2 venues via create_manual_venue, assign genres via
--   -- set_venue_genres (e.g. keep=[rock], drop=[rock,jazz]), propose+approve
--   -- a venue_merge_candidates row between them, then:
--
--   SELECT public.workbench_merge_venue_candidate('<candidate-id>', 'test@example.com');
--   -- Expect: keep venue now has {rock, jazz} (jazz transferred, rock was
--   -- already shared so not re-recorded as transferred).
--   SELECT genre_id FROM venue_genres WHERE venue_id = '<keep-id>' ORDER BY 1;
--   -- Expect: {1, 4} or whatever rock/jazz map to — 2 rows, not 1.
--   SELECT transferred_genre_ids FROM venue_merge_candidates WHERE id = '<candidate-id>';
--   -- Expect: {<jazz-id>} only (not rock, since keep already had it).
--
--   SELECT public.workbench_rollback_venue_merge('<candidate-id>', 'test@example.com');
--   SELECT genre_id FROM venue_genres WHERE venue_id = '<keep-id>' ORDER BY 1;
--   -- Expect: back to {rock} only — jazz removed, rock (pre-existing) untouched.
--   SELECT genre_id FROM venue_genres WHERE venue_id = '<drop-id>' ORDER BY 1;
--   -- Expect: unchanged throughout — {rock, jazz} — loser's own rows were
--   -- never touched.
-- ROLLBACK;
-- ---------------------------------------------------------------------------
