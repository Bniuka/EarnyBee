-- Migration: 20261213000003_add_prioritize_best_moments.sql
-- Description: Let users choose between Prioritize Best Moments (flexible count & length, default ON)
--              and Strict Count & Length mode (exact clip count & tight duration window, OFF)

ALTER TABLE public.jobs
    ADD COLUMN IF NOT EXISTS prioritize_best_moments BOOLEAN NOT NULL DEFAULT true;
