-- Migration: 20261213000001_add_caption_position.sql
-- Description: Allow users to choose vertical text animation placement (bottom, middle, top — all horizontally centered)

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS caption_position TEXT NOT NULL DEFAULT 'bottom'
        CHECK (caption_position IN ('bottom', 'middle', 'top'));

ALTER TABLE public.clips
    ADD COLUMN IF NOT EXISTS caption_position TEXT NOT NULL DEFAULT 'bottom'
        CHECK (caption_position IN ('bottom', 'middle', 'top'));
