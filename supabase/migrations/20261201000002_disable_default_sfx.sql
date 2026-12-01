-- Migration: 20261201000002_disable_default_sfx.sql
-- Description: Default projects.sfx_enabled to false (no text pop-up sound effects)

ALTER TABLE public.projects
    ALTER COLUMN sfx_enabled SET DEFAULT false;
