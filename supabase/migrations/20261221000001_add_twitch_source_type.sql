-- Migration: 20261221000001_add_twitch_source_type.sql
-- Description: Add Twitch VOD & Clip support to projects.source_type and check_source_content

-- 1. Update source_type constraint to allow youtube | twitch | google_drive | upload
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS projects_source_type_check;

ALTER TABLE public.projects
    ADD CONSTRAINT projects_source_type_check
    CHECK (source_type IN ('youtube', 'twitch', 'google_drive', 'upload'));

-- 2. Update source content constraint to include twitch URLs
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS check_source_content;

ALTER TABLE public.projects
    ADD CONSTRAINT check_source_content CHECK (
        (source_type = 'youtube' AND source_url IS NOT NULL) OR
        (source_type = 'twitch' AND source_url IS NOT NULL) OR
        (source_type = 'google_drive' AND (google_drive_file_id IS NOT NULL OR source_url IS NOT NULL)) OR
        (source_type = 'upload' AND storage_path IS NOT NULL)
    );
