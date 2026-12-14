-- Migration: 20261214000002_add_affiliate_program.sql
-- Description: Two-track Affiliate Program ("Affiliate for Credits" + "Affiliate for Money"),
--              strict link separation, 25-referral / 30% Admin promo unlock, click analytics,
--              anti-farming protections, lifetime commissions with 14-day hold & Paddle clawbacks,
--              PayPal + Sri Lanka bank withdrawals ($10 min), and atomic bonus-credit RPC.

-- ============================================================================
-- 1. AFFILIATE ACCOUNTS (Marketer Profile + Track Unlock State + Payout Method)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    full_name TEXT NOT NULL,
    phone_number TEXT NOT NULL,
    country TEXT NOT NULL,
    promotion_channel TEXT NOT NULL DEFAULT 'youtube' CHECK (
        promotion_channel IN ('youtube', 'tiktok', 'instagram', 'blog', 'community', 'other')
    ),
    channel_url TEXT,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),

    -- Track 1: Affiliate for Credits (always available upon registration)
    credits_code TEXT NOT NULL UNIQUE,

    -- Track 2: Affiliate for Money (unlocked via 25 qualified credits referrals -> 25%,
    -- or Admin promo code -> 30%). Strictly separate referral code!
    money_code TEXT UNIQUE,
    money_unlocked BOOLEAN NOT NULL DEFAULT false,
    money_unlock_source TEXT CHECK (
        money_unlock_source IS NULL OR money_unlock_source IN ('credit_referrals', 'admin_promo')
    ),
    money_unlocked_at TIMESTAMPTZ,
    commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00 CHECK (
        commission_rate >= 0.00 AND commission_rate <= 50.00
    ),
    promo_code_used TEXT,

    -- Anti-abuse fingerprint (salted hash of creator IP at affiliate signup)
    signup_ip_hash TEXT,

    -- Encrypted withdrawal method details (PayPal or Sri Lanka Bank Transfer)
    payout_method TEXT CHECK (
        payout_method IS NULL OR payout_method IN ('paypal', 'sri_lanka_bank')
    ),
    payout_details_encrypted TEXT,
    payout_label TEXT,

    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_affiliate_accounts_credits_code
    ON public.affiliate_accounts(credits_code);
CREATE INDEX IF NOT EXISTS idx_affiliate_accounts_money_code
    ON public.affiliate_accounts(money_code)
    WHERE money_code IS NOT NULL;

DROP TRIGGER IF EXISTS set_affiliate_accounts_updated_at ON public.affiliate_accounts;
CREATE TRIGGER set_affiliate_accounts_updated_at
    BEFORE UPDATE ON public.affiliate_accounts
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 2. ADMIN PROMO CODES (Instant 30% Lifetime Cash Track Unlock / Upgrade)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_promo_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 30.00 CHECK (
        commission_rate > 0.00 AND commission_rate <= 50.00
    ),
    max_uses INTEGER NOT NULL DEFAULT 1 CHECK (max_uses >= 1),
    uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
    is_active BOOLEAN NOT NULL DEFAULT true,
    note TEXT,
    expires_at TIMESTAMPTZ,
    created_by_email TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

DROP TRIGGER IF EXISTS set_affiliate_promo_codes_updated_at ON public.affiliate_promo_codes;
CREATE TRIGGER set_affiliate_promo_codes_updated_at
    BEFORE UPDATE ON public.affiliate_promo_codes
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 3. CLICK ANALYTICS (Separate Tracking for Credits vs. Money Links)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_clicks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    affiliate_id UUID NOT NULL REFERENCES public.affiliate_accounts(id) ON DELETE CASCADE,
    link_type TEXT NOT NULL CHECK (link_type IN ('credits', 'money')),
    referral_code TEXT NOT NULL,
    visitor_hash TEXT NOT NULL,
    landing_path TEXT,
    referer_host TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_affiliate_clicks_aff_type_created
    ON public.affiliate_clicks(affiliate_id, link_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_affiliate_clicks_dedupe
    ON public.affiliate_clicks(affiliate_id, link_type, visitor_hash, created_at DESC);

-- ============================================================================
-- 4. REFERRALS (Locked Attribution Per User — Strict Credits vs. Money Split)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_referrals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    affiliate_id UUID NOT NULL REFERENCES public.affiliate_accounts(id) ON DELETE CASCADE,
    referred_user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
    referred_email_normalized TEXT NOT NULL,
    link_type TEXT NOT NULL CHECK (link_type IN ('credits', 'money')),
    referral_code TEXT NOT NULL,
    signup_ip_hash TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'qualified', 'flagged_abuse', 'active_money')
    ),
    email_verified_at TIMESTAMPTZ,
    first_project_at TIMESTAMPTZ,
    qualified_at TIMESTAMPTZ,
    credits_awarded NUMERIC(10, 2) NOT NULL DEFAULT 0.00,
    abuse_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_affiliate_referrals_aff_type_status
    ON public.affiliate_referrals(affiliate_id, link_type, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_affiliate_referrals_ip_check
    ON public.affiliate_referrals(affiliate_id, signup_ip_hash)
    WHERE signup_ip_hash IS NOT NULL;

DROP TRIGGER IF EXISTS set_affiliate_referrals_updated_at ON public.affiliate_referrals;
CREATE TRIGGER set_affiliate_referrals_updated_at
    BEFORE UPDATE ON public.affiliate_referrals
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 5. LIFETIME CASH COMMISSIONS (Only for `link_type = 'money'` Referrals)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_commissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    affiliate_id UUID NOT NULL REFERENCES public.affiliate_accounts(id) ON DELETE CASCADE,
    referral_id UUID NOT NULL REFERENCES public.affiliate_referrals(id) ON DELETE CASCADE,
    buyer_user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    paddle_event_id TEXT NOT NULL UNIQUE,
    paddle_transaction_id TEXT NOT NULL,
    pack_id TEXT,
    sale_amount_cents INTEGER NOT NULL CHECK (sale_amount_cents >= 0),
    commission_rate NUMERIC(5, 2) NOT NULL CHECK (commission_rate > 0.00),
    commission_cents INTEGER NOT NULL CHECK (commission_cents >= 0),
    currency TEXT NOT NULL DEFAULT 'USD',
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'available', 'reversed')
    ),
    available_at TIMESTAMPTZ NOT NULL,
    reversed_at TIMESTAMPTZ,
    reversal_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_aff_status
    ON public.affiliate_commissions(affiliate_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_affiliate_commissions_txn
    ON public.affiliate_commissions(paddle_transaction_id);

DROP TRIGGER IF EXISTS set_affiliate_commissions_updated_at ON public.affiliate_commissions;
CREATE TRIGGER set_affiliate_commissions_updated_at
    BEFORE UPDATE ON public.affiliate_commissions
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 6. WITHDRAWAL REQUESTS ($10 Minimum · PayPal or Sri Lanka Bank Transfer)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.affiliate_withdrawals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    affiliate_id UUID NOT NULL REFERENCES public.affiliate_accounts(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 1000),
    currency TEXT NOT NULL DEFAULT 'USD',
    payout_method TEXT NOT NULL CHECK (payout_method IN ('paypal', 'sri_lanka_bank')),
    payout_details_encrypted TEXT NOT NULL,
    payout_label TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'paid', 'rejected')
    ),
    admin_note TEXT,
    processed_by_email TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_affiliate_withdrawals_aff_created
    ON public.affiliate_withdrawals(affiliate_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_affiliate_withdrawals_status
    ON public.affiliate_withdrawals(status, created_at DESC);

DROP TRIGGER IF EXISTS set_affiliate_withdrawals_updated_at ON public.affiliate_withdrawals;
CREATE TRIGGER set_affiliate_withdrawals_updated_at
    BEFORE UPDATE ON public.affiliate_withdrawals
    FOR EACH ROW EXECUTE FUNCTION public.handle_updated_at();

-- ============================================================================
-- 7. ATOMIC BONUS CREDIT RPC (Grants +100 Free Credits Respecting Ledger Guard)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.grant_affiliate_bonus_credits(
    p_user_id UUID,
    p_amount NUMERIC(10, 2),
    p_idempotency_key TEXT,
    p_note TEXT DEFAULT 'Affiliate referral bonus (+100 free credits)'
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
    v_existing_tx RECORD;
    v_new_free NUMERIC(10, 2);
BEGIN
    IF p_amount <= 0.00 THEN
        RAISE EXCEPTION 'Bonus credit amount must be positive';
    END IF;

    IF p_idempotency_key IS NULL OR length(trim(p_idempotency_key)) = 0 THEN
        RAISE EXCEPTION 'idempotency_key is required';
    END IF;

    SELECT * INTO v_existing_tx
      FROM public.credit_transactions
     WHERE idempotency_key = p_idempotency_key
     LIMIT 1;

    IF FOUND THEN
        RETURN QUERY SELECT
            true,
            true,
            v_existing_tx.free_balance_after,
            v_existing_tx.purchased_balance_after;
        RETURN;
    END IF;

    SELECT id, free_credits, purchased_credits
      INTO v_profile
      FROM public.profiles
     WHERE id = p_user_id
       FOR UPDATE;

    IF NOT FOUND THEN
        RETURN QUERY SELECT false, false, 0.00::NUMERIC(10, 2), 0.00::NUMERIC(10, 2);
        RETURN;
    END IF;

    v_new_free := round((v_profile.free_credits + p_amount)::numeric, 2);

    PERFORM set_config('app.credit_ledger_write', 'on', true);

    UPDATE public.profiles
       SET free_credits = v_new_free
     WHERE id = p_user_id;

    INSERT INTO public.credit_transactions (
        user_id,
        type,
        amount,
        bucket,
        idempotency_key,
        free_balance_after,
        purchased_balance_after,
        note
    ) VALUES (
        p_user_id,
        'adjustment',
        p_amount,
        'free',
        p_idempotency_key,
        v_new_free,
        v_profile.purchased_credits,
        COALESCE(p_note, 'Affiliate referral bonus (+100 free credits)')
    );

    RETURN QUERY SELECT
        true,
        false,
        v_new_free,
        v_profile.purchased_credits;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_affiliate_bonus_credits(UUID, NUMERIC, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.grant_affiliate_bonus_credits(UUID, NUMERIC, TEXT, TEXT) TO service_role;

-- ============================================================================
-- 8. ROW LEVEL SECURITY (Strict Owner Read-Only; Mutations via Service Role)
-- ============================================================================

ALTER TABLE public.affiliate_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_promo_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_clicks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_commissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.affiliate_withdrawals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own affiliate account" ON public.affiliate_accounts;
CREATE POLICY "Users can view own affiliate account"
    ON public.affiliate_accounts FOR SELECT
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can view own affiliate clicks" ON public.affiliate_clicks;
CREATE POLICY "Users can view own affiliate clicks"
    ON public.affiliate_clicks FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.affiliate_accounts a
            WHERE a.id = affiliate_clicks.affiliate_id AND a.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can view own affiliate referrals" ON public.affiliate_referrals;
CREATE POLICY "Users can view own affiliate referrals"
    ON public.affiliate_referrals FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.affiliate_accounts a
            WHERE a.id = affiliate_referrals.affiliate_id AND a.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can view own affiliate commissions" ON public.affiliate_commissions;
CREATE POLICY "Users can view own affiliate commissions"
    ON public.affiliate_commissions FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.affiliate_accounts a
            WHERE a.id = affiliate_commissions.affiliate_id AND a.user_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "Users can view own affiliate withdrawals" ON public.affiliate_withdrawals;
CREATE POLICY "Users can view own affiliate withdrawals"
    ON public.affiliate_withdrawals FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM public.affiliate_accounts a
            WHERE a.id = affiliate_withdrawals.affiliate_id AND a.user_id = auth.uid()
        )
    );
