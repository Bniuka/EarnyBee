-- Migration: 20261204000001_add_480p_resolution.sql
-- Description: Allow 480p Fast resolution on jobs and clips tables

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_resolution_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_resolution_check CHECK (
        resolution IN ('480p', '720p', '1080p')
    );

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_resolution_check;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_resolution_check CHECK (
        resolution IN ('480p', '720p', '1080p')
    );
