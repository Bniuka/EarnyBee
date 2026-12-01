-- Migration: 20261201000000_add_ingest_metadata_columns.sql
-- Description: Non-destructive additive columns for Phase 3 YouTube ingest metadata & Whisper/Groq handoff

ALTER TABLE public.projects
    ADD COLUMN IF NOT EXISTS video_id TEXT,
    ADD COLUMN IF NOT EXISTS thumbnail_url TEXT,
    ADD COLUMN IF NOT EXISTS channel_name TEXT;

CREATE INDEX IF NOT EXISTS idx_projects_video_id ON public.projects(video_id);

ALTER TABLE public.jobs
    ADD COLUMN IF NOT EXISTS needs_whisper_transcription BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS apify_actor_used TEXT;
