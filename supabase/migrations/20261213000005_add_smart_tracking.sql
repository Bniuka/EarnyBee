-- Migration: 20261213000005_add_smart_tracking.sql
-- Description: Persists Active Speaker & Body Motion Tracking toggle on projects (ON by default)

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS smart_tracking_enabled BOOLEAN NOT NULL DEFAULT true;
