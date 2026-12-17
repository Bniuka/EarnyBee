-- Migration: 20261217000001_add_viral_montage_mode.sql
-- Description: Add Multi-Video Viral Montage mode (projects.project_mode, source_videos,
--              montage_config, clips.montage_plan, and flexible job clip counts/durations).

-- 1. Projects: project_mode, source_videos list, and montage_config JSONB
ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS project_mode TEXT NOT NULL DEFAULT 'clipper',
    ADD COLUMN IF NOT EXISTS source_videos JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS montage_config JSONB;

ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS projects_project_mode_check;

ALTER TABLE public.projects
    ADD CONSTRAINT projects_project_mode_check
    CHECK (project_mode IN ('clipper', 'viral_montage'));

-- Allow viral_montage projects to hold multiple uploaded videos whose combined duration > 10 min
ALTER TABLE public.projects
    DROP CONSTRAINT IF EXISTS check_upload_max_duration;

ALTER TABLE public.projects
    ADD CONSTRAINT check_upload_max_duration CHECK (
        source_type <> 'upload'
        OR project_mode = 'viral_montage'
        OR duration_seconds IS NULL
        OR duration_seconds <= 600
    );

-- 2. Jobs: allow flexible clip counts (1..50) and 15s/20s/30s/40s/60s durations for viral montages
ALTER TABLE public.jobs
    DROP CONSTRAINT IF EXISTS jobs_clips_requested_check;

ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_clips_requested_check
    CHECK (clips_requested >= 1 AND clips_requested <= 50);

ALTER TABLE public.jobs
    DROP CONSTRAINT IF EXISTS jobs_clip_duration_seconds_check;

ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_clip_duration_seconds_check
    CHECK (clip_duration_seconds IN (15, 20, 30, 40, 60));

-- 3. Clips: store the stitched shot plan, vibe, overlay text, and source video breakdown
ALTER TABLE public.clips
    ADD COLUMN IF NOT EXISTS montage_plan JSONB;

-- 4. Index for filtering projects by mode
CREATE INDEX IF NOT EXISTS idx_projects_user_mode
    ON public.projects(user_id, project_mode, created_at DESC);
