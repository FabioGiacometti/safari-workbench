-- Migration: 20260711_create_geo_entity.sql
--
-- Adds create_geo_entity() — lets an operator create a new geo_entities row
-- (city/state/country) directly from the Workbench conflict-resolution UI.
--
-- Context: operators resolving UNMATCHED conflicts could only ever search
-- EXISTING geo_entities rows (via GeoEntityCombobox) — there was no path to
-- add a genuinely new place (e.g. "Villa Dolores", a real Córdoba-province
-- town absent from the 869-row seed set). The GEO_ENTITY_DISCOVERY approval
-- flow (resolve_conflict_discovery) has the same gap: it only flips a
-- geo_entity_candidates status and leaves the operator with no way to
-- actually create the entity it approved.
--
-- Mirrors create_manual_venue's conventions exactly: service-role-only RPC,
-- explicit field validation, duplicate guard with an override escape hatch,
-- editorial_actions audit row, actor derived server-side only.
--
-- ascii_name is auto-derived (translate()-based accent strip, same map used
-- by create_manual_venue's fingerprint generation and by _geoEntitySearch's
-- accent-insensitive matching) so a newly created row is immediately
-- searchable without a separate backfill step.
--
-- id follows the existing convention observed across all 869 seeded rows:
-- geo::{level}::{slug}[-{country_code}].
--
-- ROLLBACK:
--   DROP FUNCTION IF EXISTS public.create_geo_entity(jsonb, text, text);
-- (Pure-additive — no table/column changes; geo_entities already exists.)

CREATE OR REPLACE FUNCTION public.create_geo_entity(
  p_fields          jsonb,
  p_actor           text,
  p_override_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_display_name   text             := NULL;
  v_level          text             := NULL;
  v_country_code   text             := NULL;
  v_region         text             := NULL;
  v_lat            double precision := NULL;
  v_lng            double precision := NULL;
  v_has_country_code boolean := FALSE;
  v_has_region       boolean := FALSE;
  v_has_lat          boolean := FALSE;
  v_has_lng          boolean := FALSE;
  v_key          text;
  v_val_raw      jsonb;
  v_ascii_name   text;
  v_slug         text;
  v_id_base      text;
  v_new_id       text;
  v_id_counter   integer := 2;
  v_allowed_keys text[] := ARRAY[
    'display_name','level','country_code','region','lat','lng'
  ];
BEGIN
  -- 0. Validate actor
  IF p_actor IS NULL OR trim(p_actor) = '' THEN
    RAISE EXCEPTION 'invalid actor::must not be empty';
  END IF;

  -- 1. Validate input presence
  IF p_fields IS NULL OR p_fields = '{}'::jsonb THEN
    RAISE EXCEPTION 'empty fields::no fields provided';
  END IF;

  -- 2. Reject unknown keys
  FOR v_key IN SELECT jsonb_object_keys(p_fields) LOOP
    IF NOT (v_key = ANY(v_allowed_keys)) THEN
      RAISE EXCEPTION 'unknown field:%:not in allowed list', v_key;
    END IF;
  END LOOP;

  -- 3. Require display_name and level
  IF NOT (p_fields ? 'display_name') THEN
    RAISE EXCEPTION 'required:display_name:display_name is required';
  END IF;
  IF NOT (p_fields ? 'level') THEN
    RAISE EXCEPTION 'required:level:level is required';
  END IF;

  -- 4. Extract and validate fields
  v_val_raw := p_fields -> 'display_name';
  IF v_val_raw = 'null'::jsonb THEN
    RAISE EXCEPTION 'invalid_value:display_name:must not be null';
  END IF;
  IF jsonb_typeof(v_val_raw) != 'string' THEN
    RAISE EXCEPTION 'invalid_type:display_name:expected string, got %', jsonb_typeof(v_val_raw);
  END IF;
  v_display_name := trim(v_val_raw #>> '{}');
  IF v_display_name = '' THEN
    RAISE EXCEPTION 'invalid_value:display_name:must not be empty';
  END IF;
  IF length(v_display_name) > 200 THEN
    RAISE EXCEPTION 'invalid_value:display_name:exceeds 200 characters';
  END IF;

  v_val_raw := p_fields -> 'level';
  IF v_val_raw = 'null'::jsonb THEN
    RAISE EXCEPTION 'invalid_value:level:must not be null';
  END IF;
  IF jsonb_typeof(v_val_raw) != 'string' THEN
    RAISE EXCEPTION 'invalid_type:level:expected string, got %', jsonb_typeof(v_val_raw);
  END IF;
  v_level := trim(v_val_raw #>> '{}');
  IF v_level NOT IN ('country', 'state', 'city') THEN
    RAISE EXCEPTION 'invalid_value:level:must be one of country, state, city — got %', v_level;
  END IF;

  IF p_fields ? 'country_code' THEN
    v_has_country_code := TRUE;
    v_val_raw := p_fields -> 'country_code';
    IF v_val_raw = 'null'::jsonb THEN v_country_code := NULL;
    ELSE
      IF jsonb_typeof(v_val_raw) != 'string' THEN RAISE EXCEPTION 'invalid_type:country_code:expected string, got %', jsonb_typeof(v_val_raw); END IF;
      v_country_code := lower(trim(v_val_raw #>> '{}'));
      IF v_country_code = '' THEN v_country_code := NULL; END IF;
      IF v_country_code IS NOT NULL AND v_country_code !~ '^[a-z]{2}$' THEN
        RAISE EXCEPTION 'invalid_value:country_code:must be a 2-letter code, got %', v_country_code;
      END IF;
    END IF;
  END IF;

  IF p_fields ? 'region' THEN
    v_has_region := TRUE;
    v_val_raw := p_fields -> 'region';
    IF v_val_raw = 'null'::jsonb THEN v_region := NULL;
    ELSE
      IF jsonb_typeof(v_val_raw) != 'string' THEN RAISE EXCEPTION 'invalid_type:region:expected string, got %', jsonb_typeof(v_val_raw); END IF;
      v_region := trim(v_val_raw #>> '{}');
      IF v_region = '' THEN v_region := NULL; END IF;
      IF length(v_region) > 200 THEN RAISE EXCEPTION 'invalid_value:region:exceeds 200 characters'; END IF;
    END IF;
  END IF;

  IF p_fields ? 'lat' THEN
    v_has_lat := TRUE;
    v_val_raw := p_fields -> 'lat';
    IF v_val_raw = 'null'::jsonb THEN v_lat := NULL;
    ELSE
      IF jsonb_typeof(v_val_raw) != 'number' THEN RAISE EXCEPTION 'invalid_type:lat:expected number, got %', jsonb_typeof(v_val_raw); END IF;
      v_lat := (v_val_raw #>> '{}')::double precision;
      IF v_lat < -90 OR v_lat > 90 THEN RAISE EXCEPTION 'invalid_value:lat:must be between -90 and 90, got %', v_lat; END IF;
    END IF;
  END IF;

  IF p_fields ? 'lng' THEN
    v_has_lng := TRUE;
    v_val_raw := p_fields -> 'lng';
    IF v_val_raw = 'null'::jsonb THEN v_lng := NULL;
    ELSE
      IF jsonb_typeof(v_val_raw) != 'number' THEN RAISE EXCEPTION 'invalid_type:lng:expected number, got %', jsonb_typeof(v_val_raw); END IF;
      v_lng := (v_val_raw #>> '{}')::double precision;
      IF v_lng < -180 OR v_lng > 180 THEN RAISE EXCEPTION 'invalid_value:lng:must be between -180 and 180, got %', v_lng; END IF;
    END IF;
  END IF;

  IF (v_has_lat AND NOT v_has_lng) OR (v_has_lng AND NOT v_has_lat) THEN
    RAISE EXCEPTION 'invalid_coordinates::lat and lng must both be provided together';
  END IF;
  IF v_has_lat AND v_has_lng AND (v_lat IS NULL OR v_lng IS NULL) THEN
    RAISE EXCEPTION 'invalid_coordinates::lat and lng must both be valid numbers when setting coordinates';
  END IF;

  -- 5. Duplicate check — same (display_name, country_code, level) among active rows
  IF EXISTS (
    SELECT 1 FROM geo_entities
    WHERE status = 'active'
      AND level = v_level
      AND lower(display_name) = lower(v_display_name)
      AND ((v_country_code IS NULL AND country_code IS NULL) OR (v_country_code IS NOT NULL AND lower(country_code) = v_country_code))
  ) THEN
    IF p_override_reason IS NULL OR trim(p_override_reason) = '' THEN
      RAISE EXCEPTION 'duplicate_geo_entity::an active entity with the same name, level, and country already exists; supply override_reason to proceed';
    END IF;
  END IF;

  -- 6. Derive ascii_name and slug/id — translate() handles common Spanish/Latin
  -- accents (unaccent extension not installed), same map as create_manual_venue.
  v_ascii_name := translate(
    v_display_name,
    'áàäâãéèëêíìïîóòöôõúùüûñçÁÀÄÂÃÉÈËÊÍÌÏÎÓÒÖÔÕÚÙÜÛÑÇ',
    'aaaaeeeeiiiioooouuuuncAAAAEEEEIIIIOOOOUUUUNC'
  );

  v_slug := regexp_replace(
    regexp_replace(lower(v_ascii_name), '[^a-z0-9]+', '-', 'g'),
    '^-+|-+$', '', 'g'
  );

  v_id_base := 'geo::' || v_level || '::' || v_slug || COALESCE('-' || v_country_code, '');

  -- Ensure uniqueness by appending a counter suffix if the id already exists.
  v_new_id := v_id_base;
  WHILE EXISTS (SELECT 1 FROM geo_entities WHERE id = v_new_id) LOOP
    v_new_id := v_id_base || '-' || v_id_counter;
    v_id_counter := v_id_counter + 1;
  END LOOP;

  -- 7. INSERT
  INSERT INTO geo_entities (
    id, level, display_name, ascii_name, country_code, region,
    lat, lng, normalized_forms, aliases, status
  )
  VALUES (
    v_new_id, v_level, v_display_name, v_ascii_name, v_country_code, v_region,
    v_lat, v_lng,
    ARRAY[lower(v_display_name), lower(v_ascii_name)],
    '{}',
    'active'
  );

  -- 8. Audit
  INSERT INTO editorial_actions (actor, action_type, entity_type, entity_id, after_state, notes)
  VALUES (
    p_actor, 'geo_entity_manually_created', 'geo_entity', v_new_id,
    jsonb_build_object(
      'geo_entity_id', v_new_id, 'display_name', v_display_name, 'level', v_level,
      'country_code', v_country_code, 'region', v_region, 'lat', v_lat, 'lng', v_lng
    ),
    CASE WHEN p_override_reason IS NOT NULL AND trim(p_override_reason) != ''
         THEN 'override_reason: ' || trim(p_override_reason) ELSE NULL END
  );

  RETURN jsonb_build_object('ok', TRUE, 'geo_entity_id', v_new_id);

EXCEPTION
  WHEN OTHERS THEN RAISE;
END;
$$;

REVOKE ALL     ON FUNCTION public.create_geo_entity(jsonb, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.create_geo_entity(jsonb, text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.create_geo_entity(jsonb, text, text) FROM authenticated;
GRANT  EXECUTE ON FUNCTION public.create_geo_entity(jsonb, text, text) TO service_role;

-- Verification (run manually, inside a transaction, then ROLLBACK):
--
-- BEGIN;
-- SELECT create_geo_entity(
--   '{"display_name": "Villa Dolores", "level": "city", "country_code": "ar", "region": "Córdoba"}'::jsonb,
--   'test@internal'
-- );
-- SELECT * FROM geo_entities WHERE display_name = 'Villa Dolores';
-- SELECT * FROM editorial_actions WHERE action_type = 'geo_entity_manually_created' ORDER BY created_at DESC LIMIT 1;
-- ROLLBACK;
