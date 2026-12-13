-- Migration: 20261213000002_add_music_volume.sql
-- Description: Allow users to control background music volume (0-100%, default 50%) on projects

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS music_volume INTEGER NOT NULL DEFAULT 50
        CHECK (music_volume >= 0 AND music_volume <= 100);
