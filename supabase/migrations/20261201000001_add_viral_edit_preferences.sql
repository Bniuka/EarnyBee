-- Migration: 20261201000001_add_viral_edit_preferences.sql
-- Description: Non-destructive additive columns on projects for Phase 5B viral auto-editing toggles

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS music_enabled BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS sfx_enabled BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS hook_banner_enabled BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS caption_style TEXT NOT NULL DEFAULT 'default';
