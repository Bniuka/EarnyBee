-- Migration: 20261202000000_phase6_credits_pricing_ledger.sql
-- Description: Phase 6 — Single-source pricing_rules, credit buckets & ledger,
--              atomic race-safe credit functions, workflow columns, payment_events,
--              strict RLS, and monthly grant scheduling.

-- ============================================================================
-- 1. PRICING RULES (Single Source of Truth)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.pricing_rules (
    rule_key TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK (
        category IN (
            'duration',
            'style',
            'resolution',
            'addon',
            'analysis',
            'bulk_discount',
            'rounding'
        )
    ),
    label TEXT NOT NULL,
    description TEXT,
    numeric_value NUMERIC(10, 2) NOT NULL,
    unit TEXT NOT NULL CHECK (
        unit IN (
            'credits',
            'credits_per_clip',
            'credits_per_10_min',
            'minutes',
            'percent'
        )
    ),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

DROP TRIGGER IF EXISTS set_pricing_rules_updated_at ON public.pricing_rules;
CREATE TRIGGER set_pricing_rules_updated_at
    BEFORE UPDATE ON public.pricing_rules
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- Seed canonical pricing rules (ON CONFLICT DO NOTHING preserves manual price edits)
INSERT INTO public.pricing_rules (
    rule_key, category, label, description, numeric_value, unit, metadata, is_active
) VALUES
    ('duration.20', 'duration', '20s clip duration', 'Base per-clip cost for 20-second clips', 2.50, 'credits_per_clip', '{"seconds": 20}'::jsonb, true),
    ('duration.40', 'duration', '40s clip duration', 'Base per-clip cost for 40-second clips', 5.00, 'credits_per_clip', '{"seconds": 40}'::jsonb, true),
    ('duration.60', 'duration', '60s clip duration', 'Base per-clip cost for 60-second clips', 7.50, 'credits_per_clip', '{"seconds": 60}'::jsonb, true),
    ('style.normal', 'style', 'Normal style', 'Clean vertical video clip only (no animated captions, no sound design)', 2.50, 'credits_per_clip', '{"style": "normal"}'::jsonb, true),
    ('style.premium', 'style', 'Premium style', 'Animated captions, hook text banner, sound design, and viral effects', 5.00, 'credits_per_clip', '{"style": "premium"}'::jsonb, true),
    ('resolution.720p', 'resolution', '720p HD resolution', 'Standard 720p export (included)', 0.00, 'credits_per_clip', '{"resolution": "720p"}'::jsonb, true),
    ('resolution.1080p', 'resolution', '1080p Full HD resolution', 'Crisp 1080p export (+1 credit per clip, unlocked with purchased credits)', 1.00, 'credits_per_clip', '{"resolution": "1080p"}'::jsonb, true),
    ('analysis.free_minutes', 'analysis', 'Free analysis threshold', 'First N minutes of source video scanned for free', 30.00, 'minutes', '{}'::jsonb, true),
    ('analysis.credits_per_10_min', 'analysis', 'Analysis fee per 10 minutes', 'Credits charged per started 10-minute block beyond the free analysis threshold', 1.00, 'credits_per_10_min', '{"block_minutes": 10}'::jsonb, true),
    ('bulk_discount.20', 'bulk_discount', '20+ clips bulk discount', '10% off the clip subtotal when exporting 20 or more clips', 10.00, 'percent', '{"min_clips": 20}'::jsonb, true),
    ('bulk_discount.50', 'bulk_discount', '50+ clips bulk discount', '20% off the clip subtotal when exporting 50 or more clips', 20.00, 'percent', '{"min_clips": 50}'::jsonb, true),
    ('rounding.increment', 'rounding', 'Credit rounding increment', 'All credit totals round up to the nearest 0.5 credit', 0.50, 'credits', '{}'::jsonb, true)
ON CONFLICT (rule_key) DO NOTHING;

-- ============================================================================
-- 2. PROFILES — CREDIT BUCKETS & DIRECT-EDIT GUARD
-- ============================================================================

ALTER TABLE public.profiles
    ADD COLUMN IF NOT EXISTS free_credits NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS purchased_credits NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS free_credits_reset_at TIMESTAMPTZ;

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_free_credits_non_negative;
ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_free_credits_non_negative CHECK (free_credits >= 0.00);

ALTER TABLE public.profiles
    DROP CONSTRAINT IF EXISTS profiles_purchased_credits_non_negative;
ALTER TABLE public.profiles
    ADD CONSTRAINT profiles_purchased_credits_non_negative CHECK (purchased_credits >= 0.00);

CREATE INDEX IF NOT EXISTS idx_profiles_free_credits_reset_at
    ON public.profiles(free_credits_reset_at);

-- Enforce "Never edit balances directly": only atomic ledger functions may change credit columns
CREATE OR REPLACE FUNCTION public.guard_profile_credit_columns()
RETURNS TRIGGER AS $$
BEGIN
    IF (
        NEW.free_credits IS DISTINCT FROM OLD.free_credits
        OR NEW.purchased_credits IS DISTINCT FROM OLD.purchased_credits
        OR NEW.free_credits_reset_at IS DISTINCT FROM OLD.free_credits_reset_at
    ) THEN
        IF COALESCE(current_setting('app.credit_ledger_write', true), '') <> 'on' THEN
            RAISE EXCEPTION 'Direct edits to profile credit balances are forbidden. Use atomic credit ledger functions.'
                USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_guard_profile_credit_columns ON public.profiles;
CREATE TRIGGER trg_guard_profile_credit_columns
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.guard_profile_credit_columns();

-- ============================================================================
-- 3. CREDIT RESERVATIONS & CREDIT TRANSACTIONS LEDGER
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.credit_reservations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
    job_id UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
    clip_id UUID REFERENCES public.clips(id) ON DELETE SET NULL,
    total_amount NUMERIC(10, 2) NOT NULL CHECK (total_amount > 0.00),
    free_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (free_amount >= 0.00),
    purchased_amount NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (purchased_amount >= 0.00),
    free_consumed NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (free_consumed >= 0.00),
    purchased_consumed NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (purchased_consumed >= 0.00),
    free_refunded NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (free_refunded >= 0.00),
    purchased_refunded NUMERIC(10, 2) NOT NULL DEFAULT 0.00 CHECK (purchased_refunded >= 0.00),
    status TEXT NOT NULL DEFAULT 'reserved' CHECK (
        status IN ('reserved', 'partially_settled', 'consumed', 'refunded')
    ),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT check_reservation_bucket_sum CHECK (free_amount + purchased_amount = total_amount),
    CONSTRAINT check_reservation_free_bounds CHECK (free_consumed + free_refunded <= free_amount),
    CONSTRAINT check_reservation_purchased_bounds CHECK (purchased_consumed + purchased_refunded <= purchased_amount)
);

CREATE INDEX IF NOT EXISTS idx_credit_reservations_user_id ON public.credit_reservations(user_id);
CREATE INDEX IF NOT EXISTS idx_credit_reservations_job_id ON public.credit_reservations(job_id);
CREATE INDEX IF NOT EXISTS idx_credit_reservations_clip_id ON public.credit_reservations(clip_id);
CREATE INDEX IF NOT EXISTS idx_credit_reservations_status ON public.credit_reservations(status);

DROP TRIGGER IF EXISTS set_credit_reservations_updated_at ON public.credit_reservations;
CREATE TRIGGER set_credit_reservations_updated_at
    BEFORE UPDATE ON public.credit_reservations
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

CREATE TABLE IF NOT EXISTS public.credit_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    type TEXT NOT NULL CHECK (
        type IN ('monthly_grant', 'purchase', 'reserve', 'consume', 'refund', 'adjustment')
    ),
    amount NUMERIC(10, 2) NOT NULL CHECK (amount <> 0.00),
    bucket TEXT NOT NULL CHECK (bucket IN ('free', 'purchased')),
    project_id UUID REFERENCES public.projects(id) ON DELETE SET NULL,
    job_id UUID REFERENCES public.jobs(id) ON DELETE SET NULL,
    clip_id UUID REFERENCES public.clips(id) ON DELETE SET NULL,
    reservation_id UUID REFERENCES public.credit_reservations(id) ON DELETE SET NULL,
    idempotency_key TEXT,
    free_balance_after NUMERIC(10, 2) NOT NULL CHECK (free_balance_after >= 0.00),
    purchased_balance_after NUMERIC(10, 2) NOT NULL CHECK (purchased_balance_after >= 0.00),
    note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_transactions_idempotency_key
    ON public.credit_transactions(idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_credit_transactions_user_created
    ON public.credit_transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_job_id
    ON public.credit_transactions(job_id);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_clip_id
    ON public.credit_transactions(clip_id);
CREATE INDEX IF NOT EXISTS idx_credit_transactions_reservation_id
    ON public.credit_transactions(reservation_id);

-- ============================================================================
-- 4. PAYMENT EVENTS (Webhook Idempotency & Audit Log for Step 4)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.payment_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    provider TEXT NOT NULL CHECK (provider IN ('paddle', 'lemonsqueezy')),
    provider_event_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    pack_id TEXT,
    credits_delta NUMERIC(10, 2),
    amount_cents INTEGER,
    currency TEXT,
    status TEXT NOT NULL DEFAULT 'processed' CHECK (
        status IN ('processed', 'ignored', 'failed')
    ),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    CONSTRAINT uq_payment_events_provider_event UNIQUE (provider, provider_event_id)
);

CREATE INDEX IF NOT EXISTS idx_payment_events_user_id ON public.payment_events(user_id);

-- ============================================================================
-- 5. WORKFLOW COLUMNS ON JOBS & CLIPS (Non-Destructive Additive Updates)
-- ============================================================================

ALTER TABLE public.jobs
    ADD COLUMN IF NOT EXISTS clip_duration_seconds INTEGER NOT NULL DEFAULT 40,
    ADD COLUMN IF NOT EXISTS clip_style TEXT NOT NULL DEFAULT 'premium',
    ADD COLUMN IF NOT EXISTS resolution TEXT NOT NULL DEFAULT '720p',
    ADD COLUMN IF NOT EXISTS moment_type TEXT NOT NULL DEFAULT 'all',
    ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'auto',
    ADD COLUMN IF NOT EXISTS analysis_fee_credits NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS analysis_reservation_id UUID REFERENCES public.credit_reservations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS export_reservation_id UUID REFERENCES public.credit_reservations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS reused_transcript BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS uses_free_credits BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS watermarked BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_clip_duration_seconds_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_clip_duration_seconds_check CHECK (clip_duration_seconds IN (20, 40, 60));

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_clip_style_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_clip_style_check CHECK (clip_style IN ('normal', 'premium'));

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_resolution_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_resolution_check CHECK (resolution IN ('720p', '1080p'));

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_moment_type_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_moment_type_check CHECK (
        moment_type IN ('all', 'exciting', 'life_lessons', 'emotional', 'funny')
    );

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_analysis_fee_non_negative;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_analysis_fee_non_negative CHECK (analysis_fee_credits >= 0.00);

ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_status_check;
ALTER TABLE public.jobs
    ADD CONSTRAINT jobs_status_check CHECK (
        status IN (
            'queued',
            'fetching',
            'transcribing',
            'analyzing',
            'rendering_previews',
            'awaiting_selection',
            'exporting',
            'rendering',
            'done',
            'failed'
        )
    );

ALTER TABLE public.clips
    ADD COLUMN IF NOT EXISTS selected_for_export BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS preview_storage_path TEXT,
    ADD COLUMN IF NOT EXISTS preview_status TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS export_credits NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    ADD COLUMN IF NOT EXISTS credit_status TEXT NOT NULL DEFAULT 'none',
    ADD COLUMN IF NOT EXISTS exported_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS free_rerender_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS watermarked BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS resolution TEXT NOT NULL DEFAULT '720p',
    ADD COLUMN IF NOT EXISTS clip_style TEXT NOT NULL DEFAULT 'premium';

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_preview_status_check;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_preview_status_check CHECK (
        preview_status IN ('none', 'queued', 'rendering', 'done', 'failed', 'skipped')
    );

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_credit_status_check;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_credit_status_check CHECK (
        credit_status IN ('none', 'reserved', 'consumed', 'refunded')
    );

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_export_credits_non_negative;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_export_credits_non_negative CHECK (export_credits >= 0.00);

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_resolution_check;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_resolution_check CHECK (resolution IN ('720p', '1080p'));

ALTER TABLE public.clips DROP CONSTRAINT IF EXISTS clips_clip_style_check;
ALTER TABLE public.clips
    ADD CONSTRAINT clips_clip_style_check CHECK (clip_style IN ('normal', 'premium'));

-- ============================================================================
-- 6. ATOMIC, RACE-SAFE, IDEMPOTENT POSTGRES CREDIT FUNCTIONS
-- ============================================================================

-- 6A. grant_monthly_credits
-- Grants monthly free credits (no rollover). Safe to call twice in the same cycle.
-- Requires verified email by default (Section 7 abuse protection).
-- Never touches purchased_credits.
CREATE OR REPLACE FUNCTION public.grant_monthly_credits(
    p_user_id UUID,
    p_amount NUMERIC(10, 2) DEFAULT 100.00,
    p_require_verified_email BOOLEAN DEFAULT true
)
RETURNS TABLE (
    granted BOOLEAN,
    reason TEXT,
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2),
    next_reset_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_now TIMESTAMPTZ := timezone('utc'::text, now());
    v_profile RECORD;
    v_email_confirmed_at TIMESTAMPTZ;
    v_next_reset TIMESTAMPTZ;
    v_cycle_key TEXT;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Monthly grant amount must be > 0, got %', p_amount;
    END IF;

    -- Lock user profile row to serialize concurrent grant/spend operations
    SELECT id, free_credits, purchased_credits, free_credits_reset_at
      INTO v_profile
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, 'profile_not_found'::TEXT, 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), NULL::TIMESTAMPTZ;
        RETURN;
    END IF;

    IF p_require_verified_email THEN
        SELECT u.email_confirmed_at
          INTO v_email_confirmed_at
          FROM auth.users u
         WHERE u.id = p_user_id;

        IF v_email_confirmed_at IS NULL THEN
            RETURN QUERY SELECT
                false,
                'email_not_verified'::TEXT,
                v_profile.free_credits,
                v_profile.purchased_credits,
                v_profile.free_credits_reset_at;
            RETURN;
        END IF;
    END IF;

    -- Idempotent check: already granted for the current monthly cycle
    IF v_profile.free_credits_reset_at IS NOT NULL AND v_profile.free_credits_reset_at > v_now THEN
        RETURN QUERY SELECT
            false,
            'already_granted_this_cycle'::TEXT,
            v_profile.free_credits,
            v_profile.purchased_credits,
            v_profile.free_credits_reset_at;
        RETURN;
    END IF;

    v_next_reset := v_now + interval '1 month';
    v_cycle_key := 'monthly_grant:' || p_user_id::TEXT || ':' || to_char(v_now, 'YYYY-MM-DD"T"HH24:MI:SS.US');

    PERFORM set_config('app.credit_ledger_write', 'on', true);

    -- Expire any leftover free credits (no rollover) with an explicit ledger row
    IF v_profile.free_credits > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            p_user_id,
            'adjustment',
            -v_profile.free_credits,
            'free',
            0.00,
            v_profile.purchased_credits,
            'Monthly free credits expired (no rollover)'
        );
    END IF;

    UPDATE public.profiles
       SET free_credits = p_amount,
           free_credits_reset_at = v_next_reset
     WHERE id = p_user_id;

    INSERT INTO public.credit_transactions (
        user_id, type, amount, bucket, idempotency_key,
        free_balance_after, purchased_balance_after, note
    ) VALUES (
        p_user_id,
        'monthly_grant',
        p_amount,
        'free',
        v_cycle_key,
        p_amount,
        v_profile.purchased_credits,
        'Monthly free credit grant (resets ' || to_char(v_next_reset, 'YYYY-MM-DD') || ' UTC)'
    );

    RETURN QUERY SELECT
        true,
        'granted'::TEXT,
        p_amount,
        v_profile.purchased_credits,
        v_next_reset;
END;
$$;

-- 6B. grant_due_monthly_credits (batch helper for pg_cron)
CREATE OR REPLACE FUNCTION public.grant_due_monthly_credits(
    p_amount NUMERIC(10, 2) DEFAULT 100.00
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user RECORD;
    v_res RECORD;
    v_granted_count INTEGER := 0;
BEGIN
    FOR v_user IN
        SELECT p.id
          FROM public.profiles p
          JOIN auth.users u ON u.id = p.id
         WHERE u.email_confirmed_at IS NOT NULL
           AND (
               p.free_credits_reset_at IS NULL
               OR p.free_credits_reset_at <= timezone('utc'::text, now())
           )
    LOOP
        SELECT * INTO v_res
          FROM public.grant_monthly_credits(v_user.id, p_amount, true);
        IF v_res.granted THEN
            v_granted_count := v_granted_count + 1;
        END IF;
    END LOOP;

    RETURN v_granted_count;
END;
$$;

-- 6C. reserve_credits
-- Atomically reserves credits (free first, then purchased).
-- Lazily triggers monthly reset if due. Safe to call twice with the same idempotency_key.
CREATE OR REPLACE FUNCTION public.reserve_credits(
    p_user_id UUID,
    p_amount NUMERIC(10, 2),
    p_idempotency_key TEXT,
    p_project_id UUID DEFAULT NULL,
    p_job_id UUID DEFAULT NULL,
    p_clip_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL,
    p_monthly_grant_amount NUMERIC(10, 2) DEFAULT 100.00,
    p_require_verified_email BOOLEAN DEFAULT true
)
RETURNS TABLE (
    ok BOOLEAN,
    already_processed BOOLEAN,
    error_code TEXT,
    reservation_id UUID,
    free_spent NUMERIC(10, 2),
    purchased_spent NUMERIC(10, 2),
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2),
    shortfall NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_profile RECORD;
    v_existing RECORD;
    v_free_take NUMERIC(10, 2);
    v_purchased_take NUMERIC(10, 2);
    v_new_free NUMERIC(10, 2);
    v_new_purchased NUMERIC(10, 2);
    v_total_avail NUMERIC(10, 2);
    v_res_id UUID;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Reservation amount must be > 0, got %', p_amount;
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'p_idempotency_key is required for reserve_credits';
    END IF;

    -- 1. Lock user's profile row FIRST (canonical lock order: profiles -> credit_reservations)
    SELECT id, free_credits, purchased_credits, free_credits_reset_at
      INTO v_profile
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            false, false, 'PROFILE_NOT_FOUND'::TEXT, NULL::UUID,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2),
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), p_amount;
        RETURN;
    END IF;

    -- 2. Idempotency check (safe to call twice, even concurrently)
    SELECT r.id, r.user_id, r.free_amount, r.purchased_amount
      INTO v_existing
      FROM public.credit_reservations r
     WHERE r.idempotency_key = p_idempotency_key;

    IF FOUND THEN
        IF v_existing.user_id <> p_user_id THEN
            RAISE EXCEPTION 'Idempotency key % belongs to a different user', p_idempotency_key;
        END IF;
        RETURN QUERY SELECT
            true, true, NULL::TEXT, v_existing.id,
            v_existing.free_amount, v_existing.purchased_amount,
            v_profile.free_credits, v_profile.purchased_credits,
            0.00::NUMERIC(10,2);
        RETURN;
    END IF;

    -- 3. Lazy monthly free-credit reset if due (no-op if not due or unverified)
    IF v_profile.free_credits_reset_at IS NULL
       OR v_profile.free_credits_reset_at <= timezone('utc'::text, now()) THEN
        PERFORM public.grant_monthly_credits(
            p_user_id,
            p_monthly_grant_amount,
            p_require_verified_email
        );
        SELECT id, free_credits, purchased_credits, free_credits_reset_at
          INTO v_profile
          FROM public.profiles
         WHERE id = p_user_id
           FOR UPDATE;
    END IF;

    -- 4. Balance check (never allow negative balance)
    v_total_avail := v_profile.free_credits + v_profile.purchased_credits;
    IF v_total_avail < p_amount THEN
        RETURN QUERY SELECT
            false, false, 'INSUFFICIENT_CREDITS'::TEXT, NULL::UUID,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2),
            v_profile.free_credits, v_profile.purchased_credits,
            ROUND(p_amount - v_total_avail, 2);
        RETURN;
    END IF;

    -- 5. Spend order: free credits FIRST, then purchased credits
    v_free_take := LEAST(v_profile.free_credits, p_amount);
    v_purchased_take := ROUND(p_amount - v_free_take, 2);
    v_new_free := ROUND(v_profile.free_credits - v_free_take, 2);
    v_new_purchased := ROUND(v_profile.purchased_credits - v_purchased_take, 2);

    PERFORM set_config('app.credit_ledger_write', 'on', true);

    UPDATE public.profiles
       SET free_credits = v_new_free,
           purchased_credits = v_new_purchased
     WHERE id = p_user_id;

    INSERT INTO public.credit_reservations (
        idempotency_key, user_id, project_id, job_id, clip_id,
        total_amount, free_amount, purchased_amount, status, note
    ) VALUES (
        p_idempotency_key, p_user_id, p_project_id, p_job_id, p_clip_id,
        p_amount, v_free_take, v_purchased_take, 'reserved', p_note
    )
    RETURNING id INTO v_res_id;

    IF v_free_take > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            p_user_id, 'reserve', -v_free_take, 'free',
            p_project_id, p_job_id, p_clip_id, v_res_id,
            p_idempotency_key || ':reserve:free',
            v_new_free, v_profile.purchased_credits,
            COALESCE(p_note, 'Credits reserved')
        );
    END IF;

    IF v_purchased_take > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            p_user_id, 'reserve', -v_purchased_take, 'purchased',
            p_project_id, p_job_id, p_clip_id, v_res_id,
            p_idempotency_key || ':reserve:purchased',
            v_new_free, v_new_purchased,
            COALESCE(p_note, 'Credits reserved')
        );
    END IF;

    RETURN QUERY SELECT
        true, false, NULL::TEXT, v_res_id,
        v_free_take, v_purchased_take,
        v_new_free, v_new_purchased,
        0.00::NUMERIC(10,2);
END;
$$;

-- 6D. consume_credits
-- Finalizes reserved credits (all or a partial clip slice).
-- Consumes free portion first, then purchased. Safe to call twice with the same idempotency_key.
CREATE OR REPLACE FUNCTION public.consume_credits(
    p_reservation_id UUID,
    p_idempotency_key TEXT,
    p_amount NUMERIC(10, 2) DEFAULT NULL,
    p_clip_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS TABLE (
    ok BOOLEAN,
    already_processed BOOLEAN,
    error_code TEXT,
    free_consumed_delta NUMERIC(10, 2),
    purchased_consumed_delta NUMERIC(10, 2),
    remaining_reserved NUMERIC(10, 2),
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_profile RECORD;
    v_res RECORD;
    v_free_rem NUMERIC(10, 2);
    v_purchased_rem NUMERIC(10, 2);
    v_total_rem NUMERIC(10, 2);
    v_amount NUMERIC(10, 2);
    v_free_take NUMERIC(10, 2);
    v_purchased_take NUMERIC(10, 2);
    v_new_free_consumed NUMERIC(10, 2);
    v_new_purchased_consumed NUMERIC(10, 2);
    v_new_remaining NUMERIC(10, 2);
    v_new_status TEXT;
    v_prev_free NUMERIC(10, 2);
    v_prev_purchased NUMERIC(10, 2);
    v_effective_clip_id UUID;
BEGIN
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'p_idempotency_key is required for consume_credits';
    END IF;

    SELECT r.user_id INTO v_user_id
      FROM public.credit_reservations r
     WHERE r.id = p_reservation_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            false, false, 'RESERVATION_NOT_FOUND'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2),
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2);
        RETURN;
    END IF;

    -- Lock in canonical order: profiles -> credit_reservations
    SELECT free_credits, purchased_credits
      INTO v_profile
      FROM public.profiles
     WHERE id = v_user_id
       FOR UPDATE;

    SELECT *
      INTO v_res
      FROM public.credit_reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    v_free_rem := ROUND(v_res.free_amount - v_res.free_consumed - v_res.free_refunded, 2);
    v_purchased_rem := ROUND(v_res.purchased_amount - v_res.purchased_consumed - v_res.purchased_refunded, 2);
    v_total_rem := ROUND(v_free_rem + v_purchased_rem, 2);
    v_effective_clip_id := COALESCE(p_clip_id, v_res.clip_id);

    -- Guard: if this specific clip was already refunded, never allow consuming it
    IF v_effective_clip_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.credit_transactions
         WHERE reservation_id = p_reservation_id
           AND clip_id = v_effective_clip_id
           AND type = 'refund'
    ) THEN
        RETURN QUERY SELECT
            false, false, 'CLIP_ALREADY_REFUNDED'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    -- Idempotency check: already consumed with this idempotency key OR for this clip_id
    SELECT
        COALESCE(SUM(CASE WHEN bucket = 'free' THEN ABS(amount) ELSE 0 END), 0.00),
        COALESCE(SUM(CASE WHEN bucket = 'purchased' THEN ABS(amount) ELSE 0 END), 0.00)
      INTO v_prev_free, v_prev_purchased
      FROM public.credit_transactions
     WHERE reservation_id = p_reservation_id
       AND type = 'consume'
       AND (
           idempotency_key IN (
               p_idempotency_key || ':consume:free',
               p_idempotency_key || ':consume:purchased'
           )
           OR (v_effective_clip_id IS NOT NULL AND clip_id = v_effective_clip_id)
       );

    IF (v_prev_free + v_prev_purchased) > 0.00 THEN
        RETURN QUERY SELECT
            true, true, NULL::TEXT,
            v_prev_free, v_prev_purchased, v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    v_amount := COALESCE(p_amount, v_total_rem);

    IF v_amount <= 0.00 THEN
        RETURN QUERY SELECT
            false, false, 'NOTHING_TO_CONSUME'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    IF v_amount > v_total_rem THEN
        RETURN QUERY SELECT
            false, false, 'EXCEEDS_RESERVED_AMOUNT'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    -- Consume free portion FIRST, then purchased
    v_free_take := LEAST(v_free_rem, v_amount);
    v_purchased_take := ROUND(v_amount - v_free_take, 2);

    v_new_free_consumed := ROUND(v_res.free_consumed + v_free_take, 2);
    v_new_purchased_consumed := ROUND(v_res.purchased_consumed + v_purchased_take, 2);
    v_new_remaining := ROUND(v_total_rem - v_amount, 2);

    IF v_new_remaining = 0.00 THEN
        v_new_status := 'consumed';
    ELSE
        v_new_status := 'partially_settled';
    END IF;

    UPDATE public.credit_reservations
       SET free_consumed = v_new_free_consumed,
           purchased_consumed = v_new_purchased_consumed,
           status = v_new_status
     WHERE id = p_reservation_id;

    -- Write consume ledger row(s); available balances were already reduced at reserve time
    IF v_free_take > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            v_user_id, 'consume', -v_free_take, 'free',
            v_res.project_id, v_res.job_id, v_effective_clip_id, p_reservation_id,
            p_idempotency_key || ':consume:free',
            v_profile.free_credits, v_profile.purchased_credits,
            COALESCE(p_note, 'Reserved credits consumed')
        );
    END IF;

    IF v_purchased_take > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            v_user_id, 'consume', -v_purchased_take, 'purchased',
            v_res.project_id, v_res.job_id, v_effective_clip_id, p_reservation_id,
            p_idempotency_key || ':consume:purchased',
            v_profile.free_credits, v_profile.purchased_credits,
            COALESCE(p_note, 'Reserved credits consumed')
        );
    END IF;

    RETURN QUERY SELECT
        true, false, NULL::TEXT,
        v_free_take, v_purchased_take, v_new_remaining,
        v_profile.free_credits, v_profile.purchased_credits;
END;
$$;

-- 6E. refund_credits
-- Refunds unsettled reserved credits back to the user's buckets (purchased first, then free —
-- inverse of spend order so order of partial consumes/refunds is always fair & deterministic).
-- Safe to call twice with the same idempotency_key.
CREATE OR REPLACE FUNCTION public.refund_credits(
    p_reservation_id UUID,
    p_idempotency_key TEXT,
    p_amount NUMERIC(10, 2) DEFAULT NULL,
    p_clip_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL
)
RETURNS TABLE (
    ok BOOLEAN,
    already_processed BOOLEAN,
    error_code TEXT,
    free_refunded_delta NUMERIC(10, 2),
    purchased_refunded_delta NUMERIC(10, 2),
    remaining_reserved NUMERIC(10, 2),
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user_id UUID;
    v_profile RECORD;
    v_res RECORD;
    v_free_rem NUMERIC(10, 2);
    v_purchased_rem NUMERIC(10, 2);
    v_total_rem NUMERIC(10, 2);
    v_amount NUMERIC(10, 2);
    v_purchased_return NUMERIC(10, 2);
    v_free_return NUMERIC(10, 2);
    v_new_free NUMERIC(10, 2);
    v_new_purchased NUMERIC(10, 2);
    v_new_remaining NUMERIC(10, 2);
    v_new_status TEXT;
    v_prev_free NUMERIC(10, 2);
    v_prev_purchased NUMERIC(10, 2);
    v_effective_clip_id UUID;
BEGIN
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'p_idempotency_key is required for refund_credits';
    END IF;

    SELECT r.user_id INTO v_user_id
      FROM public.credit_reservations r
     WHERE r.id = p_reservation_id;

    IF NOT FOUND THEN
        RETURN QUERY SELECT
            false, false, 'RESERVATION_NOT_FOUND'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2),
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2);
        RETURN;
    END IF;

    -- Lock in canonical order: profiles -> credit_reservations
    SELECT free_credits, purchased_credits
      INTO v_profile
      FROM public.profiles
     WHERE id = v_user_id
       FOR UPDATE;

    SELECT *
      INTO v_res
      FROM public.credit_reservations
     WHERE id = p_reservation_id
       FOR UPDATE;

    v_free_rem := ROUND(v_res.free_amount - v_res.free_consumed - v_res.free_refunded, 2);
    v_purchased_rem := ROUND(v_res.purchased_amount - v_res.purchased_consumed - v_res.purchased_refunded, 2);
    v_total_rem := ROUND(v_free_rem + v_purchased_rem, 2);
    v_effective_clip_id := COALESCE(p_clip_id, v_res.clip_id);

    -- Guard: if this specific clip was already consumed, never allow refunding it
    IF v_effective_clip_id IS NOT NULL AND EXISTS (
        SELECT 1
          FROM public.credit_transactions
         WHERE reservation_id = p_reservation_id
           AND clip_id = v_effective_clip_id
           AND type = 'consume'
    ) THEN
        RETURN QUERY SELECT
            false, false, 'CLIP_ALREADY_CONSUMED'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    -- Idempotency check: already refunded with this idempotency key OR for this clip_id
    SELECT
        COALESCE(SUM(CASE WHEN bucket = 'free' THEN amount ELSE 0 END), 0.00),
        COALESCE(SUM(CASE WHEN bucket = 'purchased' THEN amount ELSE 0 END), 0.00)
      INTO v_prev_free, v_prev_purchased
      FROM public.credit_transactions
     WHERE reservation_id = p_reservation_id
       AND type = 'refund'
       AND (
           idempotency_key IN (
               p_idempotency_key || ':refund:free',
               p_idempotency_key || ':refund:purchased'
           )
           OR (v_effective_clip_id IS NOT NULL AND clip_id = v_effective_clip_id)
       );

    IF (v_prev_free + v_prev_purchased) > 0.00 THEN
        RETURN QUERY SELECT
            true, true, NULL::TEXT,
            v_prev_free, v_prev_purchased, v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    v_amount := COALESCE(p_amount, v_total_rem);

    IF v_amount <= 0.00 THEN
        RETURN QUERY SELECT
            false, false, 'NOTHING_TO_REFUND'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    IF v_amount > v_total_rem THEN
        RETURN QUERY SELECT
            false, false, 'EXCEEDS_RESERVED_AMOUNT'::TEXT,
            0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), v_total_rem,
            v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    -- Refund purchased portion FIRST (LIFO of spend order), then free
    v_purchased_return := LEAST(v_purchased_rem, v_amount);
    v_free_return := ROUND(v_amount - v_purchased_return, 2);

    v_new_purchased := ROUND(v_profile.purchased_credits + v_purchased_return, 2);
    v_new_free := ROUND(v_profile.free_credits + v_free_return, 2);
    v_new_remaining := ROUND(v_total_rem - v_amount, 2);

    IF v_new_remaining = 0.00 THEN
        IF (v_res.free_consumed + v_res.purchased_consumed) > 0.00 THEN
            v_new_status := 'consumed';
        ELSE
            v_new_status := 'refunded';
        END IF;
    ELSE
        v_new_status := 'partially_settled';
    END IF;

    PERFORM set_config('app.credit_ledger_write', 'on', true);

    UPDATE public.profiles
       SET free_credits = v_new_free,
           purchased_credits = v_new_purchased
     WHERE id = v_user_id;

    UPDATE public.credit_reservations
       SET free_refunded = ROUND(v_res.free_refunded + v_free_return, 2),
           purchased_refunded = ROUND(v_res.purchased_refunded + v_purchased_return, 2),
           status = v_new_status
     WHERE id = p_reservation_id;

    IF v_purchased_return > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            v_user_id, 'refund', v_purchased_return, 'purchased',
            v_res.project_id, v_res.job_id, v_effective_clip_id, p_reservation_id,
            p_idempotency_key || ':refund:purchased',
            v_profile.free_credits, v_new_purchased,
            COALESCE(p_note, 'Reserved credits refunded')
        );
    END IF;

    IF v_free_return > 0.00 THEN
        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket,
            project_id, job_id, clip_id, reservation_id, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            v_user_id, 'refund', v_free_return, 'free',
            v_res.project_id, v_res.job_id, v_effective_clip_id, p_reservation_id,
            p_idempotency_key || ':refund:free',
            v_new_free, v_new_purchased,
            COALESCE(p_note, 'Reserved credits refunded')
        );
    END IF;

    RETURN QUERY SELECT
        true, false, NULL::TEXT,
        v_free_return, v_purchased_return, v_new_remaining,
        v_new_free, v_new_purchased;
END;
$$;

-- 6F. grant_purchased_credits (for Step 4 payment webhooks — never stops monthly free credits)
CREATE OR REPLACE FUNCTION public.grant_purchased_credits(
    p_user_id UUID,
    p_amount NUMERIC(10, 2),
    p_idempotency_key TEXT,
    p_note TEXT DEFAULT 'Credit pack purchase'
)
RETURNS TABLE (
    ok BOOLEAN,
    already_processed BOOLEAN,
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_profile RECORD;
    v_new_purchased NUMERIC(10, 2);
BEGIN
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Purchased credit amount must be > 0, got %', p_amount;
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'p_idempotency_key is required for grant_purchased_credits';
    END IF;

    SELECT free_credits, purchased_credits
      INTO v_profile
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, false, 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2);
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.credit_transactions WHERE idempotency_key = p_idempotency_key
    ) THEN
        RETURN QUERY SELECT true, true, v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    v_new_purchased := ROUND(v_profile.purchased_credits + p_amount, 2);

    PERFORM set_config('app.credit_ledger_write', 'on', true);

    UPDATE public.profiles
       SET purchased_credits = v_new_purchased
     WHERE id = p_user_id;

    INSERT INTO public.credit_transactions (
        user_id, type, amount, bucket, idempotency_key,
        free_balance_after, purchased_balance_after, note
    ) VALUES (
        p_user_id, 'purchase', p_amount, 'purchased', p_idempotency_key,
        v_profile.free_credits, v_new_purchased, p_note
    );

    RETURN QUERY SELECT true, false, v_profile.free_credits, v_new_purchased;
END;
$$;

-- 6G. clawback_purchased_credits (for Step 4 webhook refunds/chargebacks — clamped to >= 0)
CREATE OR REPLACE FUNCTION public.clawback_purchased_credits(
    p_user_id UUID,
    p_amount NUMERIC(10, 2),
    p_idempotency_key TEXT,
    p_note TEXT DEFAULT 'Payment refund / chargeback credit removal'
)
RETURNS TABLE (
    ok BOOLEAN,
    already_processed BOOLEAN,
    amount_removed NUMERIC(10, 2),
    free_balance NUMERIC(10, 2),
    purchased_balance NUMERIC(10, 2)
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_profile RECORD;
    v_remove NUMERIC(10, 2);
    v_new_purchased NUMERIC(10, 2);
BEGIN
    IF p_amount IS NULL OR p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Clawback amount must be > 0, got %', p_amount;
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'p_idempotency_key is required for clawback_purchased_credits';
    END IF;

    SELECT free_credits, purchased_credits
      INTO v_profile
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, false, 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2), 0.00::NUMERIC(10,2);
        RETURN;
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.credit_transactions WHERE idempotency_key = p_idempotency_key
    ) THEN
        RETURN QUERY SELECT true, true, 0.00::NUMERIC(10,2), v_profile.free_credits, v_profile.purchased_credits;
        RETURN;
    END IF;

    -- Clamp removal so purchased_credits never goes negative
    v_remove := LEAST(v_profile.purchased_credits, p_amount);
    v_new_purchased := ROUND(v_profile.purchased_credits - v_remove, 2);

    IF v_remove > 0.00 THEN
        PERFORM set_config('app.credit_ledger_write', 'on', true);

        UPDATE public.profiles
           SET purchased_credits = v_new_purchased
         WHERE id = p_user_id;

        INSERT INTO public.credit_transactions (
            user_id, type, amount, bucket, idempotency_key,
            free_balance_after, purchased_balance_after, note
        ) VALUES (
            p_user_id, 'adjustment', -v_remove, 'purchased', p_idempotency_key,
            v_profile.free_credits, v_new_purchased,
            CASE
                WHEN v_remove < p_amount
                THEN p_note || ' (clamped from ' || p_amount || ' to available ' || v_remove || ')'
                ELSE p_note
            END
        );
    END IF;

    RETURN QUERY SELECT true, false, v_remove, v_profile.free_credits, v_new_purchased;
END;
$$;

-- ============================================================================
-- 7. FUNCTION EXECUTE PERMISSIONS (SERVER / SERVICE_ROLE ONLY)
-- ============================================================================

REVOKE ALL ON FUNCTION public.grant_monthly_credits(UUID, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.grant_due_monthly_credits(NUMERIC) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_credits(UUID, NUMERIC, TEXT, UUID, UUID, UUID, TEXT, NUMERIC, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_credits(UUID, TEXT, NUMERIC, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.refund_credits(UUID, TEXT, NUMERIC, UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.grant_purchased_credits(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clawback_purchased_credits(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.grant_monthly_credits(UUID, NUMERIC, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.grant_due_monthly_credits(NUMERIC) TO service_role;
GRANT EXECUTE ON FUNCTION public.reserve_credits(UUID, NUMERIC, TEXT, UUID, UUID, UUID, TEXT, NUMERIC, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_credits(UUID, TEXT, NUMERIC, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.refund_credits(UUID, TEXT, NUMERIC, UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.grant_purchased_credits(UUID, NUMERIC, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.clawback_purchased_credits(UUID, NUMERIC, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 8. ROW LEVEL SECURITY (RLS ON EVERY TABLE — USERS READ OWN, SERVER WRITES)
-- ============================================================================

ALTER TABLE public.pricing_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_events ENABLE ROW LEVEL SECURITY;

-- pricing_rules: readable by everyone (active rules), server-only writes
DROP POLICY IF EXISTS "Anyone can read active pricing rules" ON public.pricing_rules;
CREATE POLICY "Anyone can read active pricing rules"
    ON public.pricing_rules FOR SELECT
    USING (is_active = true);

-- credit_reservations: users read only their own rows, server-only writes
DROP POLICY IF EXISTS "Users can view their own credit reservations" ON public.credit_reservations;
CREATE POLICY "Users can view their own credit reservations"
    ON public.credit_reservations FOR SELECT
    USING (auth.uid() = user_id);

-- credit_transactions: users read only their own ledger rows, server-only writes
DROP POLICY IF EXISTS "Users can view their own credit transactions" ON public.credit_transactions;
CREATE POLICY "Users can view their own credit transactions"
    ON public.credit_transactions FOR SELECT
    USING (auth.uid() = user_id);

-- payment_events: users read only their own payment events, server-only writes
DROP POLICY IF EXISTS "Users can view their own payment events" ON public.payment_events;
CREATE POLICY "Users can view their own payment events"
    ON public.payment_events FOR SELECT
    USING (auth.uid() = user_id);

-- ============================================================================
-- 9. OPTIONAL PG_CRON SCHEDULE (SAFE FALLBACK TO LAZY RESET IF UNAVAILABLE)
-- ============================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
        CREATE EXTENSION IF NOT EXISTS pg_cron;
    END IF;

    IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'cron') THEN
        PERFORM cron.unschedule(jobid)
          FROM cron.job
         WHERE jobname = 'clipper_grant_due_monthly_credits';

        PERFORM cron.schedule(
            'clipper_grant_due_monthly_credits',
            '5 0 * * *',
            'SELECT public.grant_due_monthly_credits(100.00);'
        );
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        RAISE NOTICE 'pg_cron not enabled on this Postgres instance; monthly grants will reset lazily via reserve_credits / balance checks. (%)', SQLERRM;
END $$;
