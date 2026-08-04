-- Migration: add source_url + extraction_meta to events
-- Apply in Supabase dashboard: SQL Editor → New Query → paste → Run
-- Safe to run multiple times (IF NOT EXISTS).
-- Does not touch existing columns or pipeline rows.
--
-- Context: the browser-extension event-authoring flow needs to record where a
-- manual event came from (e.g. an Instagram post URL) and any structured
-- extraction metadata (confidence scores, raw parsed fields, extractor
-- version) for traceability and future dedupe heuristics. Neither previously
-- existed on `events`.
--
-- ROLLBACK:
--   ALTER TABLE events DROP COLUMN IF EXISTS source_url;
--   ALTER TABLE events DROP COLUMN IF EXISTS extraction_meta;

ALTER TABLE events
  ADD COLUMN IF NOT EXISTS source_url      text,
  ADD COLUMN IF NOT EXISTS extraction_meta jsonb;
