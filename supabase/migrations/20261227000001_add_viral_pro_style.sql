-- Migration: 20261227000001_add_viral_pro_style.sql
-- Description: Add "Viral Pro" (+8.0 cr/clip) as the 3rd editing level alongside
--              Normal (+2.5 cr/clip) and Premium (+5.0 cr/clip).

-- 1. Seed canonical pricing rule for style.viral_pro (editable live in DB)
INSERT INTO public.pricing_rules (
    rule_key, category, label, description, numeric_value, unit, metadata, is_active
) VALUES (
    'style.viral_pro',
    'style',
    'Viral Pro style',
    'Hyper-viral Shorts editing: glowing multi-color neon captions, AI *ACTION TAGS*, emojis, color gradient flashes, zooms, viral SFX & beat-drop outro',
    8.00,
    'credits_per_clip',
    '{"style": "viral_pro"}'::jsonb,
    true
)
ON CONFLICT (rule_key) DO NOTHING;

-- 2. Expand jobs.clip_style CHECK constraint to allow 'viral_pro'
ALTER TABLE public.jobs
    DROP CONSTRAINT IF EXISTS jobs_clip_style_check;

ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_clip_style_check
    CHECK (clip_style IN ('normal', 'premium', 'viral_pro'));

-- 3. Expand clips.clip_style CHECK constraint to allow 'viral_pro'
ALTER TABLE public.clips
    DROP CONSTRAINT IF EXISTS clips_clip_style_check;

ALTER TABLE public.clips
    ADD CONSTRAINT clips_clip_style_check
    CHECK (clip_style IN ('normal', 'premium', 'viral_pro'));
