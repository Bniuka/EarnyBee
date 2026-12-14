-- Migration: 20261214000003_add_reframe_layout_mode.sql
-- Description: Persist AI Reframe layout mode (`auto`, `fill`, `split`, `three_person`,
--              `gameplay`, `screenshare`) on both `projects` and `clips`.

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS layout_mode TEXT NOT NULL DEFAULT 'auto'
    CHECK (layout_mode IN ('auto', 'fill', 'split', 'three_person', 'gameplay', 'screenshare'));

ALTER TABLE public.clips
    ADD COLUMN IF NOT EXISTS layout_mode TEXT
    CHECK (layout_mode IS NULL OR layout_mode IN ('auto', 'fill', 'split', 'three_person', 'gameplay', 'screenshare'));
