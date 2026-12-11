-- Migration: 20261211000001_add_hook_voiceover.sql
-- Description: Add optional deep male AI narrator hook voiceover toggle on projects

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS hook_voiceover_enabled BOOLEAN NOT NULL DEFAULT false;
