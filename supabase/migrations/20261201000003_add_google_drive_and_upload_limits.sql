-- Migration: 20261201000003_add_google_drive_and_upload_limits.sql
-- Description: Restrict sources to YouTube, Google Drive Picker, and <=10-minute direct video uploads

-- 1. Add google_drive_file_id column
ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS google_drive_file_id TEXT;

-- 2. Update source_type constraint to allow youtube | google_drive | upload only
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS projects_source_type_check;

ALTER TABLE public.projects
    ADD CONSTRAINT projects_source_type_check
    CHECK (source_type IN ('youtube', 'google_drive', 'upload'));

-- 3. Update source content constraint to cover google_drive
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS check_source_content;

ALTER TABLE public.projects
    ADD CONSTRAINT check_source_content CHECK (
        (source_type = 'youtube' AND source_url IS NOT NULL) OR
        (source_type = 'google_drive' AND (google_drive_file_id IS NOT NULL OR source_url IS NOT NULL)) OR
        (source_type = 'upload' AND storage_path IS NOT NULL)
    );

-- 4. Enforce 10-minute (600 seconds) maximum duration for normal direct uploads
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS check_upload_max_duration;

ALTER TABLE public.projects
    ADD CONSTRAINT check_upload_max_duration CHECK (
        source_type <> 'upload' OR duration_seconds IS NULL OR duration_seconds <= 600
    );

-- 5. Restrict private 'sources' storage bucket strictly to video MIME types
UPDATE storage.buckets
SET allowed_mime_types = ARRAY[
    'video/mp4',
    'video/quicktime',
    'video/webm',
    'video/x-matroska'
]
WHERE id = 'sources';
