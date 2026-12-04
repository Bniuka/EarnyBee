-- Migration: 20261204000000_add_normal_and_split_life_lesson_categories.sql
-- Description: Split life lesson into emotional_life_lesson & hard_life_lesson, and add normal fallback category

-- 1. Update public.clips category CHECK constraint (keep moral_lesson for backward compatibility)
DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    SELECT con.conname
      INTO constraint_name
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'clips'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%category%IN%';

    IF constraint_name IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.clips DROP CONSTRAINT %I', constraint_name);
    END IF;
END $$;

ALTER TABLE public.clips
    ADD CONSTRAINT clips_category_check CHECK (
        category IN (
            'exciting',
            'emotional_life_lesson',
            'hard_life_lesson',
            'moral_lesson',
            'emotional',
            'funny',
            'surprising',
            'story',
            'insight',
            'normal'
        )
    );

-- 2. Update public.jobs moment_type CHECK constraint (keep life_lessons for backward compatibility)
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_moment_type_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_moment_type_check CHECK (
        moment_type IN (
            'all',
            'exciting',
            'emotional_life_lesson',
            'hard_life_lesson',
            'life_lessons',
            'emotional',
            'funny',
            'normal'
        )
    );
