-- Migration: 20261214000001_add_caption_overrides.sql
-- Description: Store per-phrase manual caption layout & emphasis word overrides (e.g., Editorial Mix preset)

ALTER TABLE public.clips
    ADD COLUMN IF NOT EXISTS caption_overrides JSONB DEFAULT NULL;
