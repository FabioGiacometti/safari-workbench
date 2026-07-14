-- Migration: 20260713_export_merge_rpcs.sql
--
-- Purpose: EXPORT ONLY — no schema/behavior change.
--
-- merge_venue_pair(uuid, text) and rollback_venue_merge(uuid, text) were
-- created directly against the live database before this repo's migration
-- history was established as the source of truth. They are called by
-- workbench_merge_venue_candidate / workbench_rollback_venue_merge
-- (supabase/migrations/20260627_venue_candidate_rpcs.sql:177,254) but their
-- own bodies were never tracked in this repo — see the 2026-07-13 backend
-- audit, risk R-03.
--
-- This migration captures the exact live bodies verbatim (retrieved via
-- pg_get_functiondef against project zvtpamjbiqsfrmiuyidl on 2026-07-13) so
-- they are auditable and versioned going forward. It changes nothing —
-- CREATE OR REPLACE with identical bodies is a no-op against the live DB.
--
-- Do NOT apply this file if you are not also confirming it is byte-for-byte
-- identical to the live functions first (see Verification below) — if it
-- has drifted, that itself is a finding, not something to silently paper
-- over by applying this file.
--
-- venue_merge_event_log (referenced by both functions, also untracked):
--   id               uuid        NOT NULL DEFAULT gen_random_uuid()  PK
--   candidate_id     uuid        NOT NULL  REFERENCES venue_merge_candidates(id)
--   event_id         text        NOT NULL
--   old_venue_id     uuid        NOT NULL
--   new_venue_id     uuid        NOT NULL
--   old_fingerprint  text
--   new_fingerprint  text
--   merged_at        timestamptz DEFAULT now()
-- (No CREATE TABLE for venue_merge_event_log exists in this repo either —
-- recorded here as documentation only; not created by this migration.)
--
-- Rollback: this migration is documentation-equivalent (identical
-- CREATE OR REPLACE). Reverting it has no effect on live behavior since the
-- functions already existed with this exact body before this file was
-- applied.

-- ---------------------------------------------------------------------------
-- merge_venue_pair
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.merge_venue_pair(p_candidate_id uuid, p_actor text)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $function$
DECLARE
  cand             venue_merge_candidates%ROWTYPE;
  keep             venues%ROWTYPE;
  drop_v           venues%ROWTYPE;
  final_keep       venues%ROWTYPE;
  affected_events  integer;
  existing_rule_id bigint;
  new_rule_id      bigint;
  v_rule_created   boolean := false;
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
  SET status           = 'merged',
      created_rule_id  = new_rule_id,
      rule_was_created = v_rule_created
  WHERE id = p_candidate_id;

  RETURN jsonb_build_object(
    'merged',           true,
    'affected_events',  affected_events,
    'keep_id',          keep.id,
    'drop_id',          drop_v.id,
    'rule_id',          new_rule_id,
    'rule_was_created', v_rule_created
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- rollback_venue_merge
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
  SET status = 'rolled_back'
  WHERE id = p_candidate_id;

  RETURN jsonb_build_object(
    'rolled_back',     true,
    'restored_events', restored,
    'rule_deleted',    cand.rule_was_created
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- Verification (run in the SQL editor before applying, or after — should be
-- a no-op diff either way since this file is a verbatim capture):
--
-- SELECT pg_get_functiondef('public.merge_venue_pair'::regproc)
--      = (SELECT prosrc FROM pg_proc WHERE proname = 'merge_venue_pair');
--   -- (informal spot check only — the true check is a manual byte diff of
--   --  this file's function bodies against a fresh pg_get_functiondef pull)
-- ---------------------------------------------------------------------------
